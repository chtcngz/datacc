import { useEffect, useState } from 'react';
import {
  buildJdbcUrl,
  generateQueryId,
  parseJdbcOrPgUrl,
  testConnection,
} from '../api';
import { writeClipboard } from '../clipboard';
import type { DataSourceColor, DataSourceConfig, SchemaResponse } from '../types';
import {
  CheckIcon,
  CloseIcon,
  CopyIcon,
  DuplicateIcon,
  MinusIcon,
  PlusIcon,
  PostgresLogoIcon,
  SettingsGearIcon,
} from './Icons';
import { useKept } from '../kept';
import { pgConnectPayload } from '../keptSources';
import { sshCopy, sshProblem } from '../ssh';
import { LimitFields } from './LimitFields';
import { SshForm } from './SshForm';

interface DataSourcesModalProps {
  dataSources: DataSourceConfig[];
  activeDataSourceId: string;
  initialSelectedId?: string | null;
  includeSystem: boolean;
  schema: SchemaResponse | null;
  onToggleSystem: (include: boolean) => void;
  onSave: (nextList: DataSourceConfig[], selectedId: string, closeModal: boolean) => Promise<void>;
  onClose: () => void;
}

type ModalTab = 'general' | 'options' | 'ssl' | 'ssh' | 'schemas';

const SSL_MODES = ['disable', 'allow', 'prefer', 'require', 'verify-ca', 'verify-full'];

const COLOR_OPTIONS: Array<{ value: DataSourceColor; label: string }> = [
  { value: 'none', label: 'No color' },
  { value: 'rose', label: 'Rose' },
  { value: 'amber', label: 'Amber' },
  { value: 'emerald', label: 'Emerald' },
  { value: 'sky', label: 'Sky' },
  { value: 'violet', label: 'Violet' },
];

export function makeCopyName(baseName: string, existing: DataSourceConfig[]): string {
  const clean = baseName.replace(/\s+\[copy(?:\s+\d+)?\]$/i, '').trim() || 'postgres';
  const names = new Set(existing.map((d) => d.name));
  const first = `${clean} [copy]`;
  if (!names.has(first)) return first;
  let n = 2;
  while (names.has(`${clean} [copy ${n}]`)) n += 1;
  return `${clean} [copy ${n}]`;
}

