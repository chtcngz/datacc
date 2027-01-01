import { useCallback, useEffect, useRef, useState } from 'react';
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels';
import {
  ApiError,
  cancelQuery,
  closeConsole,
  connectKafka,
  connectNats,
  connectRedisSession,
  connectSession,
  fetchQueryStatus,
  executeQuery,
  exportQueryBlob,
  type ServerFormat,
  fetchHealth,
  fetchKafkaSession,
  fetchNatsSession,
  fetchRedisSession,
  fetchSchema,
  fetchSession,
  fetchTableDDL,
  openWorkspace,
  closeWorkspace,
  generateQueryId,
  importRows,
  mutateData,
  putWorkspace,
  setAuthToken,
  putTheme,
  quitDatacc,
  redisConnectPayload,
} from './api';
import { ConsolePane } from './components/ConsolePane';
import { ConnectScreen } from './components/ConnectScreen';
import { DataSourcesModal, makeCopyName } from './components/DataSourcesModal';
import { EngineIcon } from './components/EngineIcon';
import {
  ActivityIcon,
  ClockIcon,
  ConsoleIcon,
  DataccLogoIcon,
  DatabaseIcon,
  HttpIcon,
  FunctionIcon,
  IndexIcon,
  MoonIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
  SidebarToggleIcon,
  SunIcon,
  TableIcon,
  TypeTextIcon,
  ViewIcon, PowerIcon } from './components/Icons';
import { PgServerDialog, type PgServerView } from './components/PgServerDialog';
import { CompareDialog, type CompareSide } from './components/CompareDialog';
import { DiagramView, type DiagramTarget } from './components/DiagramView';
import { ImportDialog, type ImportTarget } from './components/ImportDialog';
import { KafkaWorkspace } from './components/KafkaWorkspace';
import { NatsWorkspace } from './components/NatsWorkspace';
import { ParametersModal } from './components/ParametersModal';
import { QuickDoc } from './components/QuickDoc';
import { RedisWorkspace } from './components/RedisWorkspace';
import { SchemaExplorer } from './components/SchemaExplorer';
import { SearchEverywhere, type SearchItem, type SearchServers } from './components/SearchEverywhere';
import { addEndpoint } from './natsEndpoints';
import { forgetKept, forgetMissing, keepConnected, keptNow, loadKept, touchKept, useKept, useKeepSources } from './kept';
import { noSsh, sshCopy, sshOf } from './ssh';
import { keptPayload, lastUsedFirst, pgConnectPayload, pgSource, redisSource, sourceOfSession, type KeptConnection } from './keptSources';
import { applyLook, onLook } from './palette';
import { inOwnWindow, onWindowClosing, tellTheme } from './ownWindow';
import { HttpWorkspace } from './components/HttpWorkspace';
import { askHost, onHostService, onHostSql, onStay, serverName, tellHost, type HostSql } from './engineHost';
import type { HostService } from './httpService';
import { ENGINE_LABEL, ENGINES, RAIL_NAME } from './engines';
import { useExplorerSize } from './explorerSize';
import { truncatedExportNotice } from './exportOutcome';
import { queuePositionOf } from './queueStatus';
import type { CursorPosition } from './components/SqlEditor';
import { StructureDialog, type StructureChange } from './components/StructureDialog';
import { TokenScreen } from './components/TokenScreen';
import { UnsavedChangesModal, type UnsavedChangesPrompt } from './components/UnsavedChangesModal';
import {
  changesByTable,
  countPendingChanges,
  emptyPendingChanges,
  triggerBlobDownload,
  valuesEqual,
} from './sqlPreview';
import type { RelatedRows } from './cellCondition';
import { readCopySettings, setCopySettings, useCopySettings } from './copyFormat';
import { setCellsTo, setCellValues, setRowsDeleted, type CellEdits } from './pendingEdits';
import type { PastePlan } from './gridPaste';
import { decodeText } from './importFile';
import { fillParams, findParams, type ParamValue, type QueryParam } from './queryParams';
import { searchable } from './searchGroups';
import { DoubleShift } from './searchRank';
import type { SqlObject } from './sqlObjects';
import { pinTab, tabAfterClosing } from './tabList';
import { ident, qualified } from './tableSql';
import { sourceTables } from './resultSource';
import { afterRun, countSql, isPageable, resultTabsOf, withAppliedChanges, type ResultTab } from './resultTabs';
import { nextConsoleTitle, readWorkspace, saveWorkspace, type SavedTab } from './savedWorkspace';
import { pagedOrderBy } from './sortClause';
import { startEngine } from './startEngine';
import { heavyStatements, isReadOnlySql, unboundedStatements, type HeavyStatement } from './sqlStatement';
import { describeLoss, lossOf } from './tabLoss';
import type {
  ApiErrorInfo,
  ConsoleRef,
  ConnectPayload,
  ConsoleTab,
  DatabaseSchemaState,
  DataSourceConfig,
  EngineMode,
  ScreenMode,
  KafkaConnectPayload,
  KafkaSession,
  NatsConnectPayload,
  NatsSession,
  QueryHistoryEntry,
  RedisConnectPayload,
  RedisSessionResponse,
  RoutineInfo,
  SchemaResponse,
  SessionResponse,
  TableInfo,
  ThemeMode,
} from './types';
import { keyHint } from './keyHint';

type AppStage = 'loading' | 'auth' | 'connect' | 'ide' | 'ended';

interface BootstrapParams {
  urlTheme: ThemeMode | null;
}

function bootstrapFromURL(): BootstrapParams {
  const params = new URLSearchParams(window.location.search);
  const rawToken = params.get('token');
  if (rawToken !== null) {
    setAuthToken(rawToken);
    params.delete('token');
    const rest = params.toString();
    const nextURL = `${window.location.pathname}${rest ? `?${rest}` : ''}${window.location.hash}`;
    window.history.replaceState(null, '', nextURL);
  }
  const rawTheme = params.get('theme')?.toLowerCase();
  const urlTheme: ThemeMode | null =
    rawTheme === 'light' ? 'light' : rawTheme === 'dark' ? 'dark' : null;
  if (urlTheme) {
    document.documentElement.dataset.theme = urlTheme;
  }
  applyLook(window.location.hash);
  return { urlTheme };
}

const initialBootstrap = bootstrapFromURL();

/** How often a running query is asked whether it waits for others. */
const QUEUE_POLL_MS = 1000;

function buildTableSelectSQL(
  schemaName: string,
  tableName: string,
  whereClause: string,
  orderByClause: string,
  limit: number | null,
  page: number,
  primaryKey: string[],
): string {
  const parts = [`SELECT * FROM ${ident(schemaName)}.${ident(tableName)}`];
  const w = whereClause.trim();
  if (w) parts.push(`WHERE ${w}`);
  const o = pagedOrderBy(orderByClause, primaryKey);
  if (o) parts.push(`ORDER BY ${o}`);
  if (limit === null) return `${parts.join(' ')};`;
  // Request limit + 1 so backend detects whether another page exists (truncated = true).
  parts.push(`LIMIT ${limit + 1}`);
  const offset = Math.max(0, page) * limit;
  if (offset > 0) parts.push(`OFFSET ${offset}`);
  return `${parts.join(' ')};`;
}

/** The statement whose result is in view. */
function shownSql(tab: ConsoleTab): string {
  return tab.results[tab.activeResult]?.sql ?? tab.executedSql;
}

function restoreTab(saved: SavedTab): ConsoleTab {
  const tab = createTab(saved.title, saved.database, saved.sql, saved.source ?? null, saved.kind);
  return {
    ...tab,
    limit: saved.limit,
    activeSchema: saved.activeSchema ?? tab.activeSchema,
    whereClause: saved.whereClause ?? '',
    orderByClause: saved.orderByClause ?? '',
    manualTx: saved.manualTx ?? false,
    pinned: saved.pinned ?? false,
  };
}

/** A console's requests run on its own connection; a table's on a pooled one. */
function consoleRefOf(tab: ConsoleTab | undefined): ConsoleRef {
  if (tab?.kind !== 'console') return {};
  return { consoleId: tab.id, inTransaction: tab.txStatus !== 'idle', manualTx: tab.manualTx };
}

function createTab(
  title: string,
  database: string,
  sql = '',
  sourceTablePreview: { schema: string; table: string } | null = null,
  kind: 'console' | 'table' = sourceTablePreview ? 'table' : 'console',
  viewMode: 'data' | 'ddl' = 'data',
): ConsoleTab {
  return {
    id: generateQueryId(),
    kind,
    viewMode,
    title,
    database,
    sql,
    executedSql: '',
    sourceTablePreview,
    whereClause: '',
    orderByClause: '',
    totalRowCount: null,
    countingRows: false,
    ddlData: null,
    ddlLoading: false,
    ddlError: null,
    activeSchema: sourceTablePreview?.schema ?? 'public',
    running: false,
    cancelling: false,
    activeQueryId: null,
    startedAt: null,
    elapsedMs: 0,
    result: null,
    results: [],
    activeResult: 0,
    error: null,
    failedRun: null,
    limit: 500,
    page: 0,
    pendingChanges: emptyPendingChanges(),
    txStatus: 'idle',
    manualTx: false,
    applying: false,
    mutateError: null,
    applyNotice: null,
  };
}

