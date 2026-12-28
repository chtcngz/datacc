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
import { sshCopy, sshOf } from '../ssh';
import type { RefusedChange } from '../redisEdit';
import { useExplorerSize } from '../explorerSize';
import { afterKeyChange, sortKeys, withKeys } from '../redisKeys';
import { useTabInView } from '../useTabInView';
import { ChevronDownIcon, ChevronUpIcon, CloseIcon, PlusIcon } from './Icons';
import { RedisBulkDeleteModal } from './RedisBulkDeleteModal';
import { RedisConsole } from './RedisConsole';
import { RedisKeyExplorer } from './RedisKeyExplorer';
import { RedisKeyViewer } from './RedisKeyViewer';
import { RedisPropertiesModal, makeRedisCopyName } from './RedisPropertiesModal';
import { RedisMonitor } from './RedisMonitor';
import { RedisPubSub } from './RedisPubSub';
import { RedisServerDialog } from './RedisServerDialog';

interface RedisWorkspaceProps {
  session: RedisSessionResponse | null;
  showExplorer: boolean;
  dockSide: 'left' | 'right';
  onToggleDockSide: () => void;
  onSessionChange: (next: RedisSessionResponse) => void;
  onAuthError: () => void;
  /** Another engine is in view; this screen waits behind it as it is. */
  hidden?: boolean;
  /** A key the search found; opened once, and then onOpened is called. */
  open?: string | null;
  onOpened?: () => void;
}

