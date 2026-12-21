import { useCallback, useEffect, useRef, useState } from 'react';
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels';
import {
  ApiError,
  cancelQuery,
  connectRedisSession,
  connectSession,
  executeQuery,
  exportQueryBlob,
  fetchHealth,
  fetchRedisSession,
  fetchSchema,
  fetchSession,
  fetchTableDDL,
  generateQueryId,
  mutateData,
  quoteIdent,
  setAuthToken,
} from './api';
import { ConsolePane } from './components/ConsolePane';
import { ConnectScreen } from './components/ConnectScreen';
import {
  CloseIcon,
  CopyIcon,
  DatabaseIcon,
  MoonIcon,
  PlusIcon,
  PostgresLogoIcon,
  RedisLogoIcon,
  RefreshIcon,
  SunIcon,
} from './components/Icons';
import { RedisWorkspace } from './components/RedisWorkspace';
import { SchemaExplorer } from './components/SchemaExplorer';
import type { CursorPosition } from './components/SqlEditor';
import { TokenScreen } from './components/TokenScreen';
import {
  buildMutatePayload,
  countPendingChanges,
  emptyPendingChanges,
  triggerBlobDownload,
  valuesEqual,
} from './sqlPreview';
import type {
  ConnectPayload,
  ConsoleTab,
  EngineMode,
  QueryHistoryEntry,
  RedisConnectPayload,
  RedisSessionResponse,
  SchemaResponse,
  SessionResponse,
  TableDDLResponse,
  ThemeMode,
} from './types';

type AppStage = 'loading' | 'auth' | 'connect' | 'ide';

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
  return { urlTheme };
}

const initialBootstrap = bootstrapFromURL();

