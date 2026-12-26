import { useCallback, useEffect, useRef, useState } from 'react';
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels';
import {
  ApiError,
  connectRedisSession,
  deleteRedisKey,
  fetchRedisKey,
  generateQueryId,
  mutateRedisKey,
  redisConnectPayload,
  scanRedisKeys,
  selectRedisDB,
} from '../api';
import type {
  RedisDataSourceConfig,
  RedisDeleteByRegexResponse,
  RedisKeyDetail,
  RedisKeySummary,
  RedisKeyType,
  RedisMutateKeyPayload,
  RedisSessionResponse,
} from '../types';
import { forgetKept, forgetMissing, keptNow, useKeepSources } from '../kept';
import { redisSource, sourceOfSession } from '../keptSources';
import type { RefusedChange } from '../redisEdit';
import { CloseIcon } from './Icons';
import { RedisBulkDeleteModal } from './RedisBulkDeleteModal';
import { RedisConsole } from './RedisConsole';
import { RedisKeyExplorer } from './RedisKeyExplorer';
import { RedisKeyViewer } from './RedisKeyViewer';
import { RedisPropertiesModal, makeRedisCopyName } from './RedisPropertiesModal';
import { RedisPubSub } from './RedisPubSub';
import { RedisServerDialog } from './RedisServerDialog';

interface RedisWorkspaceProps {
  session: RedisSessionResponse | null;
  showExplorer: boolean;
  dockSide: 'left' | 'right';
  onToggleDockSide: () => void;
  onSessionChange: (next: RedisSessionResponse) => void;
  onAuthError: () => void;
}

interface RedisKeyTab {
  key: string;
  type: RedisKeyType;
}

function keyTypeShort(t: RedisKeyType): string {
  switch (t) {
    case 'string': return 'STR';
    case 'hash': return 'HASH';
    case 'list': return 'LIST';
    case 'set': return 'SET';
    case 'zset': return 'ZSET';
    case 'stream': return 'STRM';
    default: return t.toUpperCase().slice(0, 3);
  }
}