export function DataSourcesModal({
  dataSources,
  activeDataSourceId,
  initialSelectedId,
  includeSystem,
  schema,
  onToggleSystem,
  onSave,
  onClose,
}: DataSourcesModalProps) {
  const [drafts, setDrafts] = useState<DataSourceConfig[]>(() =>
    dataSources.map((d) => ({ ...d })),
  );
  const [selectedId, setSelectedId] = useState<string>(
    () => initialSelectedId || activeDataSourceId || dataSources[0]?.id || '',
  );
  const [activeTab, setActiveTab] = useState<ModalTab>('general');
  const [showComment, setShowComment] = useState(false);
  const [urlDraft, setUrlDraft] = useState('');
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);

  const selected = drafts.find((d) => d.id === selectedId) ?? drafts[0];

  useEffect(() => {
    if (!selected) return;
    setUrlDraft(buildJdbcUrl(selected));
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

  const patchSelected = (patch: Partial<DataSourceConfig>, syncUrl = true) => {
    setDrafts((prev) =>
      prev.map((d) => {
        if (d.id !== selected.id) return d;
        const next = { ...d, ...patch };
        if (syncUrl) {
          setUrlDraft(buildJdbcUrl(next));
        }
        return next;
      }),
    );
    setTestResult(null);
    setSaveError(null);
  };

  const handleAdd = () => {
    const id = generateQueryId();
    const fresh: DataSourceConfig = {
      id,
      name: `postgres@${selected.host || '127.0.0.1'}`,
      color: 'none',
      host: selected.host || '127.0.0.1',
      port: selected.port || 5432,
      user: selected.user || 'postgres',
      password: '',
      useCurrentPassword: false,
      database: 'postgres',
      sslMode: selected.sslMode || 'prefer',
      connectionType: 'default',
      ...sshCopy(selected),
    };
    setDrafts((prev) => [...prev, fresh]);
    setSelectedId(id);
  };

  const handleDuplicate = () => {
    const id = generateQueryId();
    const clone: DataSourceConfig = {
      ...selected,
      id,
      secretsFrom: selected.secretsFrom ?? selected.id,
      name: makeCopyName(selected.name, drafts),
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
    const parsed = parseJdbcOrPgUrl(raw);
    if (parsed) {
      patchSelected(
        {
          ...(parsed.host ? { host: parsed.host } : {}),
          ...(parsed.port ? { port: parsed.port } : {}),
          ...(parsed.database ? { database: parsed.database } : {}),
          ...(parsed.user ? { user: parsed.user } : {}),
          ...(parsed.password ? { password: parsed.password, useCurrentPassword: false } : {}),
          ...(parsed.sslMode ? { sslMode: parsed.sslMode } : {}),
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
      const res = await testConnection(pgConnectPayload(selected, kept.on));
      setTestResult({
        ok: true,
        message: `PostgreSQL ${res.serverVersion || 'connected'} · ${res.durationMs.toFixed(1)} ms`,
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

  const handleCopyUrl = async () => {
    try {
      await writeClipboard(urlDraft);
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 1400);
    } catch {
      // Ignore clipboard failures in restricted iframes.
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="ds-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Data Sources and Drivers"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="ds-modal-body">
          {/* Left Sidebar: Project Data Sources */}
          <aside className="ds-sidebar">
            <div className="ds-sidebar-hdr">
              <span>Data Sources</span>
            </div>
            <div className="ds-sidebar-tb">
              <button
                type="button"
                className="btn btn-icon btn-ghost dg-tb-btn"
                onClick={handleAdd}
                title="Add PostgreSQL Data Source"
              >
                <PlusIcon size={13} />
              </button>
              <button
                type="button"
                className="btn btn-icon btn-ghost btn-remove dg-tb-btn"
                onClick={handleRemove}
                disabled={drafts.length <= 1}
                title="Remove selected Data Source"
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
                    <PostgresLogoIcon size={14} />
                    {ds.color !== 'none' && (
                      <span className={`ds-color-dot c-${ds.color}`} />
                    )}
                    <span className="ds-list-name">{ds.name}</span>
                    {isAct && <span className="status-dot ok" title="Active session" />}
                  </button>
                );
              })}
            </div>
          </aside>

          {/* Right Pane: Properties Form */}
          <div className="ds-main">
            <div className="ds-main-top">
              <div className="ds-name-row">
                <label className="ds-label" htmlFor="ds-name-input">
                  Name:
                </label>
                <input
                  id="ds-name-input"
                  type="text"
                  className="ds-input ds-name-input"
                  value={selected.name}
                  onChange={(e) => patchSelected({ name: e.target.value }, false)}
                />
                <label className="ds-label ds-color-label" htmlFor="ds-color-select">
                  Color:
                </label>
                <select
                  id="ds-color-select"
                  className="ds-select ds-color-select"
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
                  aria-label="Close Data Sources"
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
                    placeholder="Comment about this data source…"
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
                {(['general', 'options', 'ssl', 'ssh', 'schemas'] as ModalTab[]).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    role="tab"
                    aria-selected={activeTab === tab}
                    className={`ds-tab${activeTab === tab ? ' active' : ''}`}
                    onClick={() => setActiveTab(tab)}
                  >
                    {tab === 'general'
                      ? 'General'
                      : tab === 'options'
                        ? 'Options'
                        : tab === 'ssl'
                          ? 'SSL'
                          : tab === 'ssh'
                            ? 'SSH'
                            : 'Schemas'}
                  </button>
                ))}
              </div>
            </div>

            <div className="ds-tab-body">
              {activeTab === 'general' && (
                <div className="ds-form-grid">
                  <span className="ds-label">Driver:</span>
                  <div className="ds-field-inline">
                    <div className="ds-driver-box">
                      <PostgresLogoIcon size={14} />
                      <span>PostgreSQL</span>
                      <span className="ds-driver-muted">Built-in pgx driver</span>
                    </div>
                  </div>

                  <span className="ds-label">Connection type:</span>
                  <div className="ds-field-inline">
                    <div className="ds-seg-toggle">
                      <button
                        type="button"
                        className={`ds-seg-btn${(selected.connectionType ?? 'default') === 'default' ? ' active' : ''}`}
                        onClick={() => patchSelected({ connectionType: 'default' }, false)}
                      >
                        default
                      </button>
                      <button
                        type="button"
                        className={`ds-seg-btn${selected.connectionType === 'url' ? ' active' : ''}`}
                        onClick={() => patchSelected({ connectionType: 'url' }, false)}
                      >
                        URL only
                      </button>
                    </div>
                  </div>

                  <span className="ds-label">Host:</span>
                  <div className="ds-host-port-row">
                    <input
                      type="text"
                      className="ds-input"
                      value={selected.host}
                      disabled={selected.connectionType === 'url'}
                      onChange={(e) => patchSelected({ host: e.target.value })}
                    />
                    <span className="ds-label">Port:</span>
                    <input
                      type="number"
                      className="ds-input ds-port-input"
                      value={selected.port}
                      disabled={selected.connectionType === 'url'}
                      onChange={(e) =>
                        patchSelected({ port: Number(e.target.value) || 5432 })
                      }
                    />
                  </div>

                  <span className="ds-label">Authentication:</span>
                  <select className="ds-select" value="user_pass" disabled>
                    <option value="user_pass">User &amp; Password</option>
                  </select>

                  <span className="ds-label">User:</span>
                  <input
                    type="text"
                    className="ds-input ds-medium-input"
                    value={selected.user}
                    onChange={(e) => patchSelected({ user: e.target.value }, false)}
                  />

                  <span className="ds-label">Password:</span>
                  <div className="ds-pass-row">
                    <input
                      type="password"
                      className="ds-input"
                      placeholder={
                        selected.useCurrentPassword && !selected.password
                          ? '<hidden>'
                          : 'Enter password'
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
                        className="ds-select ds-save-select"
                        aria-label="Save password"
                        value={selected.savePassword === false ? 'memory' : 'disk'}
                        onChange={(e) => patchSelected({ savePassword: e.target.value === 'disk' }, false)}
                      >
                        <option value="disk">Encrypted</option>
                        <option value="memory">Until exit</option>
                      </select>
                    ) : (
                      <select className="ds-select ds-save-select" value="memory" disabled>
                        <option value="memory">In memory</option>
                      </select>
                    )}
                  </div>

                  <span className="ds-label">Database:</span>
                  <input
                    type="text"
                    className="ds-input ds-medium-input"
                    value={selected.database}
                    disabled={selected.connectionType === 'url'}
                    onChange={(e) => patchSelected({ database: e.target.value })}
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

              {activeTab === 'ssl' && (
                <div className="ds-form-grid">
                  <span className="ds-label">SSL Mode:</span>
                  <select
                    className="ds-select ds-medium-input"
                    value={selected.sslMode || 'prefer'}
                    onChange={(e) => patchSelected({ sslMode: e.target.value }, false)}
                  >
                    {SSL_MODES.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                  <span className="ds-label" />
                  <p className="ds-help-copy">
                    Use <code>disable</code> for local Docker networks, <code>require</code> or{' '}
                    <code>verify-full</code> for TLS-enabled production PostgreSQL servers.
                  </p>
                </div>
              )}

              {activeTab === 'ssh' && (
                <div className="ds-options-pane">
                  <SshForm key={selected.id} value={selected} onChange={(patch) => patchSelected(patch, false)} />
                </div>
              )}

              {activeTab === 'options' && (
                <div className="ds-options-pane">
                  <LimitFields
                    key={selected.id}
                    limits={selected.limits}
                    onChange={(limits) => patchSelected({ limits }, false)}
                  />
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
                      datacc never writes credentials or data source definitions to disk,{' '}
                      <code>localStorage</code>, or cookies. Copied data sources stay alive for
                      the duration of this browser session.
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
                      onClick={() => void handleCopyUrl()}
                    >
                      <CopyIcon size={12} />
                      <span>{copiedUrl ? 'Copied JDBC URL' : 'Copy JDBC URL'}</span>
                    </button>
                  </div>
                </div>
              )}

              {activeTab === 'schemas' && (
                <div className="ds-options-pane">
                  <label className="system-toggle" style={{ marginBottom: 12 }}>
                    <input
                      type="checkbox"
                      checked={includeSystem}
                      onChange={(e) => onToggleSystem(e.target.checked)}
                    />
                    <span>Show system schemas (pg_catalog, information_schema)</span>
                  </label>
                  <div className="ds-schema-list">
                    {(schema?.schemas ?? []).map((sc) => (
                      <div key={sc.name} className="ds-schema-item">
                        <CheckIcon size={12} />
                        <span>{sc.name}</span>
                        <span className="tree-count">{sc.tables.length} objects</span>
                      </div>
                    ))}
                    {(!schema || schema.schemas.length === 0) && (
                      <div className="ds-driver-muted">
                        Connect to inspect available schemas.
                      </div>
                    )}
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

            {/* Footer bar matching DataGrip screenshot */}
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
                    PostgreSQL {selected.serverVersion}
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
