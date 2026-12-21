import { useCallback, useEffect, useRef, useState } from 'react';
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels';
import {
  ApiError,
  deleteRedisKey,
  fetchRedisInfo,
  fetchRedisKey,
  mutateRedisKey,
  scanRedisKeys,
  selectRedisDB,
} from '../api';
import type {
  RedisInfoResponse,
  RedisKeyDetail,
  RedisKeySummary,
  RedisMutateKeyPayload,
  RedisSessionResponse,
} from '../types';
import { CloseIcon } from './Icons';
import { RedisConsole } from './RedisConsole';
import { RedisKeyExplorer } from './RedisKeyExplorer';
import { RedisKeyViewer } from './RedisKeyViewer';

interface RedisWorkspaceProps {
  session: RedisSessionResponse | null;
  showExplorer: boolean;
  onSessionChange: (next: RedisSessionResponse) => void;
  onAuthError: () => void;
}

export function RedisWorkspace({
  session,
  showExplorer,
  onSessionChange,
  onAuthError,
}: RedisWorkspaceProps) {
  const [pattern, setPattern] = useState('*');
  const [keys, setKeys] = useState<RedisKeySummary[]>([]);
  const [cursor, setCursor] = useState('0');
  const [hasMore, setHasMore] = useState(false);
  const [dbSize, setDbSize] = useState(session?.dbSize ?? 0);
  const [keysLoading, setKeysLoading] = useState(false);
  const [keysError, setKeysError] = useState<string | null>(null);

  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [detail, setDetail] = useState<RedisKeyDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [viewerError, setViewerError] = useState<string | null>(null);
  const [viewerNotice, setViewerNotice] = useState<string | null>(null);

  // + New Key modal state
  const [showNewModal, setShowNewModal] = useState(false);
  const [nkName, setNkName] = useState('');
  const [nkType, setNkType] = useState<'string' | 'hash' | 'list' | 'set' | 'zset'>('string');
  const [nkTTL, setNkTTL] = useState('');
  const [nkValue, setNkValue] = useState('');
  const [nkField, setNkField] = useState('');
  const [nkScore, setNkScore] = useState('0');
  const [nkError, setNkError] = useState('');

  // Server INFO modal state
  const [showInfoModal, setShowInfoModal] = useState(false);
  const [infoData, setInfoData] = useState<RedisInfoResponse | null>(null);
  const [infoSection, setInfoSection] = useState('server');
  const [infoLoading, setInfoLoading] = useState(false);

  const loadInfo = useCallback(async () => {
    setInfoLoading(true);
    try {
      const data = await fetchRedisInfo();
      setInfoData(data);
      const sections = Object.keys(data.sections);
      if (sections.length > 0 && !data.sections[infoSection]) {
        setInfoSection(sections[0]);
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onAuthError();
      }
    } finally {
      setInfoLoading(false);
    }
  }, [infoSection, onAuthError]);

  const sessionRef = useRef(session);
  sessionRef.current = session;
  const onSessionChangeRef = useRef(onSessionChange);
  onSessionChangeRef.current = onSessionChange;

  const handleScan = useCallback(
    async (pat: string, cur = '0', append = false) => {
      setKeysLoading(true);
      setKeysError(null);
      try {
        const res = await scanRedisKeys(pat, cur, 200);
        setCursor(res.cursor);
        setHasMore(res.hasMore);
        setDbSize(res.dbSize);
        const curSess = sessionRef.current;
        if (curSess && curSess.dbSize !== res.dbSize) {
          onSessionChangeRef.current({ ...curSess, dbSize: res.dbSize });
        }
        setKeys((prev) => {
          if (!append) return res.keys;
          const map = new Map<string, RedisKeySummary>();
          for (const k of prev) map.set(k.key, k);
          for (const k of res.keys) map.set(k.key, k);
          return Array.from(map.values()).sort((a, b) => a.key.localeCompare(b.key));
        });
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          onAuthError();
          return;
        }
        setKeysError(err instanceof Error ? err.message : 'Failed to scan Redis keys.');
      } finally {
        setKeysLoading(false);
      }
    },
    [onAuthError],
  );

  useEffect(() => {
    void handleScan('*', '0', false);
  }, [handleScan]);

  const loadKey = useCallback(
    async (key: string) => {
      setSelectedKey(key);
      setDetailLoading(true);
      setViewerError(null);
      setViewerNotice(null);
      try {
        const res = await fetchRedisKey(key);
        setDetail(res);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          onAuthError();
          return;
        }
        setDetail(null);
        setViewerError(err instanceof Error ? err.message : 'Failed to load key.');
      } finally {
        setDetailLoading(false);
      }
    },
    [onAuthError],
  );

  const handleSelectDB = async (dbIdx: number) => {
    try {
      const nextSess = await selectRedisDB(dbIdx);
      onSessionChange(nextSess);
      setSelectedKey(null);
      setDetail(null);
      await handleScan(pattern, '0', false);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onAuthError();
        return;
      }
      setKeysError(err instanceof Error ? err.message : 'Failed to switch DB.');
    }
  };

  const handleMutate = async (payload: RedisMutateKeyPayload) => {
    setSaving(true);
    setViewerError(null);
    setViewerNotice(null);
    try {
      const updated = await mutateRedisKey(payload);
      if (updated.type === 'none') {
        setDetail(null);
        setSelectedKey(null);
        setViewerNotice('Key was removed (collection became empty).');
      } else {
        setDetail(updated);
        setSelectedKey(updated.key);
        setViewerNotice('Saved.');
      }
      void handleScan(pattern, '0', false);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onAuthError();
        return;
      }
      setViewerError(err instanceof Error ? err.message : 'Failed to update key.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (key: string) => {
    setSaving(true);
    setViewerError(null);
    try {
      await deleteRedisKey(key);
      if (selectedKey === key) {
        setSelectedKey(null);
        setDetail(null);
      }
      await handleScan(pattern, '0', false);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onAuthError();
        return;
      }
      setViewerError(err instanceof Error ? err.message : 'Failed to delete key.');
    } finally {
      setSaving(false);
    }
  };

  const handleCreateKey = async (e: React.FormEvent) => {
    e.preventDefault();
    const keyName = nkName.trim();
    if (!keyName) {
      setNkError('Key name is required.');
      return;
    }
    let ttl: number | undefined;
    if (nkTTL.trim()) {
      const parsed = Number.parseInt(nkTTL.trim(), 10);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        setNkError('TTL must be a positive integer in seconds.');
        return;
      }
      ttl = parsed;
    }

    const payload: RedisMutateKeyPayload = { key: keyName, type: nkType, op: 'set', ttl };
    if (nkType === 'string') {
      payload.value = nkValue;
    } else if (nkType === 'hash') {
      if (!nkField.trim()) {
        setNkError('Initial hash field is required.');
        return;
      }
      payload.hashEntries = [{ field: nkField.trim(), value: nkValue }];
    } else if (nkType === 'list') {
      payload.listItems = [nkValue];
    } else if (nkType === 'set') {
      payload.members = [nkValue];
    } else if (nkType === 'zset') {
      payload.zsetEntries = [{ member: nkValue, score: nkScore.trim() || '0' }];
    }

    setNkError('');
    await handleMutate(payload);
    setShowNewModal(false);
    setNkName('');
    setNkValue('');
    setNkField('');
    setNkTTL('');
    setNkScore('0');
  };

  const activeDB = session?.db ?? 0;

  return (
    <PanelGroup direction="horizontal" style={{ height: '100%', width: '100%' }}>
      {showExplorer && (
        <>
          <Panel defaultSize={24} minSize={16} maxSize={45} order={1}>
            <div className="island-panel">
              <RedisKeyExplorer
                db={activeDB}
                databases={session?.databases ?? 16}
                dbSize={dbSize}
                keys={keys}
                hasMore={hasMore}
                loading={keysLoading}
                error={keysError}
                pattern={pattern}
                selectedKey={selectedKey}
                onPatternChange={setPattern}
                onSearch={() => void handleScan(pattern, '0', false)}
                onLoadMore={() => void handleScan(pattern, cursor, true)}
                onSelectDB={(d) => void handleSelectDB(d)}
                onSelectKey={(k) => void loadKey(k)}
                onDeleteKey={(k) => void handleDelete(k)}
                onOpenNewKey={() => {
                  setNkError('');
                  setShowNewModal(true);
                }}
                onOpenInfo={() => {
                  setShowInfoModal(true);
                  void loadInfo();
                }}
              />
            </div>
          </Panel>
          <PanelResizeHandle className="resize-handle-h" />
        </>
      )}

      <Panel defaultSize={showExplorer ? 76 : 100} minSize={40} order={2}>
        <PanelGroup direction="vertical" style={{ height: '100%', width: '100%' }}>
          <Panel defaultSize={62} minSize={24}>
            <div className="island-panel">
              <RedisKeyViewer
                detail={detail}
                loading={detailLoading}
                saving={saving}
                error={viewerError}
                notice={viewerNotice}
                onRefresh={() => {
                  if (selectedKey) void loadKey(selectedKey);
                }}
                onMutate={handleMutate}
                onDelete={handleDelete}
                onDismissNotice={() => setViewerNotice(null)}
                onDismissError={() => setViewerError(null)}
              />
            </div>
          </Panel>

          <PanelResizeHandle className="resize-handle-v" />

          <Panel defaultSize={38} minSize={20}>
            <div className="island-panel">
              <RedisConsole
                db={activeDB}
                onCommandExecuted={() => {
                  void handleScan(pattern, '0', false);
                  if (selectedKey) void loadKey(selectedKey);
                }}
              />
            </div>
          </Panel>
        </PanelGroup>
      </Panel>

      {showInfoModal && (
        <div className="modal-backdrop" onClick={() => setShowInfoModal(false)}>
          <div
            className="modal-card"
            style={{ maxWidth: 680, maxHeight: '80vh' }}
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
          >
            <div className="modal-header">
              <span>Redis Server INFO</span>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <button
                  type="button"
                  className="btn"
                  style={{ height: 22, padding: '0 8px' }}
                  onClick={() => void loadInfo()}
                  disabled={infoLoading}
                >
                  {infoLoading ? 'Refreshing…' : 'Refresh'}
                </button>
                <button
                  type="button"
                  className="btn btn-icon btn-ghost"
                  onClick={() => setShowInfoModal(false)}
                >
                  <CloseIcon size={12} />
                </button>
              </div>
            </div>
            <div className="redis-info-tabs">
              {Object.keys(infoData?.sections ?? {}).map((sec) => (
                <button
                  key={sec}
                  type="button"
                  className={`redis-info-tab${infoSection === sec ? ' active' : ''}`}
                  onClick={() => setInfoSection(sec)}
                >
                  {sec}
                </button>
              ))}
            </div>
            <div className="redis-info-body">
              {infoLoading && !infoData ? (
                <div className="results-empty">Loading INFO…</div>
              ) : (
                <table className="redis-kv-table">
                  <thead>
                    <tr>
                      <th style={{ width: '42%' }}>Metric</th>
                      <th>Value</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Object.entries(infoData?.sections[infoSection] ?? {}).map(([k, v]) => (
                      <tr key={k}>
                        <td className="status-mono" style={{ color: 'var(--text-secondary)' }}>
                          {k}
                        </td>
                        <td className="status-mono">{v}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}

      {showNewModal && (
        <div className="modal-backdrop" onClick={() => setShowNewModal(false)}>
          <form
            className="modal-card"
            style={{ maxWidth: 460 }}
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleCreateKey}
          >
            <div className="modal-header">
              <span>New Redis Key (db{activeDB})</span>
              <button
                type="button"
                className="btn btn-icon btn-ghost"
                onClick={() => setShowNewModal(false)}
              >
                <CloseIcon size={12} />
              </button>
            </div>
            <div className="form-grid" style={{ padding: 14 }}>
              <div className="form-field">
                <label htmlFor="nk-name">Key Name</label>
                <input
                  id="nk-name"
                  className="input"
                  placeholder="e.g. session:user:42"
                  value={nkName}
                  onChange={(e) => setNkName(e.target.value)}
                  autoFocus
                />
              </div>
              <div className="form-row">
                <div className="form-field">
                  <label htmlFor="nk-type">Type</label>
                  <select
                    id="nk-type"
                    className="input"
                    value={nkType}
                    onChange={(e) =>
                      setNkType(e.target.value as 'string' | 'hash' | 'list' | 'set' | 'zset')
                    }
                  >
                    <option value="string">string</option>
                    <option value="hash">hash</option>
                    <option value="list">list</option>
                    <option value="set">set</option>
                    <option value="zset">zset</option>
                  </select>
                </div>
                <div className="form-field">
                  <label htmlFor="nk-ttl">TTL (sec)</label>
                  <input
                    id="nk-ttl"
                    className="input"
                    placeholder="Optional"
                    value={nkTTL}
                    onChange={(e) => setNkTTL(e.target.value)}
                  />
                </div>
              </div>
              {nkType === 'hash' && (
                <div className="form-field">
                  <label htmlFor="nk-field">Initial Field</label>
                  <input
                    id="nk-field"
                    className="input"
                    placeholder="field_name"
                    value={nkField}
                    onChange={(e) => setNkField(e.target.value)}
                  />
                </div>
              )}
              {nkType === 'zset' && (
                <div className="form-field">
                  <label htmlFor="nk-score">Initial Score</label>
                  <input
                    id="nk-score"
                    className="input"
                    value={nkScore}
                    onChange={(e) => setNkScore(e.target.value)}
                  />
                </div>
              )}
              <div className="form-field">
                <label htmlFor="nk-val">
                  {nkType === 'set' || nkType === 'zset' ? 'Initial Member' : 'Initial Value'}
                </label>
                <textarea
                  id="nk-val"
                  className="input"
                  style={{ height: 76, padding: 8, fontFamily: 'var(--font-mono)', resize: 'vertical' }}
                  value={nkValue}
                  onChange={(e) => setNkValue(e.target.value)}
                />
              </div>
              {nkError && <div className="form-error">{nkError}</div>}
            </div>
            <div className="modal-footer">
              <button type="button" className="btn" onClick={() => setShowNewModal(false)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-execute" disabled={saving}>
                Create Key
              </button>
            </div>
          </form>
        </div>
      )}
    </PanelGroup>
  );
}