/** Keys a search or "Load More" brings, when there are as many. */
const KEYS_AT_ONCE = 200;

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
  hidden = false,
  open = null,
  onOpened,
}: RedisWorkspaceProps) {
  const treeSize = useExplorerSize(24, 16);
  const [pattern, setPattern] = useState('*');
  const [keys, setKeys] = useState<RedisKeySummary[]>([]);
  const [cursor, setCursor] = useState('0');
  const [hasMore, setHasMore] = useState(false);
  const [dbSize, setDbSize] = useState(session?.dbSize ?? 0);
  const [keysLoading, setKeysLoading] = useState(false);
  /** Keys the search in hand looked at, about. */
  const [keysScanned, setKeysScanned] = useState(0);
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
  const [nkType, setNkType] = useState<'string' | 'hash' | 'list' | 'set' | 'zset' | 'stream'>('string');
  const [nkTTL, setNkTTL] = useState('');
  const [nkValue, setNkValue] = useState('');
  const [nkField, setNkField] = useState('');
  const [nkScore, setNkScore] = useState('0');
  const [nkId, setNkId] = useState('');
  const [nkEntry, setNkEntry] = useState([{ field: '', value: '' }]);
  const [nkError, setNkError] = useState('');

  const [bottom, setBottom] = useState<'console' | 'pubsub' | 'monitor'>('console');
  /** The lower panel shows its tabs only, until it is wanted. */
  const [bottomOpen, setBottomOpen] = useState(false);
  const [showServer, setShowServer] = useState(false);

  const sessionRef = useRef(session);
  sessionRef.current = session;
  const onSessionChangeRef = useRef(onSessionChange);
  onSessionChangeRef.current = onSessionChange;
  // The list is read when the screen opens, not again whenever the app around it is drawn.
  const onAuthErrorRef = useRef(onAuthError);
  onAuthErrorRef.current = onAuthError;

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
        ...sshOf(session),
        ...(kept.on ? { transient: true } : {}),
      };
      setActiveDsId(id);
      return [...saved, entry];
    });
  }, [session]);

  // The search in hand: a newer one, or Stop, takes its place.
  const scanTurn = useRef(0);
  /** The pattern the list was read with. The box may say something else by now. */
  const listedPattern = useRef('*');
  const keysRef = useRef(keys);
  keysRef.current = keys;

  /**
   * Reads keys until there are `atLeast` new ones or no more. The keys come into the list as they are
   * found; with `quiet` the list stays as it is until all are read.
   */
  const handleScan = useCallback(
    async (
      pat: string,
      { from = '0', append = false, atLeast = KEYS_AT_ONCE, quiet = false }: { from?: string; append?: boolean; atLeast?: number; quiet?: boolean } = {},
    ) => {
      const turn = ++scanTurn.current;
      listedPattern.current = pat;
      setKeysLoading(true);
      setKeysError(null);
      setKeysScanned(0);
      let found: RedisKeySummary[] = [];
      let scanned = 0;
      let next = from;
      let fresh = !append;
      try {
        for (let more = true; more; ) {
          const res = await scanRedisKeys(pat, next, Math.min(500, atLeast));
          if (turn !== scanTurn.current) return;
          next = res.cursor;
          scanned += res.scanned;
          found = withKeys(found, res.keys);
          more = res.hasMore && found.length < atLeast;
          setDbSize(res.dbSize);
          const curSess = sessionRef.current;
          if (curSess && curSess.dbSize !== res.dbSize) {
            onSessionChangeRef.current({ ...curSess, dbSize: res.dbSize });
          }
          if (quiet && more) continue;
          setKeysScanned(scanned);
          setCursor(res.cursor);
          setHasMore(res.hasMore);
          const all = quiet ? found : res.keys;
          const replace = fresh;
          fresh = false;
          setKeys((prev) => (replace ? sortKeys(all) : withKeys(prev, all)));
        }
      } catch (err) {
        if (turn !== scanTurn.current) return;
        if (err instanceof ApiError && err.status === 401) {
          onAuthErrorRef.current();
          return;
        }
        setKeysError(err instanceof Error ? err.message : 'Failed to scan Redis keys.');
      } finally {
        if (turn === scanTurn.current) setKeysLoading(false);
      }
    },
    [],
  );

  const stopScan = () => {
    scanTurn.current += 1;
    setKeysLoading(false);
  };

  /** Reads the list again, as far as it was read. */
  const refreshKeys = () =>
    handleScan(listedPattern.current, { atLeast: Math.max(KEYS_AT_ONCE, keysRef.current.length), quiet: true });

  // Back in view: the list as it was, brought up to date behind it, unless it is long to read.
  const wasHidden = useRef(hidden);
  const refreshRef = useRef(refreshKeys);
  refreshRef.current = refreshKeys;
  useEffect(() => {
    if (wasHidden.current && !hidden && !keysLoading && keysRef.current.length <= 2000) void refreshRef.current();
    wasHidden.current = hidden;
    // Only when it comes into view or goes.
  }, [hidden]);

  /** Brings a change made here into the list, which stays as far as it was read. */
  const noteKeyChange = (was: string, now: RedisKeySummary | null, added: number) => {
    setKeys((prev) => afterKeyChange(prev, was, now, listedPattern.current));
    const curSess = sessionRef.current;
    const size = Math.max(0, dbSize + added);
    setDbSize(size);
    if (added !== 0 && curSess) onSessionChange({ ...curSess, dbSize: size });
  };

  useEffect(() => {
    void handleScan('*');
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

  const onOpenedRef = useRef(onOpened);
  onOpenedRef.current = onOpened;
  useEffect(() => {
    if (open === null) return;
    onOpenedRef.current?.();
    void loadKey(open);
    // Not again for a new loadKey, which there is whenever the app is drawn.
  }, [open]);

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
      await handleScan(pattern);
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
        noteKeyChange(payload.key, null, -1);
        handleCloseTab(payload.key);
        setViewerNotice('Key was removed (collection became empty).');
      } else {
        const oldKey = payload.key;
        noteKeyChange(oldKey, { key: updated.key, type: updated.type, ttl: updated.ttl }, payload.expected?.type === 'none' ? 1 : 0);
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
      const { deleted } = await deleteRedisKey(key);
      noteKeyChange(key, null, -deleted);
      handleCloseTab(key);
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
    void refreshKeys();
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
        await handleScan('*');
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
        await handleScan('*');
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
    } else if (nkType === 'stream') {
      const entry = nkEntry.map((e) => ({ field: e.field.trim(), value: e.value })).filter((e) => e.field || e.value);
      if (entry.length === 0 || entry.some((e) => !e.field)) {
        setNkError(entry.length === 0 ? 'A stream begins with an entry: give it at least one field.' : 'Each value needs a field name.');
        return;
      }
      payload.hashEntries = entry;
      payload.field = nkId.trim();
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
    setNkId('');
    setNkEntry([{ field: '', value: '' }]);
  };

  const tabBarRef = useTabInView(selectedKey, openTabs.length);

  useEffect(() => {
    if (!showNewModal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowNewModal(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [showNewModal]);

  const activeDB = session?.db ?? 0;

  const openNewKey = () => {
    setNkError('');
    setShowNewModal(true);
  };

  const bottomTabs = (
    <div role="tablist" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
      {(['console', 'pubsub', 'monitor'] as const).map((id) => (
        <button
          key={id}
          type="button"
          role="tab"
          aria-selected={bottomOpen && bottom === id}
          className={`redis-info-tab${bottomOpen && bottom === id ? ' active' : ''}`}
          onClick={() => {
            setBottom(id);
            setBottomOpen(!bottomOpen || bottom !== id);
          }}
        >
          {{ console: 'Console', pubsub: 'Pub/Sub', monitor: 'Live commands' }[id]}
        </button>
      ))}
      <button
        type="button"
        className="btn btn-icon btn-ghost dg-tb-btn"
        onClick={() => setBottomOpen(!bottomOpen)}
        title={bottomOpen ? 'Close this panel' : 'Open this panel'}
        aria-label={bottomOpen ? 'Close this panel' : 'Open this panel'}
        aria-expanded={bottomOpen}
      >
        {bottomOpen ? <ChevronDownIcon size={13} /> : <ChevronUpIcon size={13} />}
      </button>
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
      scanned={keysScanned}
      onSearch={(override) => {
        const wanted = override ?? pattern;
        void (wanted === listedPattern.current ? refreshKeys() : handleScan(wanted));
      }}
      onStopSearch={stopScan}
      onLoadMore={() => void handleScan(listedPattern.current, { from: cursor, append: true })}
      onSelectDB={(d) => void handleSelectDB(d)}
      onSelectKey={(k) => void loadKey(k)}
      onDeleteKey={(k) => void handleDelete(k)}
      onOpenNewKey={openNewKey}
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
            ...sshCopy(base),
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
          <Panel {...treeSize} order={1}>
            <div className="island-panel">{renderExplorer()}</div>
          </Panel>
          <PanelResizeHandle className="resize-handle-h" />
        </>
      )}

      <Panel defaultSize={showExplorer ? 100 - treeSize.defaultSize : 100} minSize={40} order={2}>
        <PanelGroup direction="vertical" className={bottomOpen ? undefined : 'bottom-closed'} style={{ height: '100%', width: '100%' }}>
          <Panel defaultSize={64} minSize={24}>
            <div className="island-panel" style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
              {openTabs.length > 0 && (
                <div className="tab-bar dg-tab-bar" role="tablist" ref={tabBarRef}>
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
                        <span className={`redis-type-badge redis-t-${t.type}`} style={{ fontSize: 11, padding: '0 4px' }}>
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
                  onNewKey={openNewKey}
                  onOpenConsole={() => {
                    setBottom('console');
                    setBottomOpen(true);
                  }}
                  onOpenServer={() => setShowServer(true)}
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
                    void refreshKeys();
                    if (selectedKey) void loadKey(selectedKey);
                  }}
                />
              </div>
              <div className="redis-bottom" hidden={bottom !== 'pubsub'}>
                <RedisPubSub tabs={bottomTabs} onAuthError={onAuthError} />
              </div>
              <div className="redis-bottom" hidden={bottom !== 'monitor'}>
                <RedisMonitor tabs={bottomTabs} onAuthError={onAuthError} />
              </div>
            </div>
          </Panel>
        </PanelGroup>
      </Panel>

      {showExplorer && dockSide === 'right' && (
        <>
          <PanelResizeHandle className="resize-handle-h" />
          <Panel {...treeSize} order={3}>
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
                  <select id="nk-type" className="input" value={nkType} onChange={(e) => setNkType(e.target.value as typeof nkType)}>
                    <option value="string">string</option>
                    <option value="hash">hash</option>
                    <option value="list">list</option>
                    <option value="set">set</option>
                    <option value="zset">zset</option>
                    <option value="stream">stream</option>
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
              {nkType === 'stream' ? (
                <>
                  <div className="form-field">
                    <label htmlFor="nk-id">ID of the First Entry</label>
                    <input id="nk-id" className="input" placeholder="Optional; Redis makes one from the time" value={nkId} onChange={(e) => setNkId(e.target.value)} />
                  </div>
                  <div className="form-field" role="group" aria-label="First entry">
                    <label>First Entry</label>
                    {nkEntry.map((entry, i) => {
                      const change = (part: Partial<typeof entry>) => setNkEntry(nkEntry.map((e, at) => (at === i ? { ...e, ...part } : e)));
                      return (
                        <div key={i} className="redis-stream-row">
                          <input className="input" style={{ flex: 2, minWidth: 0 }} placeholder="Field" aria-label={`Field ${i + 1}`} value={entry.field} onChange={(e) => change({ field: e.target.value })} />
                          <input className="input" style={{ flex: 3, minWidth: 0 }} placeholder="Value" aria-label={`Value ${i + 1}`} value={entry.value} onChange={(e) => change({ value: e.target.value })} />
                          <button type="button" className="btn btn-icon btn-ghost" title="Remove this field" aria-label={`Remove field ${i + 1}`} disabled={nkEntry.length === 1} onClick={() => setNkEntry(nkEntry.filter((_, at) => at !== i))}>
                            <CloseIcon size={11} />
                          </button>
                        </div>
                      );
                    })}
                    <button type="button" className="btn" style={{ alignSelf: 'flex-start' }} onClick={() => setNkEntry([...nkEntry, { field: '', value: '' }])}>
                      <PlusIcon size={11} />
                      <span>Add Field</span>
                    </button>
                  </div>
                </>
              ) : (
              <div className="form-field">
                <label htmlFor="nk-val">{nkType === 'set' || nkType === 'zset' ? 'Initial Member' : 'Initial Value'}</label>
                <textarea id="nk-val" className="input" style={{ height: 76, padding: 8, fontFamily: 'var(--font-mono)', resize: 'vertical' }} value={nkValue} onChange={(e) => setNkValue(e.target.value)} />
              </div>
              )}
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
