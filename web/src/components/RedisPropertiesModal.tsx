import { useEffect, useState } from 'react';
import {
  buildRedisUrl,
  generateQueryId,
  parseRedisUrl,
  redisConnectPayload,
  testRedisConnection,
} from '../api';
import { writeClipboard } from '../clipboard';
import type { DataSourceColor, RedisDataSourceConfig } from '../types';
import {
  CloseIcon,
  CopyIcon,
  DuplicateIcon,
  MinusIcon,
  PlusIcon,
  RedisLogoIcon,
  SettingsGearIcon,
} from './Icons';
import { useKept } from '../kept';
import { sshCopy, sshProblem } from '../ssh';
import { RedisTlsForm } from './RedisTlsForm';
import { SshForm } from './SshForm';

interface RedisPropertiesModalProps {
  dataSources: RedisDataSourceConfig[];
  activeDataSourceId: string;
  initialSelectedId?: string | null;
  onSave: (
    nextList: RedisDataSourceConfig[],
    selectedId: string,
    closeModal: boolean,
  ) => Promise<void>;
  onClose: () => void;
}

type ModalTab = 'general' | 'tls' | 'ssh' | 'options';

const COLOR_OPTIONS: Array<{ value: DataSourceColor; label: string }> = [
  { value: 'none', label: 'No color' },
  { value: 'rose', label: 'Rose' },
  { value: 'amber', label: 'Amber' },
  { value: 'emerald', label: 'Emerald' },
  { value: 'sky', label: 'Sky' },
  { value: 'violet', label: 'Violet' },
];

export function makeRedisCopyName(
  baseName: string,
  existing: RedisDataSourceConfig[],
): string {
  const clean = baseName.replace(/\s+\[copy(?:\s+\d+)?\]$/i, '').trim() || 'redis';
  const names = new Set(existing.map((d) => d.name));
  const first = `${clean} [copy]`;
  if (!names.has(first)) return first;
  let n = 2;
  while (names.has(`${clean} [copy ${n}]`)) n += 1;
  return `${clean} [copy ${n}]`;
}