function formatStatusDuration(ms: number): string {
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)} s`;
  return `${ms.toFixed(ms < 10 ? 2 : 1)} ms`;
}

export default function App() {
  const hasURLThemeRef = useRef(initialBootstrap.urlTheme !== null);
  const treeSize = useExplorerSize(21, 14);

  const [stage, setStage] = useState<AppStage>('loading');
  const [authError, setAuthError] = useState('');
  const [theme, setTheme] = useState<ThemeMode>(initialBootstrap.urlTheme ?? 'dark');
  const [activeEngine, setActiveEngine] = useState<ScreenMode>('postgres');
  const [session, setSession] = useState<SessionResponse | null>(null);
  const [redisSession, setRedisSession] = useState<RedisSessionResponse | null>(null);
  const [kafkaSession, setKafkaSession] = useState<KafkaSession | null>(null);
  const [natsSession, setNatsSession] = useState<NatsSession | null>(null);
  // Their screens are opened once they are looked at, and anew for each connection.
  const [kafkaScreen, setKafkaScreen] = useState(0);
  const [natsScreen, setNatsScreen] = useState(0);
  const [schema, setSchema] = useState<SchemaResponse | null>(null);
  const [schemaLoading, setSchemaLoading] = useState(false);
  const [schemaError, setSchemaError] = useState<string | null>(null);
  // Schemas of the server's other databases, by name, and the connection they were read on: an
  // answer that comes after another server was connected is dropped.
  const [otherSchemas, setOtherSchemas] = useState<Record<string, DatabaseSchemaState>>({});
  const otherSchemasRef = useRef(otherSchemas);
  otherSchemasRef.current = otherSchemas;
  const connectionSeqRef = useRef(0);
  const [includeSystem, setIncludeSystem] = useState(false);
  const [showExplorer, setShowExplorer] = useState(true);
  const [explorerSide, setExplorerSide] = useState<'left' | 'right'>('left');
  const [cursorPos, setCursorPos] = useState<CursorPosition>({ line: 1, col: 1, selectedChars: 0 });
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [queryHistory, setQueryHistory] = useState<QueryHistoryEntry[]>([]);
  /** The engine whose connection form is open. */
  // Kept open once it was, for the requests under way.
  const [httpOpened, setHttpOpened] = useState(false);
  const [httpService, setHttpService] = useState<HostService | null>(null);
  /** The engines looked at so far: their screens stay as they are behind the one in view. */
  const seen = useRef(new Set<ScreenMode>());
  if (stage === 'ide') seen.current.add(activeEngine);
  /** Counts the connections made on the connect screen: each has a Redis screen of its own. */
  const [redisScreen, setRedisScreen] = useState(0);
  const [connectEngine, setConnectEngine] = useState<EngineMode | null>(null);

  // In-memory DataGrip Data Sources (multiple connections & Ctrl+C/Ctrl+V copies)
  const [dataSources, setDataSources] = useState<DataSourceConfig[]>([]);
  const [activeDataSourceId, setActiveDataSourceId] = useState<string>('');
  const [copiedDataSource, setCopiedDataSource] = useState<DataSourceConfig | null>(null);
  const [propertiesModal, setPropertiesModal] = useState<{
    open: boolean;
    initialSelectedId: string | null;
  }>({ open: false, initialSelectedId: null });
  const dataSourcesRef = useRef(dataSources);
  dataSourcesRef.current = dataSources;
  useKeepSources('postgres', dataSources);
  const kept = useKept();

  const [tabs, setTabs] = useState<ConsoleTab[]>(() => [createTab('console_1', '', '', null, 'console')]);
  const [activeTabId, setActiveTabId] = useState<string>(() => tabs[0].id);
  const sessionDbRef = useRef('');
  sessionDbRef.current = session?.database ?? '';
  const liveRef = useRef(false);
  liveRef.current = Boolean(session?.limits?.live);
  const confirmHeavyRef = useRef<(heavy: HeavyStatement[]) => Promise<boolean>>(async () => true);
  const primaryKeyOfRef = useRef<(database: string, schemaName: string, table: string) => string[]>(() => []);
  primaryKeyOfRef.current = (database, schemaName, table) => {
    const inDatabase = !database || database === session?.database ? schema : otherSchemas[database]?.schema;
    const info = inDatabase?.schemas.find((x) => x.name === schemaName)?.tables.find((x) => x.name === table);
    return info?.primaryKey ?? [];
  };
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;

  /** Set once the tabs of before the page load are back; until then nothing is saved over them. */
  const copySettings = useCopySettings();
  const workspaceReadRef = useRef(false);
  const savedJSONRef = useRef('');
  const flushWorkspaceRef = useRef(() => {});
  flushWorkspaceRef.current = () => {
    if (!workspaceReadRef.current) return;
    const workspace = saveWorkspace(tabs, activeTabId, copySettings);
    const json = JSON.stringify(workspace);
    if (json === savedJSONRef.current) return;
    savedJSONRef.current = json;
    putWorkspace(workspace);
  };
  useEffect(() => {
    const id = window.setTimeout(() => flushWorkspaceRef.current(), 600);
    return () => window.clearTimeout(id);
  }, [tabs, activeTabId, copySettings]);

  const applyDefaultTheme = useCallback((mode: ThemeMode) => {
    if (!hasURLThemeRef.current) {
      setTheme(mode);
    }
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    tellTheme(theme);
  }, [theme]);

  // The Kafka and NATS frames read the address as they are drawn: a palette alone draws them again too.
  const [, setLookCount] = useState(0);
  useEffect(
    () =>
      onLook((mode) => {
        setTheme(mode);
        setLookCount((n) => n + 1);
      }),
    [],
  );

  useEffect(() => {
    document.title = activeEngine === 'http' ? 'datacc — API Client' : `datacc — ${ENGINE_LABEL[activeEngine]} Explorer`;
    if (activeEngine === 'http') setHttpOpened(true);
    if (activeEngine === 'kafka') setKafkaScreen((n) => n || 1);
    if (activeEngine === 'nats') setNatsScreen((n) => n || 1);
  }, [activeEngine]);

  const loadSchema = useCallback(async (withSystem: boolean) => {
    setSchemaLoading(true);
    setSchemaError(null);
    try {
      const data = await fetchSchema(withSystem);
      setSchema(data);
      setSession((prev) =>
        prev
          ? { ...prev, connected: true, serverVersion: data.serverVersion, database: data.database }
          : prev,
      );
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setAuthError('Session token rejected. Please enter a valid token.');
        setStage('auth');
        return;
      }
      setSchemaError(err instanceof Error ? err.message : 'Failed to load schema.');
    } finally {
      setSchemaLoading(false);
    }
  }, []);

  const loadDatabase = useCallback(async (database: string, withSystem: boolean) => {
    const connection = connectionSeqRef.current;
    const update = (patch: Partial<DatabaseSchemaState>) => {
      if (connection !== connectionSeqRef.current) return;
      setOtherSchemas((prev) => ({
        ...prev,
        [database]: { ...(prev[database] ?? { schema: null, loading: false, error: null }), ...patch },
      }));
    };
    update({ loading: true, error: null });
    try {
      update({ schema: await fetchSchema(withSystem, database), loading: false });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setAuthError('Session token rejected. Please enter a valid token.');
        setStage('auth');
        return;
      }
      update({ loading: false, error: err instanceof Error ? err.message : 'Failed to load schema.' });
    }
  }, []);

  /** Reads again the connected database and the others that are open. */
  const reloadSchemas = useCallback(
    (withSystem: boolean) => {
      void loadSchema(withSystem);
      for (const name of Object.keys(otherSchemasRef.current)) void loadDatabase(name, withSystem);
    },
    [loadSchema, loadDatabase],
  );
  const reloadSchemasRef = useRef(() => {});
  reloadSchemasRef.current = () => reloadSchemas(includeSystem);

  /**
   * After a connect. A tab stays in its database on the same server (one with a table's rows is
   * pinned to it, so its edits cannot go to the new default); on another server it follows the
   * connection.
   */
  const enterConnection = useCallback((prev: SessionResponse | null, next: SessionResponse) => {
    connectionSeqRef.current += 1;
    setOtherSchemas({});
    // Closed tables of another connection cannot be opened from this one.
    recentRef.current = recentRef.current.filter((r) => tabsRef.current.some((t) => t.id === r.id));
    const sameServer = prev !== null && prev.host === next.host && prev.port === next.port;
    setTabs((tabsNow) =>
      // The server has closed the consoles of the connection before.
      tabsNow.map((tab) => {
        const t: ConsoleTab = tab.txStatus === 'idle' ? tab : { ...tab, txStatus: 'idle' };
        if (!sameServer) return t.database ? { ...t, database: '' } : t;
        return !t.database && (t.sourceTablePreview || t.result?.table)
          ? { ...t, database: prev.database }
          : t;
      }),
    );
    setSession(next);
  }, []);

  const seedInitialDataSource = useCallback((sess: SessionResponse) => {
    setDataSources((prev) => {
      const known = sourceOfSession(prev, sess);
      if (known) {
        setActiveDataSourceId(known.id);
        return prev.map((d) => (d.id === known.id ? { ...d, serverVersion: sess.serverVersion, limits: sess.limits } : d));
      }
      if (prev.length > 0 && !keptNow().on) return prev;
      const id = generateQueryId();
      const entry: DataSourceConfig = {
        id,
        name: `${sess.database || 'postgres'}@${sess.host || '127.0.0.1'}`,
        color: 'none',
        host: sess.host || '127.0.0.1',
        port: sess.port || 5432,
        user: sess.user || 'postgres',
        password: '',
        useCurrentPassword: true,
        database: sess.database || 'postgres',
        sslMode: sess.sslMode || 'prefer',
        connectionType: 'default',
        serverVersion: sess.serverVersion,
        limits: sess.limits,
        isAuto: sess.autoConnected,
        ...sshOf(sess),
        ...(keptNow().on ? { transient: true } : {}),
      };
      setActiveDataSourceId(id);
      return [...prev, entry];
    });
  }, []);

  const enterSessions = useCallback(
    async (pgSess: SessionResponse | null, rSess: RedisSessionResponse | null, kSess: KafkaSession | null, nSess: NatsSession | null) => {
      if (pgSess?.keeps) {
        await loadKept().catch(() => {});
        setDataSources((prev) => (prev.length ? prev : keptNow().list.filter((k) => k.engine === 'postgres').map(pgSource)));
      }
      if (pgSess) {
        setSession(pgSess);
        applyDefaultTheme(pgSess.defaultTheme);
        if (pgSess.autoConnected || pgSess.connected) {
          seedInitialDataSource(pgSess);
        }
      }
      if (rSess) {
        setRedisSession(rSess);
      }
      setKafkaSession(kSess);
      setNatsSession(nSess);
      const pgReady = Boolean(pgSess && (pgSess.autoConnected || pgSess.connected));
      if (!workspaceReadRef.current) {
        const saved = readWorkspace(await openWorkspace().catch(() => null));
        workspaceReadRef.current = true;
        if (saved) {
          setCopySettings(readCopySettings(saved.copy));
          const restored = saved.tabs.map(restoreTab);
          setTabs(restored);
          setActiveTabId(restored[saved.active].id);
        }
      }
      const redisReady = Boolean(rSess && (rSess.autoConnected || rSess.connected));
      const connected = { postgres: pgReady, redis: redisReady, kafka: Boolean(kSess?.connected), nats: Boolean(nSess?.connected) };
      const wanted = pgSess?.defaultEngine;
      if (wanted === 'http' && pgSess?.httpClient) {
        setActiveEngine('http');
        setStage('ide');
        return;
      }
      const engine = startEngine(ENGINES.filter((e) => connected[e]), wanted === 'http' ? undefined : wanted);
      if (!engine) {
        setStage('connect');
        return;
      }
      setActiveEngine(engine);
      setStage('ide');
      // Opened with Redis, the schema is read on the switch to PostgreSQL.
      if (engine === 'postgres') void loadSchema(false);
    },
    [applyDefaultTheme, loadSchema, seedInitialDataSource],
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const health = await fetchHealth();
        if (cancelled) return;
        applyDefaultTheme(health.defaultTheme);
      } catch {
        // Proceed to fetchSession even if health probe had a transient issue.
      }

      try {
        const [pgSess, rSess, kSess, nSess] = await Promise.all([
          fetchSession(),
          fetchRedisSession().catch(() => null),
          fetchKafkaSession().catch(() => null),
          fetchNatsSession().catch(() => null),
        ]);
        if (cancelled) return;
        await enterSessions(pgSess, rSess, kSess, nSess);
      } catch (err) {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) {
          setStage('auth');
          return;
        }
        setStage('connect');
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [applyDefaultTheme, enterSessions]);

  const anyRunning = tabs.some((t) => t.running);
  useEffect(() => {
    if (!anyRunning) return;
    const id = window.setInterval(() => {
      const now = Date.now();
      setTabs((prev) =>
        prev.map((tab) =>
          tab.running && tab.startedAt !== null
            ? { ...tab, elapsedMs: now - tab.startedAt }
            : tab,
        ),
      );
    }, 100);
    return () => window.clearInterval(id);
  }, [anyRunning]);

  useEffect(() => {
    if (!anyRunning) return;
    const id = window.setInterval(() => {
      for (const tab of tabsRef.current) {
        const queryId = tab.activeQueryId;
        if (!tab.running || !queryId || tab.elapsedMs < QUEUE_POLL_MS / 2) continue;
        void fetchQueryStatus(queryId)
          .then((status) => {
            const queuePosition = queuePositionOf(status);
            setTabs((prev) =>
              prev.map((t) =>
                t.activeQueryId === queryId && t.queuePosition !== queuePosition ? { ...t, queuePosition } : t,
              ),
            );
          })
          .catch(() => {}); // the query itself reports what is wrong
      }
    }, QUEUE_POLL_MS);
    return () => window.clearInterval(id);
  }, [anyRunning]);

  const handleTokenSubmit = async (token: string) => {
    setAuthToken(token);
    setAuthError('');
    try {
      const [pgSess, rSess, kSess, nSess] = await Promise.all([
        fetchSession(),
        fetchRedisSession().catch(() => null),
        fetchKafkaSession().catch(() => null),
        fetchNatsSession().catch(() => null),
      ]);
      await enterSessions(pgSess, rSess, kSess, nSess);
    } catch (err) {
      setAuthToken('');
      if (err instanceof ApiError && err.status === 401) {
        throw new Error('Invalid access token.');
      }
      throw err;
    }
  };

  /** Connects to a data source that is on the list. Throws what goes wrong. */
  const connectSource = async (ds: DataSourceConfig) => {
    const sess = await connectSession(pgConnectPayload(ds, keptNow().on));
    enterConnection(session, sess);
    applyDefaultTheme(sess.defaultTheme);
    setDataSources((prev) => {
      const now = { ...ds, serverVersion: sess.serverVersion, limits: sess.limits, usedAt: Date.now() };
      return prev.some((d) => d.id === ds.id) ? prev.map((d) => (d.id === ds.id ? now : d)) : [...prev, now];
    });
    setActiveDataSourceId(ds.id);
    setActiveEngine('postgres');
    setConnectEngine(null);
    setStage('ide');
    void loadSchema(includeSystem);
  };

  const handleOpenKept = async (k: KeptConnection) => {
    if (k.engine === 'postgres') {
      await connectSource(dataSourcesRef.current.find((d) => d.id === k.id) ?? pgSource(k));
    } else if (k.engine === 'redis') {
      await openRedis(redisConnectPayload(redisSource(k), true));
      touchKept(k);
    } else if (k.engine === 'kafka') {
      await openKafka(keptPayload(k) as KafkaConnectPayload);
      touchKept(k);
    } else {
      await openNats(keptPayload(k) as NatsConnectPayload);
      touchKept(k);
    }
  };

  const handleForgetKept = (id: string) => {
    forgetKept(id);
    setDataSources((prev) => prev.filter((d) => d.id !== id));
  };

  const handleConnect = async (payload: ConnectPayload, save = true) => {
    if (keptNow().on) {
      const known = sourceOfSession(dataSourcesRef.current, payload);
      const same = known?.database === payload.database ? known : undefined;
      const base = same ?? { id: generateQueryId(), name: `${payload.database}@${payload.host}`, color: 'none' as const, connectionType: 'default' as const };
      await connectSource({ ...base, ...noSsh(), ...payload, useCurrentPassword: false, transient: !save });
      return;
    }
    try {
      const sess = await connectSession(payload);
      enterConnection(session, sess);
      applyDefaultTheme(sess.defaultTheme);
      const id = generateQueryId();
      setDataSources([
        {
          id,
          name: `${sess.database || 'postgres'}@${sess.host || '127.0.0.1'}`,
          color: 'none',
          host: sess.host,
          port: sess.port,
          user: sess.user,
          password: payload.password,
          useCurrentPassword: !payload.password,
          database: sess.database,
          sslMode: sess.sslMode,
          connectionType: 'default',
          serverVersion: sess.serverVersion,
          limits: sess.limits,
          ...sshOf(sess),
        },
      ]);
      setActiveDataSourceId(id);
      setActiveEngine('postgres');
      setConnectEngine(null);
      setStage('ide');
      void loadSchema(includeSystem);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setAuthError('Authentication token required.');
        setStage('auth');
        return;
      }
      throw err;
    }
  };

  const openRedis = async (payload: RedisConnectPayload, save?: () => Promise<void>) => {
    const sess = await connectRedisSession(payload);
    await save?.();
    setRedisSession(sess);
    setRedisScreen((n) => n + 1);
    setActiveEngine('redis');
    setConnectEngine(null);
    setStage('ide');
  };

  const handleConnectRedis = async (payload: RedisConnectPayload, save = true) => {
    try {
      await openRedis(payload, () => (save ? keepConnected('redis', payload) : Promise.resolve()));
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setAuthError('Authentication token required.');
        setStage('auth');
        return;
      }
      throw err;
    }
  };

  const openKafka = async (payload: KafkaConnectPayload) => {
    setKafkaSession(await connectKafka(payload));
    setKafkaScreen((n) => n + 1);
    setActiveEngine('kafka');
    setConnectEngine(null);
    setStage('ide');
  };

  const handleConnectKafka = async (payload: KafkaConnectPayload, save = true) => {
    try {
      await openKafka(payload);
      if (save) void keepConnected('kafka', payload);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setAuthError('Authentication token required.');
        setStage('auth');
        return;
      }
      throw err;
    }
  };

  const openNats = async (payload: NatsConnectPayload) => {
    const sess = await connectNats(payload);
    setNatsSession(sess);
    if (!sess.sshHost) addEndpoint(sess); // the list has addresses that are reached without a tunnel
    setNatsScreen((n) => n + 1);
    setActiveEngine('nats');
    setConnectEngine(null);
    setStage('ide');
  };

  const handleConnectNats = async (payload: NatsConnectPayload, save = true) => {
    try {
      await openNats(payload);
      if (save) void keepConnected('nats', payload);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setAuthError('Authentication token required.');
        setStage('auth');
        return;
      }
      throw err;
    }
  };

  const handleNatsClosed = async () => {
    setNatsSession(await fetchNatsSession().catch(() => null));
    setNatsScreen(0);
  };

  const handleToggleSystem = (next: boolean) => {
    setIncludeSystem(next);
    reloadSchemas(next);
  };

  const handleToggleTheme = () => {
    hasURLThemeRef.current = true;
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    if (keptNow().on) void putTheme(next).catch(() => {});
  };

  const handleRunSQL = useCallback(
    async (
      tabId: string,
      sqlText: string,
      options?: {
        limitOverride?: number;
        pageOverride?: number;
        keepNotice?: string | null;
        sourcePreview?: { schema: string; table: string } | null;
        /** For a tab opened just now, which tabsRef does not hold yet. */
        database?: string;
        /** Likewise, its console. */
        consoleRef?: ConsoleRef;
        /** Where the SQL stands in the editor, if it came from there. */
        docFrom?: number;
        /** The one result this run reads again; the others stay. */
        replaceResult?: number;
        /** The page of that result to read. */
        resultPage?: number;
        /** For COMMIT and ROLLBACK: the results and staged edits stay. */
        keepResults?: boolean;
        /** What the tab takes over with the rows. A run that fails leaves it, and the rows, as they were. */
        applied?: Partial<Pick<ConsoleTab, 'whereClause' | 'orderByClause' | 'totalRowCount' | 'sql'>>;
      },
    ): Promise<boolean> => {
      const trimmed = sqlText.trim();
      if (!trimmed) return false;

      const queryId = generateQueryId();
      const startedAt = Date.now();
      const currentTab = tabsRef.current.find((t) => t.id === tabId);
      const database = options?.database ?? currentTab?.database ?? '';
      const effectiveLimit = options?.limitOverride ?? currentTab?.limit ?? 500;
      const effectivePage = options?.pageOverride ?? currentTab?.page ?? 0;
      const keepSourcePreview =
        options?.sourcePreview !== undefined
          ? options.sourcePreview
          : currentTab?.sourceTablePreview ?? null;

      setTabs((prev) =>
        prev.map((tab) => {
          if (tab.id !== tabId) return tab;
          return {
            ...tab,
            running: true,
            cancelling: false,
            activeQueryId: queryId,
            queuePosition: undefined,
            startedAt,
            elapsedMs: 0,
            page: effectivePage,
            error: null,
            mutateError: null,
            failedRun: null,
            applyNotice: options?.keepNotice ?? null,
            pendingChanges: options?.keepResults ? tab.pendingChanges : emptyPendingChanges(),
          };
        }),
      );

      try {
        const res = await executeQuery(
          trimmed,
          queryId,
          effectiveLimit,
          database,
          options?.consoleRef ?? consoleRefOf(currentTab),
          (options?.resultPage ?? 0) * effectiveLimit,
        );
        setTabs((prev) =>
          prev.map((tab) => {
            if (tab.id !== tabId || tab.activeQueryId !== queryId) return tab;
            const done = {
              ...tab,
              running: false,
              cancelling: false,
              activeQueryId: null,
              startedAt: null,
              elapsedMs: res.durationMs,
              txStatus: res.txStatus ?? ('idle' as const),
            };
            if (options?.keepResults) {
              return {
                ...done,
                applyNotice: res.commandTag === 'COMMIT' ? 'Transaction committed' : 'Transaction rolled back',
              };
            }
            const fresh = resultTabsOf(trimmed, res);
            let { results, activeResult } = afterRun(tab.results, fresh);
            const replaced = options?.replaceResult;
            if (replaced !== undefined && fresh.length === 1 && tab.results[replaced]) {
              results = tab.results.map((r, i) => (i === replaced ? { ...r, result: fresh[0].result, page: options?.resultPage } : r));
              activeResult = replaced;
            }
            return {
              ...done,
              results,
              activeResult,
              result: results[activeResult].result,
              executedSql: trimmed,
              sourceTablePreview: keepSourcePreview,
              error: null,
              ...options?.applied,
            };
          }),
        );
        setQueryHistory((prev) => [
          {
            id: queryId,
            sql: trimmed,
            executedAt: startedAt,
            durationMs: res.durationMs,
            rowCount: res.rowCount,
            status: 'ok',
          },
          ...prev.slice(0, 99),
        ]);
        setSession((prev) => (prev ? { ...prev, connected: true } : prev));
        // The tree follows what the SQL made, changed or dropped.
        const tags = [res, ...(res.moreResults ?? [])].map((r) => r.commandTag);
        if (tags.some((tag) => /^(CREATE|ALTER|DROP)\b/.test(tag))) reloadSchemasRef.current();
        return true;
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          setAuthError('Authentication token rejected.');
          setStage('auth');
          return false;
        }
        const info =
          err instanceof ApiError
            ? err.info
            : {
                code: 'INTERNAL_ERROR',
                message: err instanceof Error ? err.message : 'Query failed.',
              };
        const dur = Date.now() - startedAt;
        setTabs((prev) =>
          prev.map((tab) => {
            if (tab.id !== tabId || tab.activeQueryId !== queryId) return tab;
            return {
              ...tab,
              running: false,
              cancelling: false,
              activeQueryId: null,
              startedAt: null,
              elapsedMs: dur,
              // The rows of before are still shown, and so is their page.
              page: tab.result ? currentTab?.page : tab.page,
              error: info,
              txStatus: info.txStatus ?? tab.txStatus,
              failedRun: options?.docFrom === undefined ? null : { sql: trimmed, from: options.docFrom },
            };
          }),
        );
        setQueryHistory((prev) => [
          {
            id: queryId,
            sql: trimmed,
            executedAt: startedAt,
            durationMs: dur,
            rowCount: null,
            status: info.code === 'QUERY_CANCELLED' ? 'cancelled' : 'error',
            errorMessage: info.message,
          },
          ...prev.slice(0, 99),
        ]);
        return false;
      }
    },
    [],
  );

  const [paramPrompt, setParamPrompt] = useState<{
    params: QueryParam[];
    run: (values: Record<string, ParamValue>) => void;
  } | null>(null);
  const paramValuesRef = useRef<Record<string, ParamValue>>({});
  const closeParamPrompt = useCallback(() => setParamPrompt(null), []);

  /** Runs `proceed` with the SQL's parameters filled in, asking for their values if it has any. */
  const withParams = useCallback((sql: string, proceed: (filled: string) => void) => {
    const params = findParams(sql);
    if (params.length === 0) {
      proceed(sql);
      return;
    }
    setParamPrompt({
      params,
      run: (values) => {
        paramValuesRef.current = { ...paramValuesRef.current, ...values };
        setParamPrompt(null);
        proceed(fillParams(sql, values));
      },
    });
  }, []);

  const handleExplainSQL = useCallback(
    (tabId: string, sqlText: string) => {
      const cleaned = sqlText.trim().replace(/;+\s*$/, '');
      if (!cleaned) return;
      // ANALYZE runs the statement, so one that writes is only planned.
      void handleRunSQL(tabId, `EXPLAIN (${isReadOnlySql(cleaned) ? 'ANALYZE, BUFFERS, ' : ''}FORMAT JSON) ${cleaned}`, {
        limitOverride: 50,
        sourcePreview: null,
      });
    },
    [handleRunSQL],
  );

  /** Reads a page of the console result in view. */
  const readResultPage = useCallback(
    (tab: ConsoleTab, page: number, limit: number) => {
      if (!isPageable(tab.results[tab.activeResult])) return;
      void handleRunSQL(tab.id, shownSql(tab), {
        limitOverride: limit,
        replaceResult: tab.activeResult,
        resultPage: Math.max(0, page),
      });
    },
    [handleRunSQL],
  );

  const handleChangePage = useCallback(
    (tabId: string, nextPage: number) => {
      const tab = tabsRef.current.find((t) => t.id === tabId);
      if (tab?.kind === 'console') readResultPage(tab, nextPage, tab.result?.limit ?? tab.limit);
      if (!tab?.sourceTablePreview) return;
      const { schema: s, table: t } = tab.sourceTablePreview;
      const lim = tab.limit || 500;
      const safePage = Math.max(0, nextPage);
      const sql = buildTableSelectSQL(s, t, tab.whereClause ?? '', tab.orderByClause ?? '', lim, safePage, primaryKeyOfRef.current(tab.database, s, t));
      void handleRunSQL(tabId, sql, {
        applied: { sql },
        limitOverride: lim,
        pageOverride: safePage,
        sourcePreview: tab.sourceTablePreview,
      });
    },
    [handleRunSQL, readResultPage],
  );

  const handleChangePageSize = useCallback(
    (tabId: string, newLimit: number) => {
      const tab = tabsRef.current.find((t) => t.id === tabId);
      if (tab?.kind === 'console') {
        setTabs((prev) => prev.map((x) => (x.id === tabId ? { ...x, limit: newLimit } : x)));
        readResultPage(tab, 0, newLimit);
      }
      if (!tab?.sourceTablePreview) return;
      const { schema: s, table: t } = tab.sourceTablePreview;
      const sql = buildTableSelectSQL(s, t, tab.whereClause ?? '', tab.orderByClause ?? '', newLimit, 0, primaryKeyOfRef.current(tab.database, s, t));
      setTabs((prev) =>
        prev.map((x) => (x.id === tabId ? { ...x, limit: newLimit, page: 0, sql } : x)),
      );
      void handleRunSQL(tabId, sql, {
        limitOverride: newLimit,
        pageOverride: 0,
        sourcePreview: tab.sourceTablePreview,
      });
    },
    [handleRunSQL, readResultPage],
  );

  const handleApplyWhereOrder = useCallback(
    (tabId: string, whereClause: string, orderByClause: string) => {
      const tab = tabsRef.current.find((t) => t.id === tabId);
      if (!tab?.sourceTablePreview) return;
      const { schema: s, table: t } = tab.sourceTablePreview;
      const lim = tab.limit || 500;
      const sql = buildTableSelectSQL(s, t, whereClause, orderByClause, lim, 0, primaryKeyOfRef.current(tab.database, s, t));
      void handleRunSQL(tabId, sql, {
        applied: { whereClause, orderByClause, totalRowCount: null, sql },
        limitOverride: lim,
        pageOverride: 0,
        sourcePreview: tab.sourceTablePreview,
      });
    },
    [handleRunSQL],
  );

  const handleRefreshTable = useCallback(
    (tabId: string) => {
      const tab = tabsRef.current.find((t) => t.id === tabId);
      if (!tab?.sourceTablePreview) return;
      const { schema: s, table: t } = tab.sourceTablePreview;
      const lim = tab.limit || 500;
      const p = tab.page ?? 0;
      const sql = buildTableSelectSQL(s, t, tab.whereClause ?? '', tab.orderByClause ?? '', lim, p, primaryKeyOfRef.current(tab.database, s, t));
      void handleRunSQL(tabId, sql, {
        limitOverride: lim,
        pageOverride: p,
        sourcePreview: tab.sourceTablePreview,
      });
    },
    [handleRunSQL],
  );

  /** Counts the rows of the console result in view, in its console: it may read temporary tables. */
  const countResultRows = useCallback(async (tab: ConsoleTab): Promise<number | null> => {
    const at = tab.activeResult;
    const shown = tab.results[at];
    if (!isPageable(shown)) return null;
    const sql = countSql(shown.sql);
    if (liveRef.current && !(await confirmHeavyRef.current(heavyStatements(sql)))) return null;
    const note = (counted: Partial<ResultTab>, tx: Partial<ConsoleTab> = {}) =>
      setTabs((prev) =>
        prev.map((x) =>
          x.id === tab.id
            ? { ...x, ...tx, results: x.results.map((r, i) => (i === at && r.sql === shown.sql ? { ...r, ...counted } : r)) }
            : x,
        ),
      );
    note({ counting: true });
    try {
      const res = await executeQuery(sql, generateQueryId(), 1, tab.database, consoleRefOf(tab));
      const total = Number(res.rows[0]?.[0]);
      note({ counting: false, total }, { txStatus: res.txStatus ?? 'idle' });
      return total;
    } catch (err) {
      const info: ApiErrorInfo =
        err instanceof ApiError ? err.info : { code: 'INTERNAL_ERROR', message: 'Counting failed.' };
      note({ counting: false }, info.txStatus ? { txStatus: info.txStatus } : {});
      return null;
    }
  }, []);

  const handleCountRows = useCallback(async (tabId: string): Promise<number | null> => {
    const tab = tabsRef.current.find((t) => t.id === tabId);
    if (tab?.kind === 'console') return countResultRows(tab);
    if (!tab?.sourceTablePreview) return null;
    const { schema: s, table: t } = tab.sourceTablePreview;
    const w = (tab.whereClause ?? '').trim();
    const countSQL = `SELECT count(*) FROM ${ident(s)}.${ident(t)}${w ? ` WHERE ${w}` : ''};`;
    if (liveRef.current && !(await confirmHeavyRef.current(heavyStatements(countSQL)))) return null;
    setTabs((prev) => prev.map((x) => (x.id === tabId ? { ...x, countingRows: true } : x)));
    try {
      const res = await executeQuery(countSQL, generateQueryId(), 1, tab.database);
      const raw = res.rows[0]?.[0];
      const total = typeof raw === 'number' ? raw : Number(raw);
      const validTotal = Number.isFinite(total) ? total : null;
      setTabs((prev) =>
        prev.map((x) =>
          x.id === tabId ? { ...x, countingRows: false, totalRowCount: validTotal } : x,
        ),
      );
      return validTotal;
    } catch {
      setTabs((prev) => prev.map((x) => (x.id === tabId ? { ...x, countingRows: false } : x)));
      return null;
    }
  }, [countResultRows]);

  const handleGoLastPage = useCallback(
    async (tabId: string) => {
      const tab = tabsRef.current.find((t) => t.id === tabId);
      if (!tab) return;
      const inConsole = tab.kind === 'console';
      let total = (inConsole ? tab.results[tab.activeResult]?.total : tab.totalRowCount) ?? null;
      if (total === null) {
        total = await handleCountRows(tabId);
      }
      if (total === null) return;
      const lim = (inConsole && tab.result?.limit) || tab.limit || 500;
      const lastPage = Math.max(0, Math.ceil(total / lim) - 1);
      handleChangePage(tabId, lastPage);
    },
    [handleCountRows, handleChangePage],
  );

  const loadDDLIntoTab = useCallback(async (tabId: string, schemaName: string, tableName: string, database: string) => {
    setTabs((prev) =>
      prev.map((x) => (x.id === tabId ? { ...x, ddlLoading: true, ddlError: null } : x)),
    );
    try {
      const res = await fetchTableDDL(schemaName, tableName, database);
      setTabs((prev) =>
        prev.map((x) => (x.id === tabId ? { ...x, ddlLoading: false, ddlData: res, ddlError: null } : x)),
      );
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setAuthError('Authentication token rejected.');
        setStage('auth');
        return;
      }
      setTabs((prev) =>
        prev.map((x) =>
          x.id === tabId
            ? { ...x, ddlLoading: false, ddlError: err instanceof Error ? err.message : 'Failed to load DDL.' }
            : x,
        ),
      );
    }
  }, []);

  const handleRefreshDDL = useCallback(
    (tabId: string) => {
      const tab = tabsRef.current.find((t) => t.id === tabId);
      if (!tab?.sourceTablePreview) return;
      void loadDDLIntoTab(tabId, tab.sourceTablePreview.schema, tab.sourceTablePreview.table, tab.database);
    },
    [loadDDLIntoTab],
  );

  const handleToggleTabViewMode = useCallback(
    (tabId: string, mode: 'data' | 'ddl') => {
      const tab = tabsRef.current.find((t) => t.id === tabId);
      if (!tab?.sourceTablePreview) return;
      setTabs((prev) => prev.map((x) => (x.id === tabId ? { ...x, viewMode: mode } : x)));
      if (mode === 'ddl' && !tab.ddlData && !tab.ddlLoading) {
        void loadDDLIntoTab(tabId, tab.sourceTablePreview.schema, tab.sourceTablePreview.table, tab.database);
      } else if (mode === 'data' && !tab.result && !tab.running) {
        handleRefreshTable(tabId);
      }
    },
    [loadDDLIntoTab, handleRefreshTable],
  );

  const handleViewDDL = useCallback(
    (schemaName: string, tableName: string, database: string) => {
      const existing = tabsRef.current.find(
        (t) =>
          t.kind === 'table' &&
          (t.database || sessionDbRef.current) === database &&
          t.sourceTablePreview?.schema === schemaName &&
          t.sourceTablePreview?.table === tableName,
      );
      if (existing) {
        setActiveTabId(existing.id);
        setTabs((prev) => prev.map((x) => (x.id === existing.id ? { ...x, viewMode: 'ddl' } : x)));
        if (!existing.ddlData && !existing.ddlLoading) {
          void loadDDLIntoTab(existing.id, schemaName, tableName, database);
        }
        return;
      }
      const sql = buildTableSelectSQL(schemaName, tableName, '', '', 500, 0, primaryKeyOfRef.current(database, schemaName, tableName));
      const src = { schema: schemaName, table: tableName };
      const newTab = createTab(tableName, database, sql, src, 'table', 'ddl');
      setTabs((prev) => [...prev, newTab]);
      setActiveTabId(newTab.id);
      void loadDDLIntoTab(newTab.id, schemaName, tableName, database);
    },
    [loadDDLIntoTab],
  );

  const handleCancelTab = useCallback(async (tabId: string) => {
    const currentTab = tabsRef.current.find((t) => t.id === tabId);
    const queryId = currentTab?.running ? currentTab.activeQueryId : null;
    if (!queryId) return;
    setTabs((prev) =>
      prev.map((tab) =>
        tab.id === tabId && tab.activeQueryId === queryId ? { ...tab, cancelling: true } : tab,
      ),
    );
    try {
      await cancelQuery(queryId);
    } catch {
      // Query request itself settles with QUERY_CANCELLED or error.
    }
  }, []);

  // A new console runs in the database given, else in that of the tab in view.
  const handleAddTab = useCallback((database?: string) => {
    const inView = tabsRef.current.find((t) => t.id === activeTabId)?.database ?? '';
    const newTab = createTab('', database ?? inView, '', null, 'console');
    setTabs((prev) => [...prev, { ...newTab, title: nextConsoleTitle(prev) }]);
    setActiveTabId(newTab.id);
  }, [activeTabId]);

  // Its result is another database's: it goes, so nothing of it is applied to the new one.
  const handleUpdateDatabase = useCallback((tabId: string, database: string) => {
    closeConsole(tabId);
    setTabs((prev) =>
      prev.map((t) =>
        t.id === tabId
          ? {
              ...t,
              database,
              activeSchema: 'public',
              result: null,
              results: [],
              activeResult: 0,
              failedRun: null,
              executedSql: '',
              error: null,
              mutateError: null,
              applyNotice: null,
              pendingChanges: emptyPendingChanges(),
              txStatus: 'idle',
            }
          : t,
      ),
    );
  }, []);

  const handleOpenTable = useCallback(
    (schemaName: string, tableName: string, database: string, where = '', summary = '') => {
      const title = summary ? `${tableName}: ${summary}` : tableName;
      const existing = tabsRef.current.find(
        (t) =>
          t.kind === 'table' &&
          (t.database || sessionDbRef.current) === database &&
          t.sourceTablePreview?.schema === schemaName &&
          t.sourceTablePreview?.table === tableName &&
          t.title === title &&
          (!where || t.whereClause === where),
      );
      if (existing) {
        setActiveTabId(existing.id);
        setTabs((prev) => prev.map((x) => (x.id === existing.id ? { ...x, viewMode: 'data' } : x)));
        if (!existing.result && !existing.running) {
          handleRefreshTable(existing.id);
        }
        return;
      }
      const sql = buildTableSelectSQL(schemaName, tableName, where, '', 500, 0, primaryKeyOfRef.current(database, schemaName, tableName));
      const src = { schema: schemaName, table: tableName };
      const newTab = { ...createTab(title, database, sql, src, 'table', 'data'), whereClause: where };
      setTabs((prev) => [...prev, newTab]);
      setActiveTabId(newTab.id);
      void handleRunSQL(newTab.id, sql, { limitOverride: 500, sourcePreview: src, database });
    },
    [handleRunSQL, handleRefreshTable],
  );

  const handleOpenRelated = useCallback(
    (tabId: string, related: RelatedRows) => {
      const from = tabsRef.current.find((t) => t.id === tabId);
      const database = from?.database || sessionDbRef.current;
      handleOpenTable(related.schema, related.table, database, related.where, related.summary);
    },
    [handleOpenTable],
  );

  const handleOpenCustomSQL = useCallback(
    (title: string, sql: string, autoRun: boolean, database?: string) => {
      const target =
        database ?? tabsRef.current.find((t) => t.id === activeTabId)?.database ?? '';
      const newTab = createTab(title, target, sql, null, 'console');
      setTabs((prev) => [...prev, newTab]);
      setActiveTabId(newTab.id);
      if (autoRun) {
        void handleRunSQL(newTab.id, sql, {
          limitOverride: 500,
          sourcePreview: null,
          database: target,
          consoleRef: consoleRefOf(newTab),
        });
      }
    },
    [activeTabId, handleRunSQL],
  );

  const closeTabsNow = useCallback((ids: string[]) => {
    const gone = new Set(ids);
    const closing = tabsRef.current.filter((t) => gone.has(t.id));
    if (closing.length === 0) return;
    for (const t of closing) {
      if (t.running && t.activeQueryId) void cancelQuery(t.activeQueryId).catch(() => {});
      if (t.kind === 'console') closeConsole(t.id);
    }
    const fresh = createTab(nextConsoleTitle([]), closing[0].database, '', null, 'console');
    setTabs((prev) => {
      const remaining = prev.filter((t) => !gone.has(t.id));
      setActiveTabId((active) => tabAfterClosing(prev, active, gone) ?? fresh.id);
      if (remaining.length > 0) return remaining;
      return [fresh];
    });
  }, []);

  const handleUpdateSQL = useCallback((tabId: string, sql: string) => {
    setTabs((prev) =>
      prev.map((t) => (t.id === tabId ? { ...t, sql } : t)),
    );
  }, []);

  const handleUpdateActiveSchema = useCallback((tabId: string, schemaName: string) => {
    setTabs((prev) =>
      prev.map((t) => (t.id === tabId ? { ...t, activeSchema: schemaName } : t)),
    );
  }, []);

  const handleUpdateLimit = useCallback((tabId: string, limit: number) => {
    setTabs((prev) => prev.map((t) => (t.id === tabId ? { ...t, limit } : t)));
  }, []);

  const handleAddRow = useCallback((tabId: string) => {
    setTabs((prev) =>
      prev.map((t) => {
        if (t.id !== tabId) return t;
        return {
          ...t,
          mutateError: null,
          applyNotice: null,
          pendingChanges: {
            ...t.pendingChanges,
            inserts: [{ tempId: generateQueryId(), values: {} }, ...t.pendingChanges.inserts],
          },
        };
      }),
    );
  }, []);

  const handleDuplicateRows = useCallback((tabId: string, rows: Record<string, unknown>[]) => {
    setTabs((prev) =>
      prev.map((t) => {
        if (t.id !== tabId) return t;
        return {
          ...t,
          mutateError: null,
          applyNotice: null,
          pendingChanges: {
            ...t.pendingChanges,
            inserts: [
              ...rows.map((values) => ({ tempId: generateQueryId(), values })),
              ...t.pendingChanges.inserts,
            ],
          },
        };
      }),
    );
  }, []);

  const handleSetRowsDeleted = useCallback((tabId: string, rowIndexes: number[], deleted: boolean) => {
    setTabs((prev) =>
      prev.map((t) =>
        t.id === tabId
          ? {
              ...t,
              mutateError: null,
              applyNotice: null,
              pendingChanges: setRowsDeleted(t.pendingChanges, rowIndexes, deleted),
            }
          : t,
      ),
    );
  }, []);

  const handleSetCellsTo = useCallback((tabId: string, edits: CellEdits, value: null | undefined) => {
    setTabs((prev) =>
      prev.map((t) =>
        t.id === tabId && t.result
          ? {
              ...t,
              mutateError: null,
              applyNotice: null,
              pendingChanges: setCellsTo(t.pendingChanges, t.result, edits, value),
            }
          : t,
      ),
    );
  }, []);

  const handlePaste = useCallback((tabId: string, plan: PastePlan) => {
    const added = plan.added.map((values) => ({ tempId: generateQueryId(), values }));
    setTabs((prev) =>
      prev.map((t) =>
        t.id === tabId && t.result
          ? {
              ...t,
              mutateError: null,
              applyNotice: null,
              pendingChanges: setCellValues(t.pendingChanges, t.result, plan, added),
            }
          : t,
      ),
    );
  }, []);

  const handleRemoveInsertRows = useCallback((tabId: string, tempIds: string[]) => {
    setTabs((prev) =>
      prev.map((t) => {
        if (t.id !== tabId) return t;
        return {
          ...t,
          mutateError: null,
          pendingChanges: {
            ...t.pendingChanges,
            inserts: t.pendingChanges.inserts.filter((r) => !tempIds.includes(r.tempId)),
          },
        };
      }),
    );
  }, []);

  const handleUpdateCell = useCallback(
    (tabId: string, rowIndex: number, colName: string, colIndex: number, value: unknown) => {
      setTabs((prev) =>
        prev.map((t) => {
          if (t.id !== tabId || !t.result) return t;
          const orig = t.result.rows[rowIndex]?.[colIndex];
          const nextUpdates = { ...t.pendingChanges.updates };
          const rowPatch = { ...(nextUpdates[rowIndex] ?? {}) };
          if (valuesEqual(orig, value)) {
            delete rowPatch[colName];
            if (Object.keys(rowPatch).length === 0) {
              delete nextUpdates[rowIndex];
            } else {
              nextUpdates[rowIndex] = rowPatch;
            }
          } else {
            rowPatch[colName] = value;
            nextUpdates[rowIndex] = rowPatch;
          }
          return {
            ...t,
            mutateError: null,
            applyNotice: null,
            pendingChanges: { ...t.pendingChanges, updates: nextUpdates },
          };
        }),
      );
    },
    [],
  );

  const handleUpdateInsertCell = useCallback(
    (tabId: string, tempId: string, colName: string, value: unknown | undefined) => {
      setTabs((prev) =>
        prev.map((t) => {
          if (t.id !== tabId) return t;
          const nextInserts = t.pendingChanges.inserts.map((r) => {
            if (r.tempId !== tempId) return r;
            const nextValues = { ...r.values };
            if (value === undefined) {
              delete nextValues[colName];
            } else {
              nextValues[colName] = value;
            }
            return { ...r, values: nextValues };
          });
          return {
            ...t,
            mutateError: null,
            applyNotice: null,
            pendingChanges: { ...t.pendingChanges, inserts: nextInserts },
          };
        }),
      );
    },
    [],
  );

  const handleRevertChanges = useCallback((tabId: string) => {
    setTabs((prev) =>
      prev.map((t) =>
        t.id === tabId
          ? { ...t, pendingChanges: emptyPendingChanges(), mutateError: null }
          : t,
      ),
    );
  }, []);

  const handleApplyChanges = useCallback(
    async (tabId: string): Promise<boolean> => {
      const tab = tabsRef.current.find((t) => t.id === tabId);
      if (!tab || !tab.result || !sourceTables(tab.result).some((s) => s.editable) || tab.applying || tab.running) return false;
      const counts = countPendingChanges(tab.pendingChanges);
      if (counts.total === 0) return false;

      const [changes, ...also] = changesByTable(tab.result, tab.pendingChanges);
      if (!changes) return false;

      setTabs((prev) =>
        prev.map((t) =>
          t.id === tabId ? { ...t, applying: true, mutateError: null, applyNotice: null } : t,
        ),
      );

      try {
        const res = await mutateData({ ...changes, also, database: tab.database, ...consoleRefOf(tab) });
        const notice = `Applied: ${res.inserted} inserted, ${res.updated} updated, ${res.deleted} deleted (${res.durationMs} ms)`;
        setTabs((prev) =>
          prev.map((t) =>
            t.id === tabId
              ? {
                  ...t,
                  applying: false,
                  pendingChanges: emptyPendingChanges(),
                  mutateError: null,
                  applyNotice: notice,
                }
              : t,
          ),
        );
        const refreshSQL = shownSql(tab);
        if (isReadOnlySql(refreshSQL)) {
          void handleRunSQL(tabId, refreshSQL, {
            limitOverride: tab.kind === 'console' ? tab.result.limit : tab.limit,
            resultPage: tab.results[tab.activeResult]?.page,
            keepNotice: notice,
            sourcePreview: tab.sourceTablePreview,
            replaceResult: tab.activeResult,
          });
        } else {
          // Running an INSERT … RETURNING again would insert again.
          const result = withAppliedChanges(tab.result, tab.pendingChanges);
          setTabs((prev) =>
            prev.map((t) =>
              t.id === tabId
                ? {
                    ...t,
                    result,
                    results: t.results.map((r, i) => (i === t.activeResult ? { ...r, result } : r)),
                  }
                : t,
            ),
          );
        }
        return true;
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          setAuthError('Authentication token rejected.');
          setStage('auth');
          return false;
        }
        const info: ApiErrorInfo =
          err instanceof ApiError
            ? err.info
            : {
                code: 'INTERNAL_ERROR',
                message: err instanceof Error ? err.message : 'Mutation failed.',
              };
        setTabs((prev) =>
          prev.map((t) =>
            t.id === tabId
              ? { ...t, applying: false, mutateError: info, txStatus: info.txStatus ?? t.txStatus }
              : t,
          ),
        );
        return false;
      }
    },
    [handleRunSQL],
  );

  const [unsavedPrompt, setUnsavedPrompt] = useState<UnsavedChangesPrompt | null>(null);
  const disconnectAnswerRef = useRef<((ok: boolean) => void) | null>(null);
  const dismissUnsavedPrompt = useCallback(() => {
    setUnsavedPrompt(null);
    disconnectAnswerRef.current?.(false);
    disconnectAnswerRef.current = null;
  }, []);

  /** Runs `proceed`, after asking if it would throw away work of the tab. */
  const guardTab = useCallback(
    (tabId: string, action: 'reload' | 'close', proceed: () => void) => {
      const tab = tabsRef.current.find((t) => t.id === tabId);
      const loss = lossOf(tab, action);
      if (!tab || !loss) {
        proceed();
        return;
      }
      const save = async () => {
        setUnsavedPrompt(null);
        if (loss.pending > 0 && !(await handleApplyChanges(tabId))) return;
        if (loss.tx && !(await handleRunSQL(tabId, 'COMMIT', { keepResults: true }))) return;
        proceed();
      };
      setUnsavedPrompt({
        lines: describeLoss(loss, tab.title),
        // A failed transaction can only be rolled back.
        ...(loss.tx === 'failed'
          ? {}
          : { saveLabel: loss.tx ? 'Commit and continue' : 'Submit and continue', onSave: () => void save() }),
        discardLabel: loss.tx ? 'Roll back' : 'Discard changes',
        onDiscard: () => {
          setUnsavedPrompt(null);
          proceed();
        },
      });
    },
    [handleApplyChanges, handleRunSQL],
  );

  /** Closes tabs: those with nothing to lose at once, then the others one question at a time. */
  const handleCloseTabs = useCallback(
    (ids: string[]) => {
      const losing = ids.filter((id) => lossOf(tabsRef.current.find((t) => t.id === id), 'close'));
      closeTabsNow(ids.filter((id) => !losing.includes(id)));
      const askNext = () => {
        const id = losing.shift();
        if (!id) return;
        setActiveTabId(id);
        guardTab(id, 'close', () => {
          closeTabsNow([id]);
          askNext();
        });
      };
      askNext();
    },
    [closeTabsNow, guardTab],
  );

  const handlePinTab = useCallback((tabId: string, pinned: boolean) => {
    setTabs((prev) => pinTab(prev, tabId, pinned));
  }, []);

  const handlePinResult = useCallback((tabId: string, index: number, pinned: boolean) => {
    setTabs((prev) =>
      prev.map((t) =>
        t.id === tabId ? { ...t, results: t.results.map((r, i) => (i === index ? { ...r, pinned } : r)) } : t,
      ),
    );
  }, []);

  /** Asks before something that a live server can suffer from. */
  const confirmHeavy = useCallback(
    (heavy: HeavyStatement[]): Promise<boolean> =>
      new Promise((resolve) => {
        disconnectAnswerRef.current = resolve;
        setUnsavedPrompt({
          title: 'This is a live database',
          lines: [...new Set(heavy.map((h) => h.why))],
          sql: heavy.map((h) => h.sql).join(';\n'),
          discardLabel: 'Execute anyway',
          onDiscard: () => {
            disconnectAnswerRef.current = null;
            setUnsavedPrompt(null);
            resolve(true);
          },
        });
      }),
    [],
  );
  confirmHeavyRef.current = confirmHeavy;

  /** Runs the user's SQL, after asking about its parameters and what it would lose or change unasked. */
  const handleRunUserSQL = useCallback(
    (tabId: string, written: string, options: { docFrom?: number; replaceResult?: number; resultPage?: number; limitOverride?: number } = {}) => {
      guardTab(tabId, 'reload', () => withParams(written, (sql) => {
        const run = () => void handleRunSQL(tabId, sql, options);
        const unbounded = unboundedStatements(sql);
        const heavy = liveRef.current ? heavyStatements(sql) : [];
        if (unbounded.length === 0 && heavy.length > 0) {
          void confirmHeavy(heavy).then((yes) => yes && run());
          return;
        }
        if (unbounded.length === 0) {
          run();
          return;
        }
        const verbs = [...new Set(unbounded.map((s) => s.verb))].join(' and ');
        setUnsavedPrompt({
          title: `${verbs} without WHERE`,
          lines: ['This changes every row of the table:'],
          sql: unbounded.map((s) => s.sql).join(';\n'),
          discardLabel: 'Execute anyway',
          onDiscard: () => {
            setUnsavedPrompt(null);
            run();
          },
        });
      }));
    },
    [guardTab, handleRunSQL, withParams],
  );

  const handleReloadResult = useCallback(
    (tabId: string) => {
      const tab = tabsRef.current.find((t) => t.id === tabId);
      if (!tab || !shownSql(tab).trim()) return;
      handleRunUserSQL(tabId, shownSql(tab), {
        replaceResult: tab.activeResult,
        resultPage: tab.results[tab.activeResult]?.page,
        limitOverride: tab.result?.limit,
      });
    },
    [handleRunUserSQL],
  );

  const handleSelectResult = useCallback(
    (tabId: string, index: number) => {
      const tab = tabsRef.current.find((t) => t.id === tabId);
      if (!tab || (index === tab.activeResult && !tab.error)) return;
      guardTab(tabId, 'reload', () =>
        setTabs((prev) =>
          prev.map((t) =>
            t.id === tabId && t.results[index]
              ? {
                  ...t,
                  activeResult: index,
                  result: t.results[index].result,
                  error: null,
                  mutateError: null,
                  applyNotice: null,
                  pendingChanges: emptyPendingChanges(),
                }
              : t,
          ),
        ),
      );
    },
    [guardTab],
  );

  const handleSetManualTx = useCallback((tabId: string, manualTx: boolean) => {
    setTabs((prev) => prev.map((t) => (t.id === tabId ? { ...t, manualTx } : t)));
  }, []);

  /** Asks before the server connection, and with it every console's transaction, ends. */
  const confirmLoss = useCallback((action: 'disconnect' | 'close', discardLabel: string): Promise<boolean> => {
    disconnectAnswerRef.current?.(false); // a question before this one
    disconnectAnswerRef.current = null;
    const lines = tabsRef.current.flatMap((t) => {
      const loss = lossOf(t, action);
      return loss ? describeLoss(loss, t.title) : [];
    });
    if (lines.length === 0) return Promise.resolve(true);
    return new Promise((resolve) => {
      disconnectAnswerRef.current = resolve;
      setUnsavedPrompt({
        lines,
        discardLabel,
        onDiscard: () => {
          disconnectAnswerRef.current = null;
          setUnsavedPrompt(null);
          resolve(true);
        },
      });
    });
  }, []);
  const confirmDisconnect = useCallback(() => confirmLoss('disconnect', 'Roll back and disconnect'), [confirmLoss]);

  /** Before datacc ends: asks about what would be lost, and has the tabs and requests kept. */
  const leavingRef = useRef(false);
  const prepareToLeave = useCallback(async (): Promise<boolean> => {
    if (!(await confirmLoss('close', 'Close anyway'))) return false;
    leavingRef.current = true;
    window.dispatchEvent(new Event('datacc-leaving'));
    flushWorkspaceRef.current();
    await new Promise((resolve) => window.setTimeout(resolve, 250)); // for the requests to arrive
    return true;
  }, [confirmLoss]);
  useEffect(() => onWindowClosing(prepareToLeave), [prepareToLeave]);

  const handleQuit = async () => {
    if (!(await prepareToLeave())) return;
    try {
      await quitDatacc();
    } catch {
      // It may have ended before its answer was read.
    }
    setStage('ended');
  };

  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (leavingRef.current) return;
      if (tabsRef.current.some((t) => lossOf(t, 'close'))) e.preventDefault();
    };
    const onPageHide = () => {
      flushWorkspaceRef.current();
      closeWorkspace();
      savedJSONRef.current = ''; // saved again if the page comes back
      for (const t of tabsRef.current) if (t.kind === 'console' && t.executedSql) closeConsole(t.id);
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, []);

  useEffect(() => {
    // Changes in a table of PostgreSQL are not applied from another engine's screen.
    if (stage !== 'ide' || activeEngine !== 'postgres') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        const active = tabsRef.current.find((t) => t.id === activeTabId);
        if (
          active &&
          active.result &&
          sourceTables(active.result).some((s) => s.editable) &&
          countPendingChanges(active.pendingChanges).total > 0 &&
          !active.applying &&
          !active.running
        ) {
          e.preventDefault();
          void handleApplyChanges(activeTabId);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [stage, activeTabId, handleApplyChanges]);

  const handleFullExport = useCallback(async (tabId: string, format: ServerFormat) => {
    const tab = tabsRef.current.find((t) => t.id === tabId);
    if (!tab) return;
    const { schema: s = '', table: t = '' } = tab.sourceTablePreview ?? {};
    const exportSQL = tab.sourceTablePreview
      ? buildTableSelectSQL(s, t, tab.whereClause ?? '', tab.orderByClause ?? '', null, 0, primaryKeyOfRef.current(tab.database, s, t))
      : shownSql(tab);
    if (!exportSQL.trim()) return;

    const filename = tab.sourceTablePreview?.table || tab.result?.table?.name || 'query_export';

    setExporting(true);
    setExportError(null);
    try {
      const { blob, filename: serverFilename, outcome } = await exportQueryBlob({
        sql: exportSQL,
        format,
        limit: 100000,
        filename,
        database: tab.database,
        ...(tab.sourceTablePreview ? {} : consoleRefOf(tab)),
      });
      triggerBlobDownload(blob, serverFilename);
      const notice = truncatedExportNotice(outcome);
      if (notice) setTabs((prev) => prev.map((t) => (t.id === tabId ? { ...t, applyNotice: notice } : t)));
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setAuthError('Authentication token rejected.');
        setStage('auth');
        return;
      }
      setExportError(err instanceof Error ? err.message : 'Export failed.');
    } finally {
      setExporting(false);
    }
  }, []);

  const handleOpenProperties = useCallback((dsId?: string) => {
    setPropertiesModal({
      open: true,
      initialSelectedId: dsId || activeDataSourceId || dataSourcesRef.current[0]?.id || null,
    });
  }, [activeDataSourceId]);

  const handleAddDataSource = useCallback(() => {
    const base =
      dataSourcesRef.current.find((d) => d.id === activeDataSourceId) ?? dataSourcesRef.current[0];
    const id = generateQueryId();
    const fresh: DataSourceConfig = {
      id,
      name: `postgres@${base?.host || session?.host || '127.0.0.1'}`,
      color: 'none',
      host: base?.host || session?.host || '127.0.0.1',
      port: base?.port || session?.port || 5432,
      user: base?.user || session?.user || 'postgres',
      password: '',
      useCurrentPassword: false,
      database: 'postgres',
      sslMode: base?.sslMode || session?.sslMode || 'prefer',
      connectionType: 'default',
      ...sshCopy(base),
    };
    setDataSources((prev) => [...prev, fresh]);
    setPropertiesModal({ open: true, initialSelectedId: id });
  }, [activeDataSourceId, session]);

  const handleCopyDataSource = useCallback((dsId: string): string | null => {
    const src = dataSourcesRef.current.find((d) => d.id === dsId);
    if (!src) return null;
    setCopiedDataSource({ ...src });
    return src.name;
  }, []);

  const handlePasteDataSource = useCallback((): string | null => {
    if (!copiedDataSource) return null;
    const id = generateQueryId();
    const nextName = makeCopyName(copiedDataSource.name, dataSourcesRef.current);
    const clone: DataSourceConfig = {
      ...copiedDataSource,
      id,
      name: nextName,
      isAuto: false,
      secretsFrom: copiedDataSource.secretsFrom ?? copiedDataSource.id,
    };
    setDataSources((prev) => [...prev, clone]);
    return nextName;
  }, [copiedDataSource]);

  const handleDuplicateDataSource = useCallback((dsId: string): string | null => {
    const src = dataSourcesRef.current.find((d) => d.id === dsId);
    if (!src) return null;
    const id = generateQueryId();
    const nextName = makeCopyName(src.name, dataSourcesRef.current);
    const clone: DataSourceConfig = {
      ...src,
      id,
      name: nextName,
      isAuto: false,
      secretsFrom: src.secretsFrom ?? src.id,
    };
    setDataSources((prev) => [...prev, clone]);
    return nextName;
  }, []);

  const handleActivateDataSource = useCallback(
    /** False if the user chose to stay on the current connection. */
    async (ds: DataSourceConfig): Promise<boolean> => {
      if (!(await confirmDisconnect())) return false;
      try {
        const sess = await connectSession(pgConnectPayload(ds, keptNow().on));
        enterConnection(session, sess);
        setActiveDataSourceId(ds.id);
        setDataSources((prev) =>
          prev.map((x) => (x.id === ds.id ? { ...x, serverVersion: sess.serverVersion, limits: sess.limits, usedAt: Date.now() } : x)),
        );
        void loadSchema(includeSystem);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          setAuthError('Authentication token rejected.');
          setStage('auth');
          return true;
        }
        setSchemaError(err instanceof Error ? err.message : 'Failed to switch data source.');
      }
      return true;
    },
    [confirmDisconnect, enterConnection, includeSystem, loadSchema, session],
  );

  const handleRemoveDataSource = useCallback(
    (dsId: string) => {
      const prevList = dataSourcesRef.current;
      if (prevList.length <= 1) return;
      const remove = () => {
        forgetKept(dsId);
        setDataSources((prev) => prev.filter((d) => d.id !== dsId));
      };
      const next = prevList.find((d) => d.id !== dsId);
      if (dsId === activeDataSourceId && next) {
        void handleActivateDataSource(next).then((switched) => {
          if (switched) remove();
        });
      } else {
        remove();
      }
    },
    [activeDataSourceId, handleActivateDataSource],
  );

  const handleSaveDataSources = useCallback(
    async (nextList: DataSourceConfig[], selectedId: string, closeModal: boolean) => {
      const target = nextList.find((d) => d.id === selectedId);
      if (target) {
        if (!(await confirmDisconnect())) return;
        const sess = await connectSession(pgConnectPayload(target, keptNow().on));
        enterConnection(session, sess);
        setActiveDataSourceId(target.id);
        setDataSources(
          nextList.map((d) =>
            d.id === target.id ? { ...d, serverVersion: sess.serverVersion, limits: sess.limits, usedAt: Date.now() } : d,
          ),
        );
        forgetMissing(dataSourcesRef.current, nextList);
        void loadSchema(includeSystem);
      } else {
        setDataSources(nextList);
        forgetMissing(dataSourcesRef.current, nextList);
      }
      if (closeModal) {
        setPropertiesModal({ open: false, initialSelectedId: null });
      }
    },
    [confirmDisconnect, enterConnection, includeSystem, loadSchema, session],
  );

  const [structure, setStructure] = useState<{ change: StructureChange; database: string } | null>(null);
  const closeStructure = useCallback(() => setStructure(null), []);

  const handleRunStructure = async (sql: string, newName?: string) => {
    if (!structure) return;
    const { change, database } = structure;
    await executeQuery(sql, generateQueryId(), 1, database);
    reloadSchemas(includeSystem);

    const relation =
      change.kind === 'table'
        ? change.table && { schema: change.schema, name: change.table.name }
        : change.ref.table
          ? { schema: change.ref.schema, name: change.ref.table }
          : ['table', 'view', 'materialized view', 'foreign table'].includes(change.ref.kind)
            ? change.ref
            : null;
    if (!relation) {
      if (change.kind === 'table' && newName) handleOpenTable(change.schema, newName, database);
      return;
    }
    // The relation's open tabs follow: they close with it, or show it as it is now.
    const open = tabsRef.current.filter(
      (t) =>
        t.kind === 'table' &&
        (t.database || sessionDbRef.current) === database &&
        t.sourceTablePreview?.schema === relation.schema &&
        t.sourceTablePreview.table === relation.name,
    );
    if (change.kind === 'drop' && !change.ref.table) {
      closeTabsNow(open.map((t) => t.id));
      return;
    }
    const table = change.kind === 'rename' && change.ref.table ? relation.name : newName ?? relation.name;
    const ids = new Set(open.map((t) => t.id));
    setTabs((prev) =>
      prev.map((t) => {
        if (!ids.has(t.id)) return t;
        const moved = {
          ...t,
          title: t.title === relation.name ? table : t.title,
          sourceTablePreview: { schema: relation.schema, table },
          ddlData: null,
        };
        if (countPendingChanges(t.pendingChanges).total > 0) return moved;
        // Read again when the tab is looked at; its columns may be others now.
        return { ...moved, result: null, results: [], error: null };
      }),
    );
    for (const t of open) if (t.viewMode === 'ddl') void loadDDLIntoTab(t.id, relation.schema, table, database);
  };

  const [importTarget, setImportTarget] = useState<(ImportTarget & { database: string }) | null>(null);
  const closeImport = useCallback(() => setImportTarget(null), []);

  const [pgServer, setPgServer] = useState<PgServerView | null>(null);
  const closePgServer = useCallback(() => setPgServer(null), []);

  const [comparing, setComparing] = useState<CompareSide | null>(null);
  const closeCompare = useCallback(() => setComparing(null), []);
  const schemasOf = useCallback(
    (database: string) =>
      (database === schema?.database ? schema : otherSchemas[database]?.schema)?.schemas.filter((s) => !s.isSystem) ?? null,
    [schema, otherSchemas],
  );
  const schemaErrorOf = useCallback((database: string) => otherSchemas[database]?.error ?? null, [otherSchemas]);
  const needDatabase = useCallback(
    (database: string) => {
      if (!otherSchemasRef.current[database]?.loading) void loadDatabase(database, includeSystem);
    },
    [loadDatabase, includeSystem],
  );

  const [diagram, setDiagram] = useState<(DiagramTarget & { database: string }) | null>(null);
  const closeDiagram = useCallback(() => setDiagram(null), []);
  const handleShowDiagram = (schemaName: string, table: string | null, database: string) => {
    const from = database === '' || database === schema?.database ? schema : otherSchemas[database]?.schema;
    if (from) setDiagram({ schemas: from.schemas, schema: schemaName, table: table ?? undefined, database });
  };

  const handleImport = (schemaName: string, table: TableInfo | null, database: string) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.csv,.tsv,.txt,.xlsx,.xls,.json,.jsonl,.ndjson,.sql';
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) return;
      if (/\.sql$/i.test(file.name)) {
        void file.arrayBuffer().then((buffer) =>
          handleOpenCustomSQL(file.name, decodeText(new Uint8Array(buffer)).text, false, database),
        );
      } else {
        setImportTarget({ file, schema: schemaName, table, database });
      }
    };
    input.click();
  };

  const handleOpenRoutine = async (routine: RoutineInfo, database: string) => {
    try {
      const res = await executeQuery(`select pg_get_functiondef(${routine.oid})`, generateQueryId(), 1, database);
      handleOpenCustomSQL(routine.name, `${String(res.rows[0][0]).trimEnd()};`, false, database);
    } catch (err) {
      setSchemaError(err instanceof Error ? err.message : 'The source could not be read.');
    }
  };

  const [showHistory, setShowHistory] = useState(false);
  const [quickDoc, setQuickDoc] = useState<{ object: SqlObject; database: string } | null>(null);
  const closeQuickDoc = useCallback(() => setQuickDoc(null), []);
  const [palette, setPalette] = useState<{ recent: boolean; items: SearchItem[] } | null>(null);
  /** What was chosen in the search, until the screen of its engine has opened it. */
  const [found, setFound] = useState<{ engine: EngineMode; name: string } | null>(null);
  /** It was found on the server datacc itself is connected to, so it opens here, not in the page around datacc. */
  const openFound = useCallback((engine: 'redis' | 'kafka' | 'nats', name: string) => {
    setFound({ engine, name });
    setActiveEngine(engine);
  }, []);
  const foundIn = (engine: EngineMode) => ({ open: found?.engine === engine ? found.name : null, onOpened: () => setFound(null) });

  /** The tabs looked at, latest first; a table's can be opened again after it is closed. */
  const recentRef = useRef<{ id: string; title: string; database: string; source: ConsoleTab['sourceTablePreview'] }[]>([]);
  useEffect(() => {
    const tab = tabsRef.current.find((t) => t.id === activeTabId);
    if (!tab) return;
    const { id, title, database, sourceTablePreview: source } = tab;
    recentRef.current = [
      { id, title, database: database || sessionDbRef.current, source },
      ...recentRef.current.filter((r) => r.id !== id),
    ].slice(0, 50);
  }, [activeTabId]);

  const recentItems = (): SearchItem[] => {
    const seen = new Set<string>();
    const items: SearchItem[] = [];
    for (const { id, title, database, source } of recentRef.current) {
      const open = tabs.some((t) => t.id === id);
      const key = open ? id : source ? JSON.stringify([database, source.schema, source.table]) : '';
      if (id === activeTabId || !key || seen.has(key)) continue;
      seen.add(key);
      items.push({
        id: key,
        label: open || !source ? title : source.table,
        detail: `${source ? `${database}.${source.schema}` : database || 'console'}${open ? '' : ' (closed)'}`,
        icon: source ? <TableIcon size={13} /> : <ConsoleIcon size={13} />,
        run: () => {
          if (open) setActiveTabId(id);
          else if (source) handleOpenTable(source.schema, source.table, database);
        },
      });
    }
    return items;
  };

  const searchItems = (): SearchItem[] => {
    const items: SearchItem[] = tabs.map((t) => ({
      id: `tab:${t.id}`,
      label: t.title,
      detail: 'open tab',
      icon: t.kind === 'table' ? <TableIcon size={13} /> : <ConsoleIcon size={13} />,
      run: () => setActiveTabId(t.id),
    }));
    const columns: SearchItem[] = [];
    const loaded = [schema, ...Object.values(otherSchemas).map((o) => o.schema)];
    for (const meta of loaded) {
      for (const sc of meta?.schemas ?? []) {
        for (const r of sc.routines ?? []) {
          if (r.kind === 'aggregate') continue;
          items.push({
            id: `routine:${meta!.database}.${r.oid}`,
            label: r.name,
            detail: `${r.kind} in ${meta!.database}.${sc.name}`,
            icon: <FunctionIcon size={13} />,
            run: () => void handleOpenRoutine(r, meta!.database),
          });
        }
        for (const tbl of sc.tables) {
          const place = `${meta!.database}.${sc.name}`;
          const run = () => handleOpenTable(sc.name, tbl.name, meta!.database);
          const isView = tbl.kind === 'view' || tbl.kind === 'matview';
          items.push({
            id: `table:${place}.${tbl.name}`,
            label: tbl.name,
            detail: place,
            icon: isView ? <ViewIcon size={13} /> : <TableIcon size={13} />,
            run,
          });
          for (const c of tbl.columns) {
            columns.push({
              id: `column:${place}.${tbl.name}.${c.name}`,
              label: c.name,
              detail: `${c.type} in ${sc.name}.${tbl.name}`,
              icon: <TypeTextIcon size={13} />,
              minChars: 2,
              run,
            });
          }
        }
      }
    }
    const action = (label: string, detail: string, icon: JSX.Element, run: () => void): SearchItem => ({
      id: `action:${label}`,
      label,
      detail: `action${detail}`,
      icon,
      run,
      action: true,
    });
    return [
      ...items,
      ...ENGINES.map((eng) =>
        action(
          `Switch to ${ENGINE_LABEL[eng]}`,
          readyRef.current[eng] ? ' · connected' : ' · connect',
          <EngineIcon engine={eng} size={13} />,
          () => goToEngine(eng),
        ),
      ),
      ...(session?.httpClient
        ? [action('Open API Client', ' · HTTP', <HttpIcon size={13} />, () => setActiveEngine('http'))]
        : []),
      action('New Console', '', <PlusIcon size={13} />, () => handleAddTab()),
      action('Query History', keyHint(' · Ctrl+Alt+E'), <ClockIcon size={13} />, () => setShowHistory(true)),
      ...(readyRef.current.postgres && activeEngine === 'postgres'
        ? [
            action('Running Queries and Locks', ' · PostgreSQL server', <ActivityIcon size={13} />, () => setPgServer('activity')),
            action('Table Sizes', ' · PostgreSQL server', <TableIcon size={13} />, () => setPgServer('tables')),
            action('Unused Indexes', ' · PostgreSQL server', <IndexIcon size={13} />, () => setPgServer('indexes')),
          ]
        : []),
      action('Refresh Schema', '', <RefreshIcon size={13} />, () => reloadSchemas(includeSystem)),
      action('Toggle Theme', '', <SunIcon size={13} />, handleToggleTheme),
      action('Toggle Explorer', '', <DatabaseIcon size={13} />, () => setShowExplorer((v) => !v)),
      ...columns,
    ];
  };

  const handleShowObject = (object: SqlObject, how: 'data' | 'ddl' | 'doc', database: string) => {
    if (how === 'doc') setQuickDoc({ object, database });
    else (how === 'ddl' ? handleViewDDL : handleOpenTable)(object.schemaName, object.table.name, database);
  };

  const doubleShiftRef = useRef(new DoubleShift());
  const shortcutsRef = useRef<{ down: (e: KeyboardEvent) => void; search: () => void }>({ down: () => {}, search: () => {} });
  shortcutsRef.current = {
    search: () => setPalette({ recent: false, items: searchItems() }),
    down: (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey) return;
      if (e.altKey) {
        // With AltGr the same key types a character, such as € on a Turkish keyboard.
        if (e.code !== 'KeyE' || e.getModifierState('AltGraph')) return;
        e.preventDefault();
        setShowHistory(true);
      } else if (e.key.toLowerCase() === 'e') {
        e.preventDefault();
        setPalette({ recent: true, items: recentItems() });
      } else if (e.key.toLowerCase() === 'b' && !e.defaultPrevented) {
        const tab = tabs.find((t) => t.id === activeTabId);
        if (tab?.kind !== 'table') return;
        e.preventDefault();
        handleToggleTabViewMode(tab.id, tab.viewMode === 'ddl' ? 'data' : 'ddl');
      }
    },
  };
  const readyRef = useRef<Record<EngineMode, boolean>>({ postgres: false, redis: false, kafka: false, nats: false });
  readyRef.current = {
    postgres: Boolean(session && (session.autoConnected || session.connected)),
    redis: Boolean(redisSession && (redisSession.autoConnected || redisSession.connected)),
    kafka: Boolean(kafkaSession?.connected),
    nats: Boolean(natsSession?.connected),
  };

  /** Shows an engine here: its screen, or its connection form. */
  const showEngine = (engine: EngineMode) => {
    if (!readyRef.current[engine]) {
      setConnectEngine(engine);
      return;
    }
    setActiveEngine(engine);
    if (engine === 'postgres' && !schema) void loadSchema(includeSystem);
  };
  /** Goes to an engine: where the program around datacc has a page for that service, there. */
  const goToEngine = (engine: EngineMode) => {
    const servers: Record<EngineMode, string | undefined> = {
      postgres: session?.host,
      redis: redisSession?.host,
      kafka: kafkaSession?.brokers,
      nats: natsSession?.host,
    };
    const server = readyRef.current[engine] ? serverName(servers[engine]) : '';
    if (engine !== activeEngine && askHost(engine, server)) return;
    showEngine(engine);
  };
  const showEngineRef = useRef(showEngine);
  showEngineRef.current = showEngine;
  useEffect(() => onStay((engine) => showEngineRef.current(engine)), []);

  const openHostSqlRef = useRef<(asked: HostSql) => boolean>(() => false);
  openHostSqlRef.current = ({ sql, database, run }) => {
    if (stage !== 'ide' || !readyRef.current.postgres) return false;
    if (activeEngine !== 'postgres') showEngine('postgres');
    handleOpenCustomSQL(nextConsoleTitle(tabsRef.current), sql, run, database);
    return true;
  };
  useEffect(() => onHostSql((asked) => openHostSqlRef.current(asked)), []);

  // A service whose requests Rıhtım wants shown. It asks again until it is answered: not before the start is over.
  const openHostServiceRef = useRef<(asked: HostService) => boolean>(() => false);
  openHostServiceRef.current = (asked) => {
    if (!session || (stage !== 'ide' && stage !== 'connect')) return false;
    if (!session.httpClient) {
      tellHost({ type: 'http-opened', id: asked.id, error: 'off' });
      return true;
    }
    setHttpService(asked);
    setActiveEngine('http');
    setStage('ide');
    return true;
  };
  useEffect(() => onHostService((asked) => openHostServiceRef.current(asked)), []);

  useEffect(() => {
    if (stage !== 'ide') return;
    const inDialog = () => document.querySelector('.modal-backdrop') !== null;
    const taps = doubleShiftRef.current;
    const onDown = (e: KeyboardEvent) => {
      const second = taps.down(e.key, e.repeat, e.timeStamp);
      if (inDialog()) return;
      // Marked as used: Rıhtım, around datacc, has a search on the same keys, and would open it too.
      if (second) e.preventDefault();
      if (activeEngine === 'postgres') shortcutsRef.current.down(e);
    };
    const onUp = (e: KeyboardEvent) => {
      if (taps.up(e.key, e.timeStamp) && !inDialog()) shortcutsRef.current.search();
    };
    const onMouse = () => taps.interrupt();
    window.addEventListener('keydown', onDown);
    window.addEventListener('keyup', onUp);
    window.addEventListener('mousedown', onMouse, true);
    window.addEventListener('blur', onMouse);
    return () => {
      window.removeEventListener('keydown', onDown);
      window.removeEventListener('keyup', onUp);
      window.removeEventListener('mousedown', onMouse, true);
      window.removeEventListener('blur', onMouse);
    };
  }, [stage, activeEngine]);

  // A table tab brought back by a page reload reads its rows when it is first looked at.
  const tabToLoad = tabs.find(
    (t) =>
      t.id === activeTabId && t.kind === 'table' && t.viewMode !== 'ddl' && !t.result && !t.running && !t.error,
  )?.id;
  const canLoadTab = stage === 'ide' && Boolean(session?.connected);
  useEffect(() => {
    if (tabToLoad && canLoadTab) handleRefreshTable(tabToLoad);
  }, [tabToLoad, canLoadTab, handleRefreshTable]);

  // The tab in view decides the database shown in the bars, the console and its completion.
  const tabInView = tabs.find((t) => t.id === activeTabId) ?? tabs[0];
  const connectedDb = session?.database || schema?.database || '';
  const dbPart = tabInView?.database || connectedDb;
  const dbInViewIsOther = dbPart !== connectedDb;
  const schemaInView = dbInViewIsOther ? otherSchemas[dbPart]?.schema ?? null : schema;
  const needsDatabase = stage === 'ide' && Boolean(connectedDb) && dbInViewIsOther && !otherSchemas[dbPart];
  useEffect(() => {
    if (needsDatabase) void loadDatabase(dbPart, includeSystem);
  }, [needsDatabase, dbPart, includeSystem, loadDatabase]);

  const renderExplorer = () => (
    <SchemaExplorer
      schema={schema}
      otherSchemas={otherSchemas}
      currentDatabase={dbPart}
      onLoadDatabase={(name) => void loadDatabase(name, includeSystem)}
      dataSources={dataSources}
      activeDataSourceId={activeDataSourceId}
      hasCopiedDataSource={Boolean(copiedDataSource)}
      hostLabel={session?.host || '127.0.0.1'}
      loading={schemaLoading}
      error={schemaError}
      includeSystem={includeSystem}
      dockSide={explorerSide}
      onToggleDockSide={() => setExplorerSide((s) => (s === 'right' ? 'left' : 'right'))}
      onToggleSystem={handleToggleSystem}
      onRefresh={() => reloadSchemas(includeSystem)}
      onOpenTable={handleOpenTable}
      onOpenCustomSQL={handleOpenCustomSQL}
      onViewDDL={handleViewDDL}
      onQuickDoc={(object, database) => setQuickDoc({ object, database })}
      onChangeStructure={(change, database) => setStructure({ change, database })}
      onOpenRoutine={(routine, database) => void handleOpenRoutine(routine, database)}
      onImport={handleImport}
      onShowDiagram={handleShowDiagram}
      onServer={setPgServer}
      onCompare={(schemaName, table, database) =>
        setComparing({ database: database || (schema?.database ?? ''), schema: schemaName, table: table ?? '' })
      }
      onNewConsole={handleAddTab}
      onOpenProperties={handleOpenProperties}
      onAddDataSource={handleAddDataSource}
      onActivateDataSource={(ds) => void handleActivateDataSource(ds)}
      onCopyDataSource={handleCopyDataSource}
      onPasteDataSource={handlePasteDataSource}
      onDuplicateDataSource={handleDuplicateDataSource}
      onRemoveDataSource={handleRemoveDataSource}
    />
  );

  if (stage === 'loading') {
    return (
      <div className="gate-screen">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, color: 'var(--text-secondary)' }}>
          <span className="spinner" style={{ width: 16, height: 16 }} />
          <span>Starting datacc…</span>
        </div>
      </div>
    );
  }

  if (stage === 'auth') {
    return (
      <TokenScreen
        initialError={authError}
        theme={theme}
        onToggleTheme={handleToggleTheme}
        onSubmit={handleTokenSubmit}
      />
    );
  }

  if (stage === 'ended') {
    return (
      <div className="gate-screen">
        <div className="gate-card">
          <h1 className="gate-title">datacc is closed</h1>
          <p className="gate-subtitle ended-text">You can close this page. Start datacc again to go on where you left off.</p>
        </div>
      </div>
    );
  }

  const onQuit = session?.canQuit && !inOwnWindow() ? () => void handleQuit() : undefined;

  if (stage === 'connect') {
    return (
      <ConnectScreen
        initialEngine={session?.defaultEngine === 'http' ? undefined : (session?.defaultEngine ?? lastUsedFirst(kept.list)[0]?.engine)}
        onOpenKept={handleOpenKept}
        onForgetKept={handleForgetKept}
        onQuit={onQuit}
        theme={theme}
        onToggleTheme={handleToggleTheme}
        onConnect={handleConnect}
        onConnectRedis={handleConnectRedis}
        onConnectKafka={handleConnectKafka}
        kafkaSession={kafkaSession}
        onConnectNats={handleConnectNats}
        natsSession={natsSession}
        onHttp={
          session?.httpClient
            ? () => {
                setActiveEngine('http');
                setStage('ide');
              }
            : undefined
        }
      />
    );
  }

  const ready: Record<EngineMode, boolean> = {
    postgres: Boolean(session && (session.autoConnected || session.connected)),
    redis: Boolean(redisSession && (redisSession.autoConnected || redisSession.connected)),
    kafka: Boolean(kafkaSession?.connected),
    nats: Boolean(natsSession?.connected),
  };
  const searchServers: SearchServers = {
    current: activeEngine === 'http' ? 'postgres' : activeEngine,
    postgres: ready.postgres,
    redis: ready.redis ? { db: redisSession?.db ?? 0 } : undefined,
    kafka: ready.kafka ? kafkaSession : undefined,
    nats: ready.nats ? natsSession : undefined,
    open: openFound,
  };
  // Its screen is a page of its own, without the explorer.
  const panelEngine = activeEngine === 'kafka' || activeEngine === 'nats';
  const natsHostPart = natsSession?.connected ? `${natsSession.host}:${natsSession.port}` : 'Not connected';

  const hostPart = session?.host ? `${session.user}@${session.host}:${session.port}` : 'PostgreSQL';
  const connectionLabel = session?.host ? `${dbPart || session.user}@${session.host}` : dbPart;
  const redisHostPart = redisSession?.host ? `${redisSession.host}:${redisSession.port}` : 'Redis';
  const activeTab = tabInView;
  const connectionColor = dataSources.find((d) => d.id === activeDataSourceId)?.color ?? 'none';
  const activeSchema =
    activeTab?.sourceTablePreview?.schema ||
    activeTab?.result?.table?.schema ||
    schemaInView?.schemas.find((s) => !s.isSystem)?.name ||
    '';

  return (
    <div className={`ide-shell${activeEngine === 'postgres' ? ` conn-c-${connectionColor}` : ''}`}>
      {/* Top IDE Bar (36px) */}
      <header className="ide-toolbar">
        <div className="toolbar-left">
          <div className="brand">
            <DataccLogoIcon size={20} />
            <span>datacc</span>
          </div>
          {activeEngine === 'postgres' ? (
            <button
              type="button"
              className="conn-breadcrumb conn-breadcrumb-btn"
              onClick={() => handleOpenProperties()}
              title={`${hostPart}/${dbPart} — Click to open Data Sources & Connection Settings`}
            >
              <span className={`status-dot ${session?.connected ? 'ok' : 'err'}`} />
              {connectionColor !== 'none' && <span className={`ds-color-dot c-${connectionColor}`} />}
              <span className="conn-breadcrumb-host">{hostPart}</span>
              {dbPart && (
                <>
                  <span className="conn-breadcrumb-sep">▸</span>
                  <span className="conn-breadcrumb-db">{dbPart}</span>
                </>
              )}
              {session?.limits?.live ? (
                <span className="live-tag" title="Live database: read-only unless allowed in Options, with tight limits">
                  LIVE
                </span>
              ) : (
                session?.limits?.readOnly && <span className="version-tag">Read-only</span>
              )}
              {session?.serverVersion && (
                <span className="version-tag">PG {session.serverVersion}</span>
              )}
            </button>
          ) : activeEngine === 'http' ? (
            <div className="conn-breadcrumb">
              <span className="conn-breadcrumb-host">API client</span>
            </div>
          ) : activeEngine === 'kafka' ? (
            <button
              type="button"
              className="conn-breadcrumb conn-breadcrumb-btn"
              onClick={() => setConnectEngine('kafka')}
              title={`${kafkaSession?.brokers} — Click to change connection`}
            >
              <span className={`status-dot ${kafkaSession?.connected ? 'ok' : 'err'}`} />
              <span className="conn-breadcrumb-host">{kafkaSession?.brokers}</span>
              {kafkaSession?.tls && <span className="version-tag">{kafkaSession.clientCert ? 'mTLS' : 'TLS'}</span>}
              {kafkaSession?.username && <span className="version-tag">{kafkaSession.username}</span>}
            </button>
          ) : activeEngine === 'nats' ? (
            <button
              type="button"
              className="conn-breadcrumb conn-breadcrumb-btn"
              onClick={() => setConnectEngine('nats')}
              title={`${natsHostPart} — Click to change connection`}
            >
              <span className={`status-dot ${natsSession?.connected ? 'ok' : 'err'}`} />
              <span className="conn-breadcrumb-host">{natsHostPart}</span>
              {natsSession?.connected && natsSession.tls && <span className="version-tag">{natsSession.clientCert ? 'mTLS' : 'TLS'}</span>}
              {natsSession?.connected && natsSession.user && <span className="version-tag">{natsSession.user}</span>}
            </button>
          ) : (
            <div className="conn-breadcrumb" title={`${redisHostPart}/db${redisSession?.db ?? 0}`}>
              <span className={`status-dot ${redisSession?.connected ? 'ok' : 'err'}`} />
              <span className="conn-breadcrumb-host">{redisHostPart}</span>
              <span className="conn-breadcrumb-sep">▸</span>
              <span className="conn-breadcrumb-db">db{redisSession?.db ?? 0}</span>
              {redisSession?.serverVersion && (
                <span className="version-tag">Redis {redisSession.serverVersion}</span>
              )}
            </div>
          )}
        </div>

        <button
          type="button"
          className="cmd-search-pill"
          onClick={() => shortcutsRef.current.search()}
          title="Search Everywhere (Shift twice)"
          aria-label="Search Everywhere"
        >
          <SearchIcon size={14} />
          <span className="cmd-search-text">Search {searchable(ready)}</span>
          <kbd>Shift Shift</kbd>
        </button>

        <div className="toolbar-right">
          {panelEngine && (
            <button
              type="button"
              className="btn btn-ghost dg-quiet-btn"
              onClick={() => setConnectEngine(activeEngine)}
              title={`Change the ${ENGINE_LABEL[activeEngine]} connection`}
            >
              Connection settings
            </button>
          )}
          {activeEngine === 'postgres' && ready.postgres && (
            <button
              type="button"
              className="btn btn-ghost dg-text-btn"
              onClick={() => setPgServer('activity')}
              title="Running queries and locks, table sizes, unused indexes"
            >
              <ActivityIcon size={14} strokeWidth={1.25} />
              <span>Server</span>
            </button>
          )}
          {activeEngine === 'postgres' && (
            <button
              type="button"
              className="btn btn-icon btn-ghost dg-tb-btn"
              onClick={() => reloadSchemas(includeSystem)}
              title="Refresh database schema"
              aria-label="Refresh database schema"
              disabled={schemaLoading}
            >
              <RefreshIcon size={15} strokeWidth={1.25} />
            </button>
          )}
          <button
            type="button"
            className="btn btn-icon btn-ghost dg-tb-btn"
            onClick={handleToggleTheme}
            title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
            aria-label="Toggle theme"
          >
            {theme === 'dark' ? <SunIcon size={15} strokeWidth={1.25} /> : <MoonIcon size={15} strokeWidth={1.25} />}
          </button>
          {onQuit && (
            <button type="button" className="btn btn-icon btn-ghost dg-tb-btn" onClick={onQuit} title="Quit datacc" aria-label="Quit datacc">
              <PowerIcon size={15} strokeWidth={1.25} />
            </button>
          )}
        </div>
      </header>

      {/* Workspace: Left Tool Window Rail + Islands Panels */}
      <div className="ide-workspace">
        <nav className="tool-rail" aria-label="Tool Windows">
          {ENGINES.map((engine) => (
            <button
              key={engine}
              type="button"
              className={`rail-btn${activeEngine === engine ? ' active' : ''}`}
              onClick={() => goToEngine(engine)}
              title={ready[engine] ? ENGINE_LABEL[engine] : `Connect ${ENGINE_LABEL[engine]}`}
              aria-label={`Switch to ${ENGINE_LABEL[engine]}`}
              aria-pressed={activeEngine === engine}
            >
              <span className="rail-icon">
                <EngineIcon engine={engine} size={20} />
                {ready[engine] && <span className="rail-live-dot" aria-hidden="true" />}
              </span>
              <span className="rail-name">{RAIL_NAME[engine]}</span>
            </button>
          ))}
          {session?.httpClient && (
            <button
              type="button"
              className={`rail-btn${activeEngine === 'http' ? ' active' : ''}`}
              onClick={() => setActiveEngine('http')}
              title="API client"
              aria-label="Switch to the API client"
              aria-pressed={activeEngine === 'http'}
            >
              <span className="rail-icon">
                <HttpIcon size={20} />
              </span>
              <span className="rail-name">API</span>
            </button>
          )}
          {!panelEngine && (
            <button
              type="button"
              className="rail-btn rail-toggle"
              onClick={() => setShowExplorer((v) => !v)}
              title={showExplorer ? 'Hide Explorer' : 'Show Explorer'}
              aria-label="Toggle Explorer"
              aria-pressed={showExplorer}
            >
              <SidebarToggleIcon size={16} />
              <span className="rail-name">{showExplorer ? 'Hide' : 'Show'}</span>
            </button>
          )}
        </nav>

        <main className="ide-body">
          {kafkaScreen > 0 && (
            <div className="island-panel panel-island" hidden={activeEngine !== 'kafka'}>
              <KafkaWorkspace
                key={`kafka-${kafkaScreen}`}
                theme={theme}
                hidden={false}
                onEditConnection={() => setConnectEngine('kafka')}
                {...foundIn('kafka')}
                onSearch={() => shortcutsRef.current.search()}
              />
            </div>
          )}
          {natsScreen > 0 && natsSession?.connected && (
            <div className="island-panel panel-island" hidden={activeEngine !== 'nats'}>
              <NatsWorkspace
                key={`nats-${natsScreen}`}
                theme={theme}
                hidden={false}
                onEditConnection={() => setConnectEngine('nats')}
                onDisconnected={() => void handleNatsClosed()}
                {...foundIn('nats')}
                onSearch={() => shortcutsRef.current.search()}
              />
            </div>
          )}
          {httpOpened && <HttpWorkspace hidden={activeEngine !== 'http'} showExplorer={showExplorer} service={httpService} />}
          {activeEngine === 'nats' && !natsSession?.connected && (
            <div className="panel-closed">
              <p>Not connected to NATS.</p>
              <button type="button" className="btn btn-primary" onClick={() => setConnectEngine('nats')}>
                Connect
              </button>
            </div>
          )}
          {seen.current.has('redis') && (
            <div className="engine-pane" hidden={activeEngine !== 'redis'}>
            <RedisWorkspace
              key={`redis-${redisScreen}`}
              hidden={activeEngine !== 'redis'}
              session={redisSession}
              showExplorer={showExplorer}
              dockSide={explorerSide}
              onToggleDockSide={() => setExplorerSide((s) => (s === 'right' ? 'left' : 'right'))}
              onSessionChange={setRedisSession}
              onAuthError={() => {
                setAuthError('Authentication token rejected.');
                setStage('auth');
              }}
              {...foundIn('redis')}
            />
            </div>
          )}
          {seen.current.has('postgres') && (
            <div className="engine-pane" hidden={activeEngine !== 'postgres'}>
            <PanelGroup
              key={`pg-${explorerSide}`}
              direction="horizontal"
              style={{ height: '100%', width: '100%' }}
            >
              {showExplorer && explorerSide === 'left' && (
                <>
                  <Panel {...treeSize} order={1}>
                    <div className="island-panel">{renderExplorer()}</div>
                  </Panel>

                  <PanelResizeHandle className="resize-handle-h" />
                </>
              )}

              <Panel defaultSize={showExplorer ? 100 - treeSize.defaultSize : 100} minSize={40} order={2}>
                <ConsolePane
                  tabs={tabs}
                  activeTabId={activeTabId}
                  theme={theme}
                  schema={schemaInView}
                  databases={schema?.databases ?? []}
                  dbName={dbPart}
                  connectionLabel={connectionLabel}
                  exporting={exporting}
                  exportError={exportError}
                  onSelectTab={setActiveTabId}
                  onAddTab={() => handleAddTab()}
                  onCloseTabs={handleCloseTabs}
                  onPinTab={handlePinTab}
                  onPinResult={handlePinResult}
                  onShowObject={(object, how) => handleShowObject(object, how, dbPart)}
                  showHistory={showHistory}
                  onShowHistory={setShowHistory}
                  onUpdateSQL={handleUpdateSQL}
                  onUpdateLimit={handleUpdateLimit}
                  onUpdateDatabase={(tabId, database) =>
                    guardTab(tabId, 'close', () => handleUpdateDatabase(tabId, database))
                  }
                  onUpdateActiveSchema={handleUpdateActiveSchema}
                  onRunSQL={(tabId, sql, docFrom) => handleRunUserSQL(tabId, sql, { docFrom })}
                  onReloadResult={handleReloadResult}
                  onSelectResult={handleSelectResult}
                  onSetManualTx={handleSetManualTx}
                  onEndTransaction={(tabId, how) =>
                    void handleRunSQL(tabId, how, { keepResults: true })
                  }
                  onCancelTab={(tabId) => void handleCancelTab(tabId)}
                  onCursorChange={setCursorPos}
                  onAddRow={handleAddRow}
                  onDuplicateRows={handleDuplicateRows}
                  onSetRowsDeleted={handleSetRowsDeleted}
                  onSetCellsTo={handleSetCellsTo}
                  onPaste={handlePaste}
                  onRemoveInsertRows={handleRemoveInsertRows}
                  onUpdateCell={handleUpdateCell}
                  onUpdateInsertCell={handleUpdateInsertCell}
                  onRevertChanges={handleRevertChanges}
                  onApplyChanges={(tabId) => void handleApplyChanges(tabId)}
                  onDismissError={(tabId) =>
                    setTabs((prev) => prev.map((t) => (t.id === tabId ? { ...t, error: null } : t)))
                  }
                  onDismissMutateError={(tabId) =>
                    setTabs((prev) =>
                      prev.map((t) => (t.id === tabId ? { ...t, mutateError: null } : t)),
                    )
                  }
                  onDismissApplyNotice={(tabId) =>
                    setTabs((prev) =>
                      prev.map((t) => (t.id === tabId ? { ...t, applyNotice: null } : t)),
                    )
                  }
                  onDismissExportError={() => setExportError(null)}
                  onFullExport={(tabId, format) => void handleFullExport(tabId, format)}
                  onOpenCustomSQL={handleOpenCustomSQL}
                  onExplainSQL={(tabId, sql) =>
                    guardTab(tabId, 'reload', () =>
                      withParams(sql, (filled) => handleExplainSQL(tabId, filled)),
                    )
                  }
                  onChangePage={(tabId, page) =>
                    guardTab(tabId, 'reload', () => handleChangePage(tabId, page))
                  }
                  onChangePageSize={(tabId, size) =>
                    guardTab(tabId, 'reload', () => handleChangePageSize(tabId, size))
                  }
                  onApplyWhereOrder={(tabId, where, orderBy) =>
                    guardTab(tabId, 'reload', () => handleApplyWhereOrder(tabId, where, orderBy))
                  }
                  onOpenRelated={handleOpenRelated}
                  onCountRows={(tabId) => void handleCountRows(tabId)}
                  onGoLastPage={(tabId) =>
                    guardTab(tabId, 'reload', () => void handleGoLastPage(tabId))
                  }
                  onRefreshTable={(tabId) =>
                    guardTab(tabId, 'reload', () => handleRefreshTable(tabId))
                  }
                  onToggleTabViewMode={handleToggleTabViewMode}
                  onRefreshDDL={handleRefreshDDL}
                  history={queryHistory}
                  onClearHistory={() => setQueryHistory([])}
                />
              </Panel>

              {showExplorer && explorerSide === 'right' && (
                <>
                  <PanelResizeHandle className="resize-handle-h" />

                  <Panel {...treeSize} order={3}>
                    <div className="island-panel">{renderExplorer()}</div>
                  </Panel>
                </>
              )}
            </PanelGroup>
            </div>
          )}
        </main>
      </div>

      {/* Unified Bottom IDE Status Bar (24px) */}
      <footer className="ide-statusbar">
        {activeEngine === 'postgres' ? (
          <>
            <div className="ide-statusbar-group">
              {!session?.connected && (
                <span className="ide-statusbar-item">
                  <span className="status-dot err" />
                  <span>Disconnected</span>
                </span>
              )}
              <span className="ide-statusbar-item statusbar-place" title="Database, schema and table of the open tab">
                {[activeTab?.database || dbPart, activeSchema, activeTab?.sourceTablePreview?.table].filter(Boolean).map((part, i) => (
                  <span key={i}>{part}</span>
                ))}
              </span>
            </div>

            <div className="ide-statusbar-group status-mono">
              {activeTab?.kind !== 'table' && activeTab?.result && (
                <span className="ide-statusbar-item" style={{ color: 'var(--text-muted)' }}>
                  <span>
                    {activeTab.result.rowCount} {activeTab.result.rowCount === 1 ? 'row' : 'rows'}
                  </span>
                  {activeTab.result.commandTag && <span>· {activeTab.result.commandTag}</span>}
                  <span>· {formatStatusDuration(activeTab.result.durationMs)}</span>
                </span>
              )}
              {activeTab?.kind !== 'table' && (
                <span className="ide-statusbar-item">
                  Ln {cursorPos.line}, Col {cursorPos.col}
                  {cursorPos.selectedChars > 0 ? ` · ${cursorPos.selectedChars} chars` : ''}
                </span>
              )}
            </div>
          </>
        ) : activeEngine === 'http' ? (
          <div className="ide-statusbar-group">
            <span className="ide-statusbar-item">API client · requests are sent from datacc’s own network, not from the browser</span>
          </div>
        ) : activeEngine === 'kafka' ? (
          <div className="ide-statusbar-group">
            <span className="ide-statusbar-item">
              <span className={`status-dot ${kafkaSession?.connected ? 'ok' : 'err'}`} />
              <span>{kafkaSession?.connected ? 'Connected' : 'Disconnected'}</span>
            </span>
          </div>
        ) : activeEngine === 'nats' ? (
          <div className="ide-statusbar-group">
            <span className="ide-statusbar-item">
              <span className={`status-dot ${natsSession?.connected ? 'ok' : 'err'}`} />
              <span>{natsSession?.connected ? 'Connected' : 'Disconnected'}</span>
            </span>
          </div>
        ) : (
          <>
            <div className="ide-statusbar-group">
              <span className="ide-statusbar-item">
                <span className={`status-dot ${redisSession?.connected ? 'ok' : 'err'}`} />
                <span>{redisSession?.connected ? `Connected · db${redisSession.db ?? 0}` : 'Disconnected'}</span>
              </span>
              {redisSession?.usedMemoryHuman && (
                <span className="ide-statusbar-item status-mono" style={{ color: 'var(--text-muted)' }}>
                  mem: {redisSession.usedMemoryHuman}
                </span>
              )}
            </div>
            <div className="ide-statusbar-group status-mono">
              <span className="ide-statusbar-item" style={{ color: 'var(--text-muted)' }}>
                {redisSession?.dbSize ?? 0} keys
              </span>
            </div>
          </>
        )}
      </footer>

      {propertiesModal.open && (
        <DataSourcesModal
          dataSources={dataSources}
          activeDataSourceId={activeDataSourceId}
          initialSelectedId={propertiesModal.initialSelectedId}
          includeSystem={includeSystem}
          schema={schema}
          onToggleSystem={handleToggleSystem}
          onSave={handleSaveDataSources}
          onClose={() => setPropertiesModal({ open: false, initialSelectedId: null })}
        />
      )}

      {palette && (
        <SearchEverywhere
          title={palette.recent ? 'Recent Tabs' : 'Search Everywhere'}
          placeholder={palette.recent ? 'Recent tabs and tables' : `Search ${searchable(ready, true)}`}
          items={palette.items}
          servers={palette.recent ? undefined : searchServers}
          onClose={() => setPalette(null)}
        />
      )}

      {structure && (
        <StructureDialog
          change={structure.change}
          typeNames={(structure.database === schema?.database ? schema : otherSchemas[structure.database]?.schema)?.schemas
            .filter((s) => !s.isSystem)
            .flatMap((s) => (s.types ?? []).map((ty) => (s.name === 'public' ? ident(ty.name) : qualified(s.name, ty.name)))) ?? []}
          live={Boolean(session?.limits?.live)}
          onRun={handleRunStructure}
          onClose={closeStructure}
        />
      )}

      {pgServer && (
        <PgServerDialog
          view={pgServer}
          database={dbPart}
          databases={(schema?.databases ?? []).filter((d) => d.connectable).map((d) => d.name)}
          onOpenSql={(title, sql, database) => {
            closePgServer();
            handleOpenCustomSQL(title, sql, false, database === connectedDb ? '' : database);
          }}
          onOpenTable={(schemaName, table, database) => {
            closePgServer();
            handleOpenTable(schemaName, table, database);
          }}
          onAuthError={() => {
            setAuthError('Authentication token rejected.');
            setStage('auth');
          }}
          onClose={closePgServer}
        />
      )}

      {comparing && (
        <CompareDialog
          start={comparing}
          databases={(schema?.databases ?? []).filter((d) => d.connectable).map((d) => d.name)}
          schemasOf={schemasOf}
          loadError={schemaErrorOf}
          onNeedDatabase={needDatabase}
          onOpenScript={(title, sql, database) => {
            closeCompare();
            handleOpenCustomSQL(title, sql, false, database === schema?.database ? '' : database);
          }}
          onClose={closeCompare}
        />
      )}

      {diagram && (
        <DiagramView
          target={diagram}
          onOpenTable={(schemaName, table) => {
            closeDiagram();
            handleOpenTable(schemaName, table, diagram.database);
          }}
          onClose={closeDiagram}
        />
      )}

      {importTarget && (
        <ImportDialog
          target={importTarget}
          onImport={async (table, columns, csv, createSql) => {
            const { database, schema: into } = importTarget;
            const done = await importRows({ database, schema: into, table, columns, createSql }, csv);
            if (createSql) reloadSchemas(includeSystem);
            return done.rows;
          }}
          onDone={(table) => {
            const { database, schema: into } = importTarget;
            setImportTarget(null);
            const open = tabsRef.current.find(
              (t) =>
                t.kind === 'table' &&
                (t.database || sessionDbRef.current) === database &&
                t.sourceTablePreview?.schema === into &&
                t.sourceTablePreview.table === table,
            );
            handleOpenTable(into, table, database);
            if (open?.result) guardTab(open.id, 'reload', () => handleRefreshTable(open.id));
          }}
          onClose={closeImport}
        />
      )}

      {paramPrompt && (
        <ParametersModal
          params={paramPrompt.params}
          initial={paramValuesRef.current}
          onRun={paramPrompt.run}
          onClose={closeParamPrompt}
        />
      )}

      {quickDoc && (
        <QuickDoc
          object={quickDoc.object}
          onOpenData={() => {
            setQuickDoc(null);
            handleShowObject(quickDoc.object, 'data', quickDoc.database);
          }}
          onViewDDL={() => {
            setQuickDoc(null);
            handleShowObject(quickDoc.object, 'ddl', quickDoc.database);
          }}
          onClose={closeQuickDoc}
        />
      )}

      {unsavedPrompt && (
        <UnsavedChangesModal prompt={unsavedPrompt} onCancel={dismissUnsavedPrompt} />
      )}

      {connectEngine && (
        <div className="modal-backdrop" onClick={() => setConnectEngine(null)}>
          <ConnectScreen
            initialEngine={connectEngine}
            onOpenKept={handleOpenKept}
            onForgetKept={handleForgetKept}
            onConnect={handleConnect}
            onConnectRedis={handleConnectRedis}
            onConnectKafka={handleConnectKafka}
            kafkaSession={kafkaSession}
            onConnectNats={handleConnectNats}
            natsSession={natsSession}
            onClose={() => setConnectEngine(null)}
          />
        </div>
      )}
    </div>
  );
}