export function RedisWorkspace({
  session,
  showExplorer,
  dockSide,
  onToggleDockSide,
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

  // Multi-tab key workspace
  const [openTabs, setOpenTabs] = useState<RedisKeyTab[]>([]);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [detail, setDetail] = useState<RedisKeyDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [viewerError, setViewerError] = useState<string | null>(null);
  const [viewerNotice, setViewerNotice] = useState<string | null>(null);
  const [refused, setRefused] = useState<RefusedChange | null>(null);

  // Multi-Redis Data Sources (in-memory)
  const [dataSources, setDataSources] = useState<RedisDataSourceConfig[]>([]);
  const [activeDsId, setActiveDsId] = useState('');
  const [copiedDs, setCopiedDs] = useState<RedisDataSourceConfig | null>(null);
  const [propsModal, setPropsModal] = useState<{ open: boolean; selectedId: string | null }>({
    open: false,
    selectedId: null,
  });
  const dsRef = useRef(dataSources);
  dsRef.current = dataSources;
  useKeepSources('redis', dataSources);

  // Bulk delete by regex modal
  const [bulkModal, setBulkModal] = useState<{
    open: boolean;
    initialRegex: string;
    initialScanPattern: string;
    autoPreview: boolean;
  }>({ open: false, initialRegex: '', initialScanPattern: '*', autoPreview: false });

  // + New Key modal state
  const [showNewModal, setShowNewModal] = useState(false);
  const [nkName, setNkName] = useState('');
  const [nkType, setNkType] = useState<'string' | 'hash' | 'list' | 'set' | 'zset'>('string');
  const [nkTTL, setNkTTL] = useState('');
  const [nkValue, setNkValue] = useState('');
  const [nkField, setNkField] = useState('');
  const [nkScore, setNkScore] = useState('0');
  const [nkError, setNkError] = useState('');

  const [bottom, setBottom] = useState<'console' | 'pubsub'>('console');
  const [showServer, setShowServer] = useState(false);

  const sessionRef = useRef(session);
  sessionRef.current = session;
  const onSessionChangeRef = useRef(onSessionChange);
  onSessionChangeRef.current = onSessionChange;

  // Seed initial Redis data source once connected
  useEffect(() => {
    if (!session) return;
    setDataSources((prev) => {
      if (prev.length > 0) return prev;
      const kept = keptNow();
      const saved = kept.list.filter((k) => k.engine === 'redis').map(redisSource);
      const known = sourceOfSession(saved, session);
      if (known) {
        setActiveDsId(known.id);
        return saved.map((d) => (d.id === known.id ? { ...d, db: session.db, serverVersion: session.serverVersion } : d));
      }
      const id = generateQueryId();
      const entry: RedisDataSourceConfig = {
        id,
        name: `redis@${session.host || '127.0.0.1'}`,
        color: 'none',
        host: session.host || '127.0.0.1',
        port: session.port || 6379,
        username: session.username || '',
        password: '',
        useCurrentPassword: true,
        db: session.db ?? 0,
        tls: Boolean(session.tls),
        tlsServerName: session.tlsServerName,
        useCurrentTls: Boolean(session.tlsCustomCa || session.tlsClientCert),
        serverVersion: session.serverVersion,
        isAuto: session.autoConnected,
        ...(kept.on ? { transient: true } : {}),
      };
      setActiveDsId(id);
      return [...saved, entry];
    });
  }, [session]);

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
      setRefused(null);
      setViewerError(null);
      setViewerNotice(null);
      try {
        const res = await fetchRedisKey(key);
        setDetail(res);
        setOpenTabs((prev) => {
          if (prev.some((t) => t.key === key)) {
            return prev.map((t) => (t.key === key ? { ...t, type: res.type } : t));
          }
          return [...prev, { key, type: res.type }];
        });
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

  const handleCloseTab = (key: string) => {
    setRefused(null);
    setOpenTabs((prev) => {
      const next = prev.filter((t) => t.key !== key);
      if (selectedKey === key) {
        if (next.length === 0) {
          setSelectedKey(null);
          setDetail(null);
        } else {
          const closedIdx = prev.findIndex((t) => t.key === key);
          const fallback = next[Math.max(0, closedIdx - 1)];
          void loadKey(fallback.key);
        }
      }
      return next;
    });
  };

  const handleSelectDB = async (dbIdx: number) => {
    try {
      const nextSess = await selectRedisDB(dbIdx);
      onSessionChange(nextSess);
      setDataSources((prev) =>
        prev.map((d) => (d.id === activeDsId ? { ...d, db: dbIdx } : d)),
      );
      setOpenTabs([]);
      setSelectedKey(null);
      setDetail(null);
      setRefused(null);
      await handleScan(pattern, '0', false);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onAuthError();
        return;
      }
      setKeysError(err instanceof Error ? err.message : 'Failed to switch DB.');
    }
  };

  /** Returns null when it is saved, or why it is not. */
  const saveChange = async (payload: RedisMutateKeyPayload): Promise<{ message: string; refused?: RefusedChange } | null> => {
    setSaving(true);
    setRefused(null);
    setViewerError(null);
    setViewerNotice(null);
    try {
      const updated = await mutateRedisKey(payload);
      if (updated.type === 'none') {
        handleCloseTab(payload.key);
        setViewerNotice('Key was removed (collection became empty).');
      } else {
        const oldKey = payload.key;
        setDetail(updated);
        setSelectedKey(updated.key);
        setOpenTabs((prev) => {
          const renamed = oldKey !== updated.key;
          if (renamed) {
            return prev.map((t) => (t.key === oldKey ? { key: updated.key, type: updated.type } : t));
          }
          if (prev.some((t) => t.key === updated.key)) {
            return prev.map((t) => (t.key === updated.key ? { ...t, type: updated.type } : t));
          }
          return [...prev, { key: updated.key, type: updated.type }];
        });
        setViewerNotice('Saved.');
      }
      void handleScan(pattern, '0', false);
      return null;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to update key.';
      if (err instanceof ApiError && err.status === 401) onAuthError();
      const conflict = err instanceof ApiError ? err.info.conflict : undefined;
      return { message, refused: conflict && { payload, conflict, message } };
    } finally {
      setSaving(false);
    }
  };

  const handleMutate = async (payload: RedisMutateKeyPayload) => {
    const failed = await saveChange(payload);
    if (failed?.refused) setRefused(failed.refused);
    else if (failed) setViewerError(failed.message);
    return failed === null;
  };

  const handleDelete = async (key: string) => {
    setSaving(true);
    setViewerError(null);
    try {
      await deleteRedisKey(key);
      handleCloseTab(key);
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

  const handleBulkDeleted = (res: RedisDeleteByRegexResponse) => {
    setDbSize(res.dbSize);
    setOpenTabs([]);
    setSelectedKey(null);
    setDetail(null);
    setRefused(null);
    void handleScan(pattern, '0', false);
  };

  const handleActivateDataSource = useCallback(
    async (ds: RedisDataSourceConfig) => {
      try {
        const nextSess = await connectRedisSession(redisConnectPayload(ds, keptNow().on));
        onSessionChange(nextSess);
        setActiveDsId(ds.id);
        setDataSources((prev) =>
          prev.map((x) => (x.id === ds.id ? { ...x, serverVersion: nextSess.serverVersion, usedAt: Date.now() } : x)),
        );
        setOpenTabs([]);
        setSelectedKey(null);
        setDetail(null);
        setRefused(null);
        await handleScan('*', '0', false);
        setPattern('*');
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          onAuthError();
          return;
        }
        setKeysError(err instanceof Error ? err.message : 'Failed to switch Redis data source.');
      }
    },
    [onSessionChange, onAuthError, handleScan],
  );

  const handleSaveDataSources = useCallback(
    async (nextList: RedisDataSourceConfig[], selectedId: string, closeModal: boolean) => {
      const target = nextList.find((d) => d.id === selectedId);
      if (target) {
        const nextSess = await connectRedisSession(redisConnectPayload(target, keptNow().on));
        onSessionChange(nextSess);
        setActiveDsId(target.id);
        setDataSources(
          nextList.map((d) =>
            d.id === target.id ? { ...d, serverVersion: nextSess.serverVersion, usedAt: Date.now() } : d,
          ),
        );
        forgetMissing(dsRef.current, nextList);
        setOpenTabs([]);
        setSelectedKey(null);
        setDetail(null);
        setRefused(null);
        await handleScan('*', '0', false);
        setPattern('*');
      } else {
        setDataSources(nextList);
        forgetMissing(dsRef.current, nextList);
      }
      if (closeModal) setPropsModal({ open: false, selectedId: null });
    },
    [onSessionChange, handleScan],
  );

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

    const payload: RedisMutateKeyPayload = { key: keyName, type: nkType, op: 'set', ttl, expected: { type: 'none' } };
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
    const failed = await saveChange(payload);
    if (failed) {
      setNkError(failed.message);
      return;
    }
    setShowNewModal(false);
    setNkName('');
    setNkValue('');
    setNkField('');
    setNkTTL('');
    setNkScore('0');
  };

  const activeDB = session?.db ?? 0;

  const bottomTabs = (
    <div role="tablist" style={{ display: 'flex', gap: 4 }}>
      {(['console', 'pubsub'] as const).map((id) => (
        <button
          key={id}
          type="button"
          role="tab"
          aria-selected={bottom === id}
          className={`redis-info-tab${bottom === id ? ' active' : ''}`}
          onClick={() => setBottom(id)}
        >
          {id === 'console' ? 'Console' : 'Pub/Sub'}
        </button>
      ))}
    </div>
  );

  const renderExplorer = () => (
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
      dataSources={dataSources}
      activeDataSourceId={activeDsId}
      hasCopiedDataSource={Boolean(copiedDs)}
      dockSide={dockSide}
      onToggleDockSide={onToggleDockSide}
      onPatternChange={setPattern}
      onSearch={(override) => void handleScan(override ?? pattern, '0', false)}
      onLoadMore={() => void handleScan(pattern, cursor, true)}
      onSelectDB={(d) => void handleSelectDB(d)}
      onSelectKey={(k) => void loadKey(k)}
      onDeleteKey={(k) => void handleDelete(k)}
      onOpenNewKey={() => {
        setNkError('');
        setShowNewModal(true);
      }}
      onOpenBulkDelete={(initialRegex = '', initialScanPattern = '*', autoPreview = false) =>
        setBulkModal({ open: true, initialRegex, initialScanPattern, autoPreview })
      }
      onOpenInfo={() => setShowServer(true)}
      onOpenProperties={(dsId) =>
        setPropsModal({ open: true, selectedId: dsId || activeDsId || dsRef.current[0]?.id || null })
      }
      onAddDataSource={() => {
        const base = dsRef.current.find((d) => d.id === activeDsId) ?? dsRef.current[0];
        const id = generateQueryId();
        setDataSources((prev) => [
          ...prev,
          {
            id,
            name: `redis@${base?.host || '127.0.0.1'}/db0`,
            color: 'none',
            host: base?.host || '127.0.0.1',
            port: base?.port || 6379,
            username: base?.username || '',
            password: '',
            useCurrentPassword: false,
            db: 0,
            tls: base?.tls || false,
          },
        ]);
        setPropsModal({ open: true, selectedId: id });
      }}
      onActivateDataSource={(ds) => void handleActivateDataSource(ds)}
      onCopyDataSource={(dsId) => {
        const src = dsRef.current.find((d) => d.id === dsId);
        if (!src) return null;
        setCopiedDs({ ...src });
        return src.name;
      }}
      onPasteDataSource={() => {
        if (!copiedDs) return null;
        const name = makeRedisCopyName(copiedDs.name, dsRef.current);
        setDataSources((prev) => [...prev, { ...copiedDs, id: generateQueryId(), name, isAuto: false, secretsFrom: copiedDs.secretsFrom ?? copiedDs.id }]);
        return name;
      }}
      onDuplicateDataSource={(dsId) => {
        const src = dsRef.current.find((d) => d.id === dsId);
        if (!src) return null;
        const name = makeRedisCopyName(src.name, dsRef.current);
        setDataSources((prev) => [...prev, { ...src, id: generateQueryId(), name, isAuto: false, secretsFrom: src.secretsFrom ?? src.id }]);
        return name;
      }}
      onRemoveDataSource={(dsId) => {
        const list = dsRef.current;
        if (list.length <= 1) return;
        const next = list.filter((d) => d.id !== dsId);
        setDataSources(next);
        forgetKept(dsId);
        if (dsId === activeDsId && next[0]) void handleActivateDataSource(next[0]);
      }}
    />
  );

  return (
    <PanelGroup key={`redis-${dockSide}`} direction="horizontal" style={{ height: '100%', width: '100%' }}>
      {showExplorer && dockSide === 'left' && (
        <>
          <Panel defaultSize={24} minSize={16} maxSize={45} order={1}>
            <div className="island-panel">{renderExplorer()}</div>
          </Panel>
          <PanelResizeHandle className="resize-handle-h" />
        </>
      )}

      <Panel defaultSize={showExplorer ? 76 : 100} minSize={40} order={2}>
        <PanelGroup direction="vertical" style={{ height: '100%', width: '100%' }}>
          <Panel defaultSize={64} minSize={24}>
            <div className="island-panel" style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
              {openTabs.length > 0 && (
                <div className="tab-bar dg-tab-bar" role="tablist">
                  {openTabs.map((t) => {
                    const active = selectedKey === t.key;
                    return (
                      <div
                        key={t.key}
                        role="tab"
                        aria-selected={active}
                        className={`tab-item${active ? ' active' : ''}`}
                        onClick={() => void loadKey(t.key)}
                        onAuxClick={(e) => {
                          if (e.button === 1) {
                            e.preventDefault();
                            handleCloseTab(t.key);
                          }
                        }}
                        title={`${t.key} (middle-click to close)`}
                      >
                        <span className={`redis-type-badge redis-t-${t.type}`} style={{ fontSize: 9, padding: '0 4px' }}>
                          {keyTypeShort(t.type)}
                        </span>
                        <span className="status-mono" style={{ maxWidth: 180, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {t.key}
                        </span>
                        <button
                          type="button"
                          className="tab-close"
                          aria-label={`Close ${t.key}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleCloseTab(t.key);
                          }}
                        >
                          <CloseIcon size={10} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
                <RedisKeyViewer
                  detail={detail}
                  loading={detailLoading}
                  saving={saving}
                  error={viewerError}
                  notice={viewerNotice}
                  refused={refused}
                  onRefresh={() => {
                    if (selectedKey) void loadKey(selectedKey);
                  }}
                  onMutate={handleMutate}
                  onDelete={handleDelete}
                  onCloseKey={handleCloseTab}
                  onDismissRefused={() => setRefused(null)}
                  onDismissNotice={() => setViewerNotice(null)}
                  onDismissError={() => setViewerError(null)}
                />
              </div>
            </div>
          </Panel>

          <PanelResizeHandle className="resize-handle-v" />

          <Panel defaultSize={36} minSize={18}>
            <div className="island-panel">
              <div className="redis-bottom" hidden={bottom !== 'console'}>
                <RedisConsole
                  tabs={bottomTabs}
                  db={activeDB}
                  onCommandExecuted={(db) => {
                    if (db !== activeDB) {
                      void handleSelectDB(db);
                      return;
                    }
                    void handleScan(pattern, '0', false);
                    if (selectedKey) void loadKey(selectedKey);
                  }}
                />
              </div>
              <div className="redis-bottom" hidden={bottom !== 'pubsub'}>
                <RedisPubSub tabs={bottomTabs} onAuthError={onAuthError} />
              </div>
            </div>
          </Panel>
        </PanelGroup>
      </Panel>

      {showExplorer && dockSide === 'right' && (
        <>
          <PanelResizeHandle className="resize-handle-h" />
          <Panel defaultSize={24} minSize={16} maxSize={45} order={3}>
            <div className="island-panel">{renderExplorer()}</div>
          </Panel>
        </>
      )}

      {bulkModal.open && (
        <RedisBulkDeleteModal
          db={activeDB}
          initialRegex={bulkModal.initialRegex}
          initialScanPattern={bulkModal.initialScanPattern}
          autoPreview={bulkModal.autoPreview}
          onDeleted={handleBulkDeleted}
          onAuthError={onAuthError}
          onClose={() => setBulkModal((m) => ({ ...m, open: false }))}
        />
      )}

      {propsModal.open && (
        <RedisPropertiesModal
          dataSources={dataSources}
          activeDataSourceId={activeDsId}
          initialSelectedId={propsModal.selectedId}
          onSave={handleSaveDataSources}
          onClose={() => setPropsModal({ open: false, selectedId: null })}
        />
      )}

      {showServer && (
        <RedisServerDialog
          db={activeDB}
          onOpenKey={(key) => {
            setShowServer(false);
            void loadKey(key);
          }}
          onAuthError={onAuthError}
          onClose={() => setShowServer(false)}
        />
      )}

      {showNewModal && (
        <div className="modal-backdrop" onClick={() => setShowNewModal(false)}>
          <form className="modal-card" style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()} onSubmit={handleCreateKey}>
            <div className="modal-header">
              <span>New Redis Key (db{activeDB})</span>
              <button type="button" className="btn btn-icon btn-ghost" onClick={() => setShowNewModal(false)}>
                <CloseIcon size={12} />
              </button>
            </div>
            <div className="form-grid" style={{ padding: 14 }}>
              <div className="form-field">
                <label htmlFor="nk-name">Key Name</label>
                <input id="nk-name" className="input" placeholder="e.g. session:user:42" value={nkName} onChange={(e) => setNkName(e.target.value)} autoFocus />
              </div>
              <div className="form-row">
                <div className="form-field">
                  <label htmlFor="nk-type">Type</label>
                  <select id="nk-type" className="input" value={nkType} onChange={(e) => setNkType(e.target.value as 'string' | 'hash' | 'list' | 'set' | 'zset')}>
                    <option value="string">string</option>
                    <option value="hash">hash</option>
                    <option value="list">list</option>
                    <option value="set">set</option>
                    <option value="zset">zset</option>
                  </select>
                </div>
                <div className="form-field">
                  <label htmlFor="nk-ttl">TTL (sec)</label>
                  <input id="nk-ttl" className="input" placeholder="Optional" value={nkTTL} onChange={(e) => setNkTTL(e.target.value)} />
                </div>
              </div>
              {nkType === 'hash' && (
                <div className="form-field">
                  <label htmlFor="nk-field">Initial Field</label>
                  <input id="nk-field" className="input" placeholder="field_name" value={nkField} onChange={(e) => setNkField(e.target.value)} />
                </div>
              )}
              {nkType === 'zset' && (
                <div className="form-field">
                  <label htmlFor="nk-score">Initial Score</label>
                  <input id="nk-score" className="input" value={nkScore} onChange={(e) => setNkScore(e.target.value)} />
                </div>
              )}
              <div className="form-field">
                <label htmlFor="nk-val">{nkType === 'set' || nkType === 'zset' ? 'Initial Member' : 'Initial Value'}</label>
                <textarea id="nk-val" className="input" style={{ height: 76, padding: 8, fontFamily: 'var(--font-mono)', resize: 'vertical' }} value={nkValue} onChange={(e) => setNkValue(e.target.value)} />
              </div>
              {nkError && <div className="form-error">{nkError}</div>}
            </div>
            <div className="modal-footer">
              <button type="button" className="btn" onClick={() => setShowNewModal(false)}>Cancel</button>
              <button type="submit" className="btn btn-execute" disabled={saving}>Create Key</button>
            </div>
          </form>
        </div>
      )}
    </PanelGroup>
  );
}