export function RedisPropertiesModal({
  dataSources,
  activeDataSourceId,
  initialSelectedId,
  onSave,
  onClose,
}: RedisPropertiesModalProps) {
  const [drafts, setDrafts] = useState<RedisDataSourceConfig[]>(() =>
    dataSources.map((d) => ({ ...d })),
  );
  const [selectedId, setSelectedId] = useState<string>(
    () => initialSelectedId || activeDataSourceId || dataSources[0]?.id || '',
  );
  const [activeTab, setActiveTab] = useState<ModalTab>('general');
  const [showComment, setShowComment] = useState(false);
  const [urlDraft, setUrlDraft] = useState('');
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);

  const selected = drafts.find((d) => d.id === selectedId) ?? drafts[0];

  useEffect(() => {
    if (!selected) return;
    setUrlDraft(buildRedisUrl(selected));
    setShowComment(Boolean(selected.comment));
    setTestResult(null);
    setSaveError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const kept = useKept();

  if (!selected) return null;

  const patchSelected = (patch: Partial<RedisDataSourceConfig>, syncUrl = true) => {
    setDrafts((prev) =>
      prev.map((d) => {
        if (d.id !== selected.id) return d;
        const next = { ...d, ...patch };
        if (syncUrl) setUrlDraft(buildRedisUrl(next));
        return next;
      }),
    );
    setTestResult(null);
    setSaveError(null);
  };

  const handleAdd = () => {
    const id = generateQueryId();
    const fresh: RedisDataSourceConfig = {
      id,
      name: `redis@${selected.host || '127.0.0.1'}/db0`,
      color: 'none',
      host: selected.host || '127.0.0.1',
      port: selected.port || 6379,
      username: selected.username || '',
      password: '',
      useCurrentPassword: false,
      db: 0,
      tls: selected.tls || false,
      ...sshCopy(selected),
    };
    setDrafts((prev) => [...prev, fresh]);
    setSelectedId(id);
  };

  const handleDuplicate = () => {
    const id = generateQueryId();
    const clone: RedisDataSourceConfig = {
      ...selected,
      id,
      secretsFrom: selected.secretsFrom ?? selected.id,
      name: makeRedisCopyName(selected.name, drafts),
      isAuto: false,
    };
    setDrafts((prev) => [...prev, clone]);
    setSelectedId(id);
  };

  const handleRemove = () => {
    if (drafts.length <= 1) return;
    const idx = drafts.findIndex((d) => d.id === selected.id);
    const next = drafts.filter((d) => d.id !== selected.id);
    setDrafts(next);
    setSelectedId(next[Math.max(0, idx - 1)].id);
  };

  const handleUrlChange = (raw: string) => {
    setUrlDraft(raw);
    const parsed = parseRedisUrl(raw);
    if (parsed) {
      patchSelected(
        {
          ...(parsed.host ? { host: parsed.host } : {}),
          ...(parsed.port ? { port: parsed.port } : {}),
          ...(parsed.username !== undefined ? { username: parsed.username } : {}),
          ...(parsed.password ? { password: parsed.password, useCurrentPassword: false } : {}),
          ...(parsed.db !== undefined ? { db: parsed.db } : {}),
          ...(parsed.tls !== undefined ? { tls: parsed.tls } : {}),
        },
        false,
      );
    }
  };

  const handleTest = async () => {
    const problem = sshProblem(selected);
    if (problem) {
      setTestResult({ ok: false, message: problem });
      return;
    }
    setTesting(true);
    setTestResult(null);
    try {
      const res = await testRedisConnection(redisConnectPayload(selected, kept.on));
      setTestResult({
        ok: true,
        message: `Redis ${res.serverVersion || 'connected'} · ${res.durationMs.toFixed(1)} ms`,
      });
      setDrafts((prev) =>
        prev.map((d) =>
          d.id === selected.id ? { ...d, serverVersion: res.serverVersion } : d,
        ),
      );
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : 'Connection failed',
      });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async (closeModal: boolean) => {
    const problem = sshProblem(selected);
    if (problem) {
      setSaveError(problem);
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      await onSave(drafts, selected.id, closeModal);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Failed to connect');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="ds-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Redis Data Sources"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="ds-modal-body">
          <aside className="ds-sidebar">
            <div className="ds-sidebar-hdr">
              <span>Redis Sources</span>
            </div>
            <div className="ds-sidebar-tb">
              <button
                type="button"
                className="btn btn-icon btn-ghost dg-tb-btn"
                onClick={handleAdd}
                title="Add Redis Data Source"
              >
                <PlusIcon size={13} />
              </button>
              <button
                type="button"
                className="btn btn-icon btn-ghost btn-remove dg-tb-btn"
                onClick={handleRemove}
                disabled={drafts.length <= 1}
                title="Remove selected"
              >
                <MinusIcon size={13} />
              </button>
              <button
                type="button"
                className="btn btn-icon btn-ghost dg-tb-btn"
                onClick={handleDuplicate}
                title="Duplicate Data Source ([copy])"
              >
                <DuplicateIcon size={13} />
              </button>
              <button
                type="button"
                className="btn btn-icon btn-ghost dg-tb-btn"
                disabled
                title="Connection settings"
              >
                <SettingsGearIcon size={13} />
              </button>
            </div>

            <div className="ds-list-section">Project Data Sources</div>
            <div className="ds-list">
              {drafts.map((ds) => {
                const isSel = ds.id === selected.id;
                const isAct = ds.id === activeDataSourceId;
                return (
                  <button
                    key={ds.id}
                    type="button"
                    className={`ds-list-item${isSel ? ' selected' : ''}`}
                    onClick={() => setSelectedId(ds.id)}
                  >
                    <RedisLogoIcon size={14} />
                    {ds.color !== 'none' && <span className={`ds-color-dot c-${ds.color}`} />}
                    <span className="ds-list-name">{ds.name}</span>
                    {isAct && <span className="status-dot ok" title="Active session" />}
                  </button>
                );
              })}
            </div>
          </aside>

          <div className="ds-main">
            <div className="ds-main-top">
              <div className="ds-name-row">
                <label className="ds-label" htmlFor="rds-name-input">
                  Name:
                </label>
                <input
                  id="rds-name-input"
                  type="text"
                  className="ds-input"
                  value={selected.name}
                  onChange={(e) => patchSelected({ name: e.target.value }, false)}
                />
                <label className="ds-label" htmlFor="rds-color-select">
                  Color:
                </label>
                <select
                  id="rds-color-select"
                  className="ds-select"
                  value={selected.color}
                  onChange={(e) =>
                    patchSelected({ color: e.target.value as DataSourceColor }, false)
                  }
                >
                  {COLOR_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn btn-icon btn-ghost dg-tb-btn"
                  onClick={onClose}
                  aria-label="Close"
                  style={{ marginLeft: 4 }}
                >
                  <CloseIcon size={12} />
                </button>
              </div>

              <div className="ds-comment-row">
                {showComment ? (
                  <input
                    type="text"
                    className="ds-input"
                    placeholder="Comment about this Redis connection…"
                    value={selected.comment ?? ''}
                    onChange={(e) => patchSelected({ comment: e.target.value }, false)}
                  />
                ) : (
                  <button
                    type="button"
                    className="ds-link-btn"
                    onClick={() => setShowComment(true)}
                  >
                    Add comment
                  </button>
                )}
              </div>

              <div className="ds-tabs" role="tablist">
                {(['general', 'tls', 'ssh', 'options'] as ModalTab[]).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    role="tab"
                    aria-selected={activeTab === tab}
                    className={`ds-tab${activeTab === tab ? ' active' : ''}`}
                    onClick={() => setActiveTab(tab)}
                  >
                    {tab === 'general' ? 'General' : tab === 'tls' ? 'TLS / Auth' : tab === 'ssh' ? 'SSH' : 'Options'}
                  </button>
                ))}
              </div>
            </div>

            <div className="ds-tab-body">
              {activeTab === 'general' && (
                <div className="ds-form-grid">
                  <span className="ds-label">Driver:</span>
                  <div className="ds-driver-box" style={{ width: 'fit-content' }}>
                    <RedisLogoIcon size={14} />
                    <span>Redis</span>
                    <span className="ds-driver-muted">Zero-dep pure-Go RESP2</span>
                  </div>

                  <span className="ds-label">Host:</span>
                  <div className="ds-host-port-row">
                    <input
                      type="text"
                      className="ds-input"
                      value={selected.host}
                      onChange={(e) => patchSelected({ host: e.target.value })}
                    />
                    <span className="ds-label">Port:</span>
                    <input
                      type="number"
                      className="ds-input ds-port-input"
                      value={selected.port}
                      onChange={(e) =>
                        patchSelected({ port: Number(e.target.value) || 6379 })
                      }
                    />
                  </div>

                  <span className="ds-label">Username:</span>
                  <input
                    type="text"
                    className="ds-input ds-medium-input"
                    placeholder="Optional (Redis 6+ ACL)"
                    value={selected.username}
                    onChange={(e) => patchSelected({ username: e.target.value })}
                  />

                  <span className="ds-label">Password:</span>
                  <div className="ds-pass-row">
                    <input
                      type="password"
                      className="ds-input"
                      placeholder={
                        selected.useCurrentPassword && !selected.password
                          ? '<hidden>'
                          : 'Optional password'
                      }
                      value={selected.password}
                      onChange={(e) =>
                        patchSelected(
                          { password: e.target.value, useCurrentPassword: false },
                          false,
                        )
                      }
                    />
                    <span className="ds-label">Save:</span>
                    {kept.on && !selected.transient ? (
                      <select
                        className="ds-select"
                        aria-label="Save password"
                        value={selected.savePassword === false ? 'memory' : 'disk'}
                        onChange={(e) => patchSelected({ savePassword: e.target.value === 'disk' }, false)}
                      >
                        <option value="disk">Encrypted</option>
                        <option value="memory">Until exit</option>
                      </select>
                    ) : (
                      <select className="ds-select" value="memory" disabled>
                        <option value="memory">In memory</option>
                      </select>
                    )}
                  </div>

                  <span className="ds-label">Database:</span>
                  <input
                    type="number"
                    min={0}
                    max={255}
                    className="ds-input ds-medium-input status-mono"
                    value={selected.db}
                    onChange={(e) =>
                      patchSelected({
                        db: Math.max(0, Math.min(255, Number.parseInt(e.target.value || '0', 10) || 0)),
                      })
                    }
                  />

                  <span className="ds-label">URL:</span>
                  <div className="ds-url-col">
                    <input
                      type="text"
                      className="ds-input ds-url-input"
                      value={urlDraft}
                      onChange={(e) => handleUrlChange(e.target.value)}
                    />
                    <span className="ds-field-hint">Overrides settings above</span>
                  </div>
                </div>
              )}

              {activeTab === 'tls' && (
                <div className="ds-options-pane">
                  <label className="system-toggle">
                    <input
                      type="checkbox"
                      checked={selected.tls}
                      onChange={(e) => patchSelected({ tls: e.target.checked })}
                    />
                    <span>Enable TLS encryption (<code>rediss://</code>)</span>
                  </label>
{selected.tls ? (
                    <RedisTlsForm key={selected.id} value={selected} onChange={(patch) => patchSelected(patch, false)} />
                  ) : (
                    <p className="ds-help-copy">Leave disabled for local unencrypted Redis instances.</p>
                  )}
                </div>
              )}

              {activeTab === 'ssh' && (
                <div className="ds-options-pane">
                  <SshForm key={selected.id} value={selected} onChange={(patch) => patchSelected(patch, false)} />
                </div>
              )}

              {activeTab === 'options' && (
                <div className="ds-options-pane">
                  <div className="ds-info-card">
                    {kept.on ? (
                      <>
                        <strong>Saved on This Computer</strong>
                        <p>
                          Encrypted, with the key in the system&apos;s own key store. A password set to
                          &quot;Until exit&quot; is not saved.
                          {kept.problem && ` Not now, however: ${kept.problem}.`}
                        </p>
                      </>
                    ) : (
                      <>
                        <strong>In-Memory Session Only</strong>
                    <p>
                      datacc never writes Redis credentials or connection definitions to disk,
                      cookies, or browser storage.
                    </p>
                      </>
                    )}
                  </div>
                  <div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
                    <button type="button" className="btn" onClick={handleDuplicate}>
                      <DuplicateIcon size={12} />
                      <span>Duplicate Data Source</span>
                    </button>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => {
                        void writeClipboard(urlDraft).catch(() => {});
                        setCopiedUrl(true);
                        window.setTimeout(() => setCopiedUrl(false), 1400);
                      }}
                    >
                      <CopyIcon size={12} />
                      <span>{copiedUrl ? 'Copied Redis URL' : 'Copy Redis URL'}</span>
                    </button>
                  </div>
                </div>
              )}

              {saveError && (
                <div className="inline-banner error" style={{ marginTop: 14 }}>
                  {saveError}
                </div>
              )}
            </div>

            {testResult && !testResult.ok && (
              <div className="ds-test-error" role="alert">
                {testResult.message}
              </div>
            )}
            <div className="ds-footer">
              <div className="ds-footer-left">
                <button
                  type="button"
                  className="ds-test-btn"
                  onClick={() => void handleTest()}
                  disabled={testing}
                >
                  {testing ? 'Testing…' : 'Test Connection'}
                </button>
                {testResult && (
                  <span className={`ds-test-status${testResult.ok ? ' ok' : ' err'}`}>
                    {testResult.ok ? testResult.message : 'Failed'}
                  </span>
                )}
                {!testResult && selected.serverVersion && (
                  <span className="ds-test-status muted">
                    Redis {selected.serverVersion}
                  </span>
                )}
              </div>

              <div className="ds-footer-right">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={saving}
                  onClick={() => void handleSave(true)}
                >
                  OK
                </button>
                <button type="button" className="btn" onClick={onClose}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={saving}
                  onClick={() => void handleSave(false)}
                >
                  Apply
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