function createTab(
  title: string,
  sql = '',
  sourceTablePreview: { schema: string; table: string } | null = null,
): ConsoleTab {
  return {
    id: generateQueryId(),
    title,
    sql,
    executedSql: '',
    sourceTablePreview,
    running: false,
    cancelling: false,
    activeQueryId: null,
    startedAt: null,
    elapsedMs: 0,
    result: null,
    error: null,
    limit: 500,
    pendingChanges: emptyPendingChanges(),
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
  const consoleSeqRef = useRef(1);

  const [stage, setStage] = useState<AppStage>('loading');
  const [authError, setAuthError] = useState('');
  const [theme, setTheme] = useState<ThemeMode>(initialBootstrap.urlTheme ?? 'dark');
  const [activeEngine, setActiveEngine] = useState<EngineMode>('postgres');
  const [session, setSession] = useState<SessionResponse | null>(null);
  const [redisSession, setRedisSession] = useState<RedisSessionResponse | null>(null);
  const [schema, setSchema] = useState<SchemaResponse | null>(null);
  const [schemaLoading, setSchemaLoading] = useState(false);
  const [schemaError, setSchemaError] = useState<string | null>(null);
  const [includeSystem, setIncludeSystem] = useState(false);
  const [showExplorer, setShowExplorer] = useState(true);
  const [cursorPos, setCursorPos] = useState<CursorPosition>({ line: 1, col: 1, selectedChars: 0 });
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [queryHistory, setQueryHistory] = useState<QueryHistoryEntry[]>([]);
  const [ddlModal, setDdlModal] = useState<TableDDLResponse | null>(null);
  const [ddlLoading, setDdlLoading] = useState(false);
  const [ddlError, setDdlError] = useState<string | null>(null);
  const [showConnectModal, setShowConnectModal] = useState(false);

  const [tabs, setTabs] = useState<ConsoleTab[]>(() => [createTab('Console 1', '')]);
  const [activeTabId, setActiveTabId] = useState<string>(() => tabs[0].id);
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;

  const applyDefaultTheme = useCallback((mode: ThemeMode) => {
    if (!hasURLThemeRef.current) {
      setTheme(mode);
    }
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    document.title = activeEngine === 'redis' ? 'ccdb — Redis Explorer' : 'ccdb — PostgreSQL Explorer';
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

  const enterSessions = useCallback(
    async (pgSess: SessionResponse | null, rSess: RedisSessionResponse | null) => {
      if (pgSess) {
        setSession(pgSess);
        applyDefaultTheme(pgSess.defaultTheme);
      }
      if (rSess) {
        setRedisSession(rSess);
      }
      const pgReady = Boolean(pgSess && (pgSess.autoConnected || pgSess.connected));
      const redisReady = Boolean(rSess && (rSess.autoConnected || rSess.connected));
      if (pgReady) {
        setActiveEngine('postgres');
        setStage('ide');
        void loadSchema(false);
      } else if (redisReady) {
        setActiveEngine('redis');
        setStage('ide');
      } else {
        setStage('connect');
      }
    },
    [applyDefaultTheme, loadSchema],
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
        const [pgSess, rSess] = await Promise.all([
          fetchSession(),
          fetchRedisSession().catch(() => null),
        ]);
        if (cancelled) return;
        await enterSessions(pgSess, rSess);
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

  const handleTokenSubmit = async (token: string) => {
    setAuthToken(token);
    setAuthError('');
    try {
      const [pgSess, rSess] = await Promise.all([
        fetchSession(),
        fetchRedisSession().catch(() => null),
      ]);
      await enterSessions(pgSess, rSess);
    } catch (err) {
      setAuthToken('');
      if (err instanceof ApiError && err.status === 401) {
        throw new Error('Invalid access token.');
      }
      throw err;
    }
  };

  const handleConnect = async (payload: ConnectPayload) => {
    try {
      const sess = await connectSession(payload);
      setSession(sess);
      applyDefaultTheme(sess.defaultTheme);
      setActiveEngine('postgres');
      setShowConnectModal(false);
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

  const handleConnectRedis = async (payload: RedisConnectPayload) => {
    try {
      const sess = await connectRedisSession(payload);
      setRedisSession(sess);
      setActiveEngine('redis');
      setShowConnectModal(false);
      setStage('ide');
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setAuthError('Authentication token required.');
        setStage('auth');
        return;
      }
      throw err;
    }
  };

  const handleToggleSystem = (next: boolean) => {
    setIncludeSystem(next);
    void loadSchema(next);
  };

  const handleToggleTheme = () => {
    hasURLThemeRef.current = true;
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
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
      },
    ) => {
      const trimmed = sqlText.trim();
      if (!trimmed) return;

      const queryId = generateQueryId();
      const startedAt = Date.now();
      const currentTab = tabsRef.current.find((t) => t.id === tabId);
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
            startedAt,
            elapsedMs: 0,
            page: effectivePage,
            error: null,
            mutateError: null,
            applyNotice: options?.keepNotice ?? null,
            pendingChanges: emptyPendingChanges(),
          };
        }),
      );

      try {
        const res = await executeQuery(trimmed, queryId, effectiveLimit);
        setTabs((prev) =>
          prev.map((tab) => {
            if (tab.id !== tabId || tab.activeQueryId !== queryId) return tab;
            return {
              ...tab,
              running: false,
              cancelling: false,
              activeQueryId: null,
              startedAt: null,
              elapsedMs: res.durationMs,
              result: res,
              executedSql: trimmed,
              sourceTablePreview: keepSourcePreview,
              error: null,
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
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          setAuthError('Authentication token rejected.');
          setStage('auth');
          return;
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
              error: info,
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
      }
    },
    [],
  );

  const handleExplainSQL = useCallback(
    (tabId: string, sqlText: string) => {
      const cleaned = sqlText.trim().replace(/;+\s*$/, '');
      if (!cleaned) return;
      void handleRunSQL(tabId, `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${cleaned}`, {
        limitOverride: 50,
        sourcePreview: null,
      });
    },
    [handleRunSQL],
  );

  const handleChangePage = useCallback(
    (tabId: string, nextPage: number) => {
      const tab = tabsRef.current.find((t) => t.id === tabId);
      if (!tab?.sourceTablePreview) return;
      const { schema: s, table: t } = tab.sourceTablePreview;
      const lim = tab.limit || 500;
      const offset = Math.max(0, nextPage) * lim;
      const sql = `SELECT * FROM ${quoteIdent(s)}.${quoteIdent(t)} LIMIT ${lim}${offset > 0 ? ` OFFSET ${offset}` : ''};`;
      setTabs((prev) => prev.map((x) => (x.id === tabId ? { ...x, sql, page: nextPage } : x)));
      void handleRunSQL(tabId, sql, {
        limitOverride: lim,
        pageOverride: nextPage,
        sourcePreview: tab.sourceTablePreview,
      });
    },
    [handleRunSQL],
  );

  const handleViewDDL = useCallback(async (schemaName: string, tableName: string) => {
    setDdlLoading(true);
    setDdlError(null);
    setDdlModal({ schema: schemaName, table: tableName, kind: 'table', ddl: '' });
    try {
      const res = await fetchTableDDL(schemaName, tableName);
      setDdlModal(res);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setAuthError('Authentication token rejected.');
        setStage('auth');
        setDdlModal(null);
        return;
      }
      setDdlError(err instanceof Error ? err.message : 'Failed to load DDL.');
    } finally {
      setDdlLoading(false);
    }
  }, []);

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

  const handleAddTab = useCallback(() => {
    consoleSeqRef.current += 1;
    const newTab = createTab(`Console ${consoleSeqRef.current}`, '');
    setTabs((prev) => [...prev, newTab]);
    setActiveTabId(newTab.id);
  }, []);

  const handleOpenTable = useCallback(
    (schemaName: string, tableName: string) => {
      const sql = `SELECT * FROM ${quoteIdent(schemaName)}.${quoteIdent(tableName)} LIMIT 500;`;
      const src = { schema: schemaName, table: tableName };
      const newTab = createTab(tableName, sql, src);
      setTabs((prev) => [...prev, newTab]);
      setActiveTabId(newTab.id);
      void handleRunSQL(newTab.id, sql, { limitOverride: 500, sourcePreview: src });
    },
    [handleRunSQL],
  );

  const handleOpenCustomSQL = useCallback(
    (title: string, sql: string, autoRun: boolean) => {
      const newTab = createTab(title, sql, null);
      setTabs((prev) => [...prev, newTab]);
      setActiveTabId(newTab.id);
      if (autoRun) {
        void handleRunSQL(newTab.id, sql, { limitOverride: 500, sourcePreview: null });
      }
    },
    [handleRunSQL],
  );

  const handleCloseTab = useCallback(
    (tabId: string) => {
      const closing = tabsRef.current.find((t) => t.id === tabId);
      if (closing?.running && closing.activeQueryId) {
        void cancelQuery(closing.activeQueryId).catch(() => {});
      }
      setTabs((prev) => {
        const remaining = prev.filter((t) => t.id !== tabId);
        if (remaining.length === 0) {
          consoleSeqRef.current += 1;
          const fresh = createTab(`Console ${consoleSeqRef.current}`, '');
          setActiveTabId(fresh.id);
          return [fresh];
        }
        if (activeTabId === tabId) {
          const closedIdx = prev.findIndex((t) => t.id === tabId);
          const nextTab = remaining[Math.max(0, closedIdx - 1)];
          setActiveTabId(nextTab.id);
        }
        return remaining;
      });
    },
    [activeTabId],
  );

  const handleUpdateSQL = useCallback((tabId: string, sql: string) => {
    setTabs((prev) =>
      prev.map((t) => (t.id === tabId ? { ...t, sql, sourceTablePreview: null } : t)),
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

  const handleToggleDeleteRow = useCallback((tabId: string, rowIndex: number) => {
    setTabs((prev) =>
      prev.map((t) => {
        if (t.id !== tabId) return t;
        const nextDeletes = { ...t.pendingChanges.deletes };
        if (nextDeletes[rowIndex]) {
          delete nextDeletes[rowIndex];
        } else {
          nextDeletes[rowIndex] = true;
        }
        return {
          ...t,
          mutateError: null,
          applyNotice: null,
          pendingChanges: { ...t.pendingChanges, deletes: nextDeletes },
        };
      }),
    );
  }, []);

  const handleRemoveInsertRow = useCallback((tabId: string, tempId: string) => {
    setTabs((prev) =>
      prev.map((t) => {
        if (t.id !== tabId) return t;
        return {
          ...t,
          mutateError: null,
          pendingChanges: {
            ...t.pendingChanges,
            inserts: t.pendingChanges.inserts.filter((r) => r.tempId !== tempId),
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
    async (tabId: string) => {
      const tab = tabsRef.current.find((t) => t.id === tabId);
      if (!tab || !tab.result?.table?.editable || tab.applying || tab.running) return;
      const counts = countPendingChanges(tab.pendingChanges);
      if (counts.total === 0) return;

      const payload = buildMutatePayload(
        tab.result.table,
        tab.result.rows,
        tab.result.columns,
        tab.pendingChanges,
      );

      setTabs((prev) =>
        prev.map((t) =>
          t.id === tabId ? { ...t, applying: true, mutateError: null, applyNotice: null } : t,
        ),
      );

      try {
        const res = await mutateData(payload);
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
        const refreshSQL = tab.executedSql || tab.sql;
        if (refreshSQL.trim()) {
          void handleRunSQL(tabId, refreshSQL, {
            limitOverride: tab.limit,
            keepNotice: notice,
            sourcePreview: tab.sourceTablePreview,
          });
        }
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          setAuthError('Authentication token rejected.');
          setStage('auth');
          return;
        }
        const info =
          err instanceof ApiError
            ? err.info
            : {
                code: 'INTERNAL_ERROR',
                message: err instanceof Error ? err.message : 'Mutation failed.',
              };
        setTabs((prev) =>
          prev.map((t) => (t.id === tabId ? { ...t, applying: false, mutateError: info } : t)),
        );
      }
    },
    [handleRunSQL],
  );

  useEffect(() => {
    if (stage !== 'ide') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        const active = tabsRef.current.find((t) => t.id === activeTabId);
        if (
          active &&
          active.result?.table?.editable &&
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

  const handleFullExport = useCallback(async (tabId: string, format: 'csv' | 'json') => {
    const tab = tabsRef.current.find((t) => t.id === tabId);
    if (!tab) return;
    const exportSQL = tab.sourceTablePreview
      ? `SELECT * FROM ${quoteIdent(tab.sourceTablePreview.schema)}.${quoteIdent(tab.sourceTablePreview.table)}`
      : tab.executedSql;
    if (!exportSQL.trim()) return;

    const filename = tab.sourceTablePreview?.table || tab.result?.table?.name || 'query_export';

    setExporting(true);
    setExportError(null);
    try {
      const { blob, filename: serverFilename } = await exportQueryBlob({
        sql: exportSQL,
        format,
        limit: 100000,
        filename,
      });
      triggerBlobDownload(blob, serverFilename);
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

  if (stage === 'loading') {
    return (
      <div className="gate-screen">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, color: 'var(--text-secondary)' }}>
          <span className="spinner" style={{ width: 16, height: 16 }} />
          <span>Starting ccdb…</span>
        </div>
      </div>
    );
  }

  if (stage === 'auth') {
    return <TokenScreen initialError={authError} onSubmit={handleTokenSubmit} />;
  }

  if (stage === 'connect') {
    return <ConnectScreen onConnect={handleConnect} onConnectRedis={handleConnectRedis} />;
  }

  const pgReady = Boolean(session && (session.autoConnected || session.connected));
  const redisReady = Boolean(redisSession && (redisSession.autoConnected || redisSession.connected));

  const hostPart = session?.host ? `${session.user}@${session.host}:${session.port}` : 'PostgreSQL';
  const dbPart = session?.database || schema?.database || '';
  const redisHostPart = redisSession?.host ? `${redisSession.host}:${redisSession.port}` : 'Redis';
  const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0];
  const activeSchema =
    activeTab?.sourceTablePreview?.schema ||
    activeTab?.result?.table?.schema ||
    schema?.schemas.find((s) => !s.isSystem)?.name ||
    '';

  return (
    <div className="ide-shell">
      {/* Top IDE Bar (36px) */}
      <header className="ide-toolbar">
        <div className="toolbar-left">
          <div className="brand">
            {activeEngine === 'redis' ? <RedisLogoIcon size={18} /> : <PostgresLogoIcon size={18} />}
            <span>ccdb</span>
          </div>
          {activeEngine === 'postgres' ? (
            <div className="conn-breadcrumb" title={`${hostPart}/${dbPart}`}>
              <span className={`status-dot ${session?.connected ? 'ok' : 'err'}`} />
              <span className="conn-breadcrumb-host">{hostPart}</span>
              {dbPart && (
                <>
                  <span className="conn-breadcrumb-sep">▸</span>
                  <span className="conn-breadcrumb-db">{dbPart}</span>
                </>
              )}
              {session?.serverVersion && (
                <span className="version-tag">PG {session.serverVersion}</span>
              )}
            </div>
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

        <div className="toolbar-right">
          {activeEngine === 'postgres' && (
            <>
              <button
                type="button"
                className="btn"
                onClick={handleAddTab}
                title="Open a new SQL console tab"
              >
                <PlusIcon size={12} />
                <span>New Console</span>
              </button>
              <span className="toolbar-sep" />
              <button
                type="button"
                className="btn btn-icon btn-ghost"
                onClick={() => void loadSchema(includeSystem)}
                title="Refresh database schema"
                disabled={schemaLoading}
              >
                <RefreshIcon size={13} />
              </button>
            </>
          )}
          <button
            type="button"
            className="btn btn-icon btn-ghost"
            onClick={handleToggleTheme}
            title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
            aria-label="Toggle theme"
          >
            {theme === 'dark' ? <SunIcon size={14} /> : <MoonIcon size={14} />}
          </button>
        </div>
      </header>

      {/* Workspace: Left Tool Window Rail + Islands Panels */}
      <div className="ide-workspace">
        <nav className="tool-rail" aria-label="Tool Windows">
          <button
            type="button"
            className={`rail-btn${showExplorer ? ' active' : ''}`}
            onClick={() => setShowExplorer((v) => !v)}
            title={showExplorer ? 'Hide Explorer' : 'Show Explorer'}
            aria-label="Toggle Explorer"
            aria-pressed={showExplorer}
          >
            <DatabaseIcon size={15} />
          </button>
          <div className="rail-divider" />
          <button
            type="button"
            className={`rail-btn${activeEngine === 'postgres' ? ' active' : ''}`}
            onClick={() => {
              if (!pgReady) {
                setShowConnectModal(true);
                return;
              }
              setActiveEngine('postgres');
              if (!schema) void loadSchema(includeSystem);
            }}
            title={pgReady ? 'PostgreSQL IDE' : 'Connect PostgreSQL'}
            aria-label="Switch to PostgreSQL"
            aria-pressed={activeEngine === 'postgres'}
          >
            <PostgresLogoIcon size={16} />
          </button>
          <button
            type="button"
            className={`rail-btn${activeEngine === 'redis' ? ' active' : ''}`}
            onClick={() => {
              if (!redisReady) {
                setShowConnectModal(true);
                return;
              }
              setActiveEngine('redis');
            }}
            title={redisReady ? 'Redis Explorer' : 'Connect Redis'}
            aria-label="Switch to Redis"
            aria-pressed={activeEngine === 'redis'}
          >
            <RedisLogoIcon size={16} />
          </button>
        </nav>

        <main className="ide-body">
          {activeEngine === 'redis' ? (
            <RedisWorkspace
              session={redisSession}
              showExplorer={showExplorer}
              onSessionChange={setRedisSession}
              onAuthError={() => {
                setAuthError('Authentication token rejected.');
                setStage('auth');
              }}
            />
          ) : (
            <PanelGroup direction="horizontal" style={{ height: '100%', width: '100%' }}>
              {showExplorer && (
                <>
                  <Panel defaultSize={22} minSize={14} maxSize={45} order={1}>
                    <div className="island-panel">
                      <SchemaExplorer
                        schema={schema}
                        loading={schemaLoading}
                        error={schemaError}
                        includeSystem={includeSystem}
                        onToggleSystem={handleToggleSystem}
                        onRefresh={() => void loadSchema(includeSystem)}
                        onOpenTable={handleOpenTable}
                        onOpenCustomSQL={handleOpenCustomSQL}
                        onViewDDL={(s, t) => void handleViewDDL(s, t)}
                      />
                    </div>
                  </Panel>

                  <PanelResizeHandle className="resize-handle-h" />
                </>
              )}

              <Panel defaultSize={showExplorer ? 78 : 100} minSize={40} order={2}>
                <ConsolePane
                  tabs={tabs}
                  activeTabId={activeTabId}
                  theme={theme}
                  schema={schema}
                  dbName={dbPart}
                  exporting={exporting}
                  exportError={exportError}
                  onSelectTab={setActiveTabId}
                  onAddTab={handleAddTab}
                  onCloseTab={handleCloseTab}
                  onUpdateSQL={handleUpdateSQL}
                  onUpdateLimit={handleUpdateLimit}
                  onRunSQL={(tabId, sql) => void handleRunSQL(tabId, sql)}
                  onCancelTab={(tabId) => void handleCancelTab(tabId)}
                  onCursorChange={setCursorPos}
                  onAddRow={handleAddRow}
                  onToggleDeleteRow={handleToggleDeleteRow}
                  onRemoveInsertRow={handleRemoveInsertRow}
                  onUpdateCell={handleUpdateCell}
                  onUpdateInsertCell={handleUpdateInsertCell}
                  onRevertChanges={handleRevertChanges}
                  onApplyChanges={(tabId) => void handleApplyChanges(tabId)}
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
                  onExplainSQL={handleExplainSQL}
                  onChangePage={handleChangePage}
                  history={queryHistory}
                  onClearHistory={() => setQueryHistory([])}
                />
              </Panel>
            </PanelGroup>
          )}
        </main>
      </div>

      {/* Unified Bottom IDE Status Bar (24px) */}
      <footer className="ide-statusbar">
        {activeEngine === 'postgres' ? (
          <>
            <div className="ide-statusbar-group">
              <span className="ide-statusbar-item">
                <span className={`status-dot ${session?.connected ? 'ok' : 'err'}`} />
                <span>
                  {session?.connected ? 'Connected' : 'Disconnected'} · {session?.host}:{session?.port}/
                  {dbPart}
                </span>
              </span>
              {activeSchema && (
                <span className="ide-statusbar-item status-mono" style={{ color: 'var(--text-muted)' }}>
                  schema: {activeSchema}
                </span>
              )}
            </div>

            <div className="ide-statusbar-group status-mono">
              {activeTab?.result && (
                <span className="ide-statusbar-item" style={{ color: 'var(--text-muted)' }}>
                  <span>
                    {activeTab.result.rowCount} {activeTab.result.rowCount === 1 ? 'row' : 'rows'}
                  </span>
                  {activeTab.result.commandTag && <span>· {activeTab.result.commandTag}</span>}
                  <span>· {formatStatusDuration(activeTab.result.durationMs)}</span>
                </span>
              )}
              <span className="ide-statusbar-item">
                Ln {cursorPos.line}, Col {cursorPos.col}
                {cursorPos.selectedChars > 0 ? ` · ${cursorPos.selectedChars} chars` : ''}
              </span>
            </div>
          </>
        ) : (
          <>
            <div className="ide-statusbar-group">
              <span className="ide-statusbar-item">
                <span className={`status-dot ${redisSession?.connected ? 'ok' : 'err'}`} />
                <span>
                  {redisSession?.connected ? 'Connected' : 'Disconnected'} · {redisHostPart}/db
                  {redisSession?.db ?? 0}
                </span>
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
              {redisSession?.serverVersion && (
                <span className="ide-statusbar-item">Redis {redisSession.serverVersion}</span>
              )}
            </div>
          </>
        )}
      </footer>

      {ddlModal && (
        <div className="modal-backdrop" onClick={() => setDdlModal(null)}>
          <div
            className="modal-card"
            style={{ maxWidth: 720, maxHeight: '82vh' }}
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
          >
            <div className="modal-header">
              <span>
                DDL: {ddlModal.schema}.{ddlModal.table} ({ddlModal.kind})
              </span>
              <button
                type="button"
                className="btn btn-icon btn-ghost"
                onClick={() => setDdlModal(null)}
                aria-label="Close DDL"
              >
                <CloseIcon size={12} />
              </button>
            </div>
            {ddlLoading ? (
              <div className="results-empty" style={{ minHeight: 160 }}>
                <span className="spinner" />
                <span>Generating DDL…</span>
              </div>
            ) : ddlError ? (
              <div className="inline-banner error">{ddlError}</div>
            ) : (
              <pre className="modal-sql-body">{ddlModal.ddl}</pre>
            )}
            <div className="modal-footer">
              <button
                type="button"
                className="btn"
                disabled={!ddlModal.ddl}
                onClick={() => void navigator.clipboard?.writeText(ddlModal.ddl).catch(() => {})}
              >
                <CopyIcon size={11} />
                <span>Copy DDL</span>
              </button>
              <div style={{ display: 'flex', gap: 6 }}>
                <button type="button" className="btn" onClick={() => setDdlModal(null)}>
                  Close
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={!ddlModal.ddl}
                  onClick={() => {
                    handleOpenCustomSQL(`DDL ${ddlModal.table}`, ddlModal.ddl, false);
                    setDdlModal(null);
                  }}
                >
                  Open in Console
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {showConnectModal && (
        <div className="modal-backdrop" onClick={() => setShowConnectModal(false)}>
          <ConnectScreen
            onConnect={handleConnect}
            onConnectRedis={handleConnectRedis}
            onClose={() => setShowConnectModal(false)}
          />
        </div>
      )}
    </div>
  );
}
