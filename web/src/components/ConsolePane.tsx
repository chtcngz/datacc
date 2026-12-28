import { useCallback, useEffect, useState } from 'react';
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels';
import { queueLabel } from '../queueStatus';
import type { ConsoleTab, DatabaseInfo, QueryHistoryEntry, SchemaResponse, ThemeMode } from '../types';
import { ContextMenu, type MenuState } from './ContextMenu';
import { DdlViewer } from './DdlViewer';
import {
  AlertCircleIcon,
  ClockIcon,
  CloseIcon,
  ConsoleIcon,
  CopyIcon,
  DatabaseIcon,
  ExplainPlanIcon,
  FormatSqlIcon,
  PinIcon,
  PlayOutlineIcon,
  PlusIcon,
  SchemaObjectIcon,
  StopIcon,
  TableIcon,
} from './Icons';
import { ResultsGrid } from './ResultsGrid';
import { useTabInView } from '../useTabInView';
import { SqlEditor, type CursorPosition } from './SqlEditor';
import { countPendingChanges } from '../sqlPreview';
import type { ServerFormat } from '../api';
import { writeClipboard } from '../clipboard';
import type { PastePlan } from '../gridPaste';
import type { CellEdits } from '../pendingEdits';
import { isPageable } from '../resultTabs';
import { formatSQL } from '../sqlFormat';
import type { RelatedRows } from '../cellCondition';
import { findTable, type SqlObject } from '../sqlObjects';
import { errorPlace } from '../sqlStatement';
import { tabsToClose, type CloseScope } from '../tabList';
import { keyHint } from '../keyHint';

interface ConsolePaneProps {
  tabs: ConsoleTab[];
  activeTabId: string;
  theme: ThemeMode;
  schema: SchemaResponse | null;
  databases: DatabaseInfo[];
  dbName: string;
  connectionLabel: string;
  exporting: boolean;
  exportError: string | null;
  onSelectTab: (tabId: string) => void;
  onAddTab: () => void;
  onCloseTabs: (tabIds: string[]) => void;
  onPinTab: (tabId: string, pinned: boolean) => void;
  onPinResult: (tabId: string, index: number, pinned: boolean) => void;
  onShowObject: (object: SqlObject, how: 'data' | 'ddl' | 'doc') => void;
  showHistory: boolean;
  onShowHistory: (show: boolean) => void;
  onUpdateSQL: (tabId: string, sql: string) => void;
  onUpdateLimit: (tabId: string, limit: number) => void;
  onUpdateDatabase: (tabId: string, database: string) => void;
  onUpdateActiveSchema: (tabId: string, schemaName: string) => void;
  onRunSQL: (tabId: string, sql: string, docFrom?: number) => void;
  onCancelTab: (tabId: string) => void;
  onCursorChange: (pos: CursorPosition) => void;
  onAddRow: (tabId: string) => void;
  onDuplicateRows: (tabId: string, rows: Record<string, unknown>[]) => void;
  onSetRowsDeleted: (tabId: string, rowIndexes: number[], deleted: boolean) => void;
  onSetCellsTo: (tabId: string, edits: CellEdits, value: null | undefined) => void;
  onPaste: (tabId: string, plan: PastePlan) => void;
  onRemoveInsertRows: (tabId: string, tempIds: string[]) => void;
  onUpdateCell: (tabId: string, rowIndex: number, colName: string, colIndex: number, value: unknown) => void;
  onUpdateInsertCell: (tabId: string, tempId: string, colName: string, value: unknown | undefined) => void;
  onRevertChanges: (tabId: string) => void;
  onApplyChanges: (tabId: string) => void;
  onDismissError: (tabId: string) => void;
  onDismissMutateError: (tabId: string) => void;
  onDismissApplyNotice: (tabId: string) => void;
  onDismissExportError: () => void;
  onFullExport: (tabId: string, format: ServerFormat) => void;
  onOpenCustomSQL: (title: string, sql: string, autoRun: boolean) => void;
  onExplainSQL: (tabId: string, sql: string) => void;
  /** Runs again the statement whose result is in view. */
  onReloadResult: (tabId: string) => void;
  onSelectResult: (tabId: string, index: number) => void;
  onSetManualTx: (tabId: string, manual: boolean) => void;
  onEndTransaction: (tabId: string, how: 'COMMIT' | 'ROLLBACK') => void;
  onChangePage: (tabId: string, page: number) => void;
  onChangePageSize: (tabId: string, pageSize: number) => void;
  onApplyWhereOrder: (tabId: string, whereClause: string, orderByClause: string) => void;
  onOpenRelated: (tabId: string, related: RelatedRows) => void;
  onCountRows: (tabId: string) => void;
  onGoLastPage: (tabId: string) => void;
  onRefreshTable: (tabId: string) => void;
  onToggleTabViewMode: (tabId: string, mode: 'data' | 'ddl') => void;
  onRefreshDDL: (tabId: string) => void;
  history: QueryHistoryEntry[];
  onClearHistory: () => void;
}

const LIMIT_OPTIONS = [100, 500, 1000, 5000, 10000];

function formatElapsed(ms: number): string {
  if (ms >= 1000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.round(ms)}ms`;
}

export function ConsolePane({
  tabs,
  activeTabId,
  theme,
  schema,
  databases,
  dbName,
  connectionLabel,
  exporting,
  exportError,
  onSelectTab,
  onAddTab,
  onCloseTabs,
  onPinTab,
  onPinResult,
  onShowObject,
  showHistory,
  onShowHistory: setShowHistory,
  onUpdateSQL,
  onUpdateLimit,
  onUpdateDatabase,
  onUpdateActiveSchema,
  onRunSQL,
  onReloadResult,
  onSelectResult,
  onSetManualTx,
  onEndTransaction,
  onCancelTab,
  onCursorChange,
  onAddRow,
  onDuplicateRows,
  onSetRowsDeleted,
  onSetCellsTo,
  onPaste,
  onRemoveInsertRows,
  onUpdateCell,
  onUpdateInsertCell,
  onRevertChanges,
  onApplyChanges,
  onDismissError,
  onDismissMutateError,
  onDismissApplyNotice,
  onDismissExportError,
  onFullExport,
  onOpenCustomSQL,
  onExplainSQL,
  onChangePage,
  onChangePageSize,
  onApplyWhereOrder,
  onOpenRelated,
  onCountRows,
  onGoLastPage,
  onRefreshTable,
  onToggleTabViewMode,
  onRefreshDDL,
  history,
  onClearHistory,
}: ConsolePaneProps) {
  const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0];
  const [menu, setMenu] = useState<MenuState | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const [histFilter, setHistFilter] = useState('');
  const [syntaxErrors, setSyntaxErrors] = useState(0);

  useEffect(() => {
    if (!showHistory) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowHistory(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showHistory, setShowHistory]);

  const handleRunButton = () => {
    if (!activeTab || activeTab.running) return;
    const editorHost = document.querySelector(`[data-tab-editor="${activeTab.id}"]`);
    if (editorHost) {
      editorHost.dispatchEvent(new Event('datacc-run-active'));
    } else if (activeTab.sql.trim()) {
      onRunSQL(activeTab.id, activeTab.sql);
    }
  };

  const handleFormatSQL = () => {
    if (!activeTab || !activeTab.sql.trim()) return;
    const formatted = formatSQL(activeTab.sql);
    if (formatted !== activeTab.sql) {
      onUpdateSQL(activeTab.id, formatted);
    }
  };

  if (!activeTab) return null;

  const canFullExport = Boolean(activeTab.sourceTablePreview || activeTab.executedSql.trim());
  const pendingInTab = countPendingChanges(activeTab.pendingChanges).total;
  const isTableTab = activeTab.kind === 'table' && Boolean(activeTab.sourceTablePreview);
  const selectedSchema =
    activeTab.activeSchema ||
    schema?.schemas.find((s) => s.name === 'public')?.name ||
    schema?.schemas[0]?.name ||
    '';

  const openTabMenu = (e: React.MouseEvent, tab: ConsoleTab) => {
    e.preventDefault();
    const closeAll = (label: string, scope: CloseScope) => {
      const ids = tabsToClose(tabs, tab.id, scope);
      return { label, disabled: ids.length === 0, run: () => onCloseTabs(ids) };
    };
    setMenu({
      x: e.clientX,
      y: e.clientY,
      title: tab.title,
      items: [
        { label: 'Close', icon: <CloseIcon size={10} />, run: () => onCloseTabs([tab.id]) },
        closeAll('Close Others', 'others'),
        closeAll('Close Tabs to the Right', 'right'),
        closeAll('Close All', 'all'),
        null,
        {
          label: tab.pinned ? 'Unpin Tab' : 'Pin Tab',
          icon: <PinIcon size={12} />,
          run: () => onPinTab(tab.id, !tab.pinned),
        },
      ],
    });
  };

  const shownTable = activeTab.result?.table;
  const gridObject = (column?: string): SqlObject | null => {
    const found = shownTable && findTable(schema, shownTable.name, shownTable.schema);
    return found ? { schemaName: found.schema, table: found.table, column } : null;
  };

  /** SQL of the history goes into the console in view; a table's tab has none, so a new one opens. */
  const takeFromHistory = (sql: string, run: boolean) => {
    setShowHistory(false);
    if (isTableTab) {
      onOpenCustomSQL('history', sql, run);
      return;
    }
    onUpdateSQL(activeTab.id, sql);
    if (run) onRunSQL(activeTab.id, sql);
  };

  const tabBarRef = useTabInView(activeTab.id, tabs.length);
  const resultTabsRef = useTabInView(activeTab.activeResult, activeTab.results.length);

  const renderTabBar = () => (
    <div className="tab-bar dg-tab-bar" role="tablist" ref={tabBarRef}>
      {tabs.map((tab) => {
        const isActive = tab.id === activeTab.id;
        const pendingTotal = countPendingChanges(tab.pendingChanges).total;
        const isTabTable = tab.kind === 'table' && Boolean(tab.sourceTablePreview);
        return (
          <div
            key={tab.id}
            role="tab"
            aria-selected={isActive}
            className={`tab-item${isActive ? ' active' : ''}`}
            onClick={() => onSelectTab(tab.id)}
            onAuxClick={(e) => {
              if (e.button === 1) {
                e.preventDefault();
                onCloseTabs([tab.id]);
              }
            }}
            onContextMenu={(e) => openTabMenu(e, tab)}
            title={`${tab.database ? `${tab.database}: ` : ''}${tab.title}${isTabTable && tab.viewMode === 'ddl' ? ' (DDL)' : ''} (middle-click to close)`}
          >
            {tab.running || tab.ddlLoading ? (
              <span className="spinner" />
            ) : isTabTable ? (
              <span className="tab-icon-table">
                <TableIcon size={12} />
              </span>
            ) : (
              <span className="tab-icon-console">
                <ConsoleIcon size={12} />
              </span>
            )}
            {tab.pinned && (
              <span className="tab-pin" title="Pinned">
                <PinIcon size={11} />
              </span>
            )}
            <span>{tab.title}</span>
            {pendingTotal > 0 && (
              <span className="tab-dirty-dot" title={`${pendingTotal} pending change(s)`} />
            )}
            {!tab.pinned && (
              <button
                type="button"
                className="tab-close"
                aria-label={`Close ${tab.title}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onCloseTabs([tab.id]);
                }}
              >
                <CloseIcon size={10} />
              </button>
            )}
          </div>
        );
      })}
      <button
        type="button"
        className="tab-add"
        onClick={onAddTab}
        title="New SQL Console"
        aria-label="New SQL Console"
      >
        <PlusIcon size={14} />
      </button>
    </div>
  );

  const shown = isTableTab ? undefined : activeTab.results[activeTab.activeResult];

  const renderResultsGrid = () => (
    <ResultsGrid
      key={`${activeTab.id}:${activeTab.activeResult}`}
      running={activeTab.running}
      elapsedMs={activeTab.elapsedMs}
      queuePosition={activeTab.queuePosition}
      result={activeTab.result}
      error={activeTab.error}
      errorPlace={
        !isTableTab && activeTab.failedRun && activeTab.error?.position
          ? errorPlace(activeTab.sql, activeTab.failedRun, activeTab.error.position)
          : null
      }
      onGoToError={() =>
        document
          .querySelector(`[data-tab-editor="${activeTab.id}"]`)
          ?.dispatchEvent(new CustomEvent('datacc-go-to-error'))
      }
      pendingChanges={activeTab.pendingChanges}
      applying={activeTab.applying}
      mutateError={activeTab.mutateError}
      applyNotice={activeTab.applyNotice}
      exporting={exporting}
      exportError={exportError}
      canFullExport={canFullExport}
      isTableTab={isTableTab}
      whereClause={activeTab.whereClause ?? ''}
      orderByClause={activeTab.orderByClause ?? ''}
      totalRowCount={(shown ? shown.total : activeTab.totalRowCount) ?? null}
      countingRows={(shown ? shown.counting : activeTab.countingRows) ?? false}
      onAddRow={() => onAddRow(activeTab.id)}
      onDuplicateRows={(rows) => onDuplicateRows(activeTab.id, rows)}
      onSetRowsDeleted={(rowIndexes, deleted) => onSetRowsDeleted(activeTab.id, rowIndexes, deleted)}
      onSetCellsTo={(edits, value) => onSetCellsTo(activeTab.id, edits, value)}
      onPaste={(plan) => onPaste(activeTab.id, plan)}
      onRemoveInsertRows={(tempIds) => onRemoveInsertRows(activeTab.id, tempIds)}
      onUpdateCell={(rowIndex, colName, colIndex, value) =>
        onUpdateCell(activeTab.id, rowIndex, colName, colIndex, value)
      }
      onUpdateInsertCell={(tempId, colName, value) =>
        onUpdateInsertCell(activeTab.id, tempId, colName, value)
      }
      onRevertChanges={() => onRevertChanges(activeTab.id)}
      onApplyChanges={() => onApplyChanges(activeTab.id)}
      onDismissError={() => onDismissError(activeTab.id)}
      onDismissMutateError={() => onDismissMutateError(activeTab.id)}
      onDismissApplyNotice={() => onDismissApplyNotice(activeTab.id)}
      onDismissExportError={onDismissExportError}
      onFullExport={(format) => onFullExport(activeTab.id, format)}
      onOpenCustomSQL={onOpenCustomSQL}
      canPaginate={shown ? isPageable(shown) : Boolean(activeTab.sourceTablePreview)}
      page={(shown ? shown.page : activeTab.page) ?? 0}
      onChangePage={(p) => onChangePage(activeTab.id, p)}
      onChangePageSize={(sz) => onChangePageSize(activeTab.id, sz)}
      onApplyWhereOrder={(w, o) => onApplyWhereOrder(activeTab.id, w, o)}
      onOpenRelated={(related) => onOpenRelated(activeTab.id, related)}
      onCountRows={() => onCountRows(activeTab.id)}
      onGoLastPage={() => onGoLastPage(activeTab.id)}
      onRefresh={isTableTab ? () => onRefreshTable(activeTab.id) : activeTab.executedSql ? () => onReloadResult(activeTab.id) : undefined}
      onCancel={activeTab.running ? () => onCancelTab(activeTab.id) : undefined}
      onViewDDL={
        isTableTab
          ? () => onToggleTabViewMode(activeTab.id, 'ddl')
          : gridObject()
            ? () => onShowObject(gridObject()!, 'ddl')
            : undefined
      }
      onQuickDoc={(column) => {
        const object = gridObject(column);
        if (object) onShowObject(object, 'doc');
      }}
    />
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', width: '100%' }}>
      {isTableTab ? (
        <div className="island-panel" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          {renderTabBar()}
          {activeTab.viewMode === 'ddl' ? (
            <DdlViewer
              ddlData={activeTab.ddlData ?? null}
              loading={Boolean(activeTab.ddlLoading)}
              error={activeTab.ddlError ?? null}
              theme={theme}
              onRefresh={() => onRefreshDDL(activeTab.id)}
              onSwitchToData={() => onToggleTabViewMode(activeTab.id, 'data')}
              onOpenInConsole={(title, sql) => onOpenCustomSQL(title, sql, false)}
            />
          ) : (
            <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
              {renderResultsGrid()}
            </div>
          )}
        </div>
      ) : (
        <PanelGroup direction="vertical" style={{ height: '100%', width: '100%' }}>
          <Panel defaultSize={40} minSize={18}>
            <div className="island-panel">
              <section className="console-pane" aria-label="SQL Console">
                {renderTabBar()}

                <div className="editor-toolbar dg-console-toolbar">
                  <div className="editor-toolbar-left">
                    <button
                      type="button"
                      className="btn btn-ghost dg-text-btn dg-run-quiet"
                      onClick={handleRunButton}
                      disabled={activeTab.running || !activeTab.sql.trim()}
                      title={keyHint('Execute selection or statement at cursor (Ctrl+Enter)')}
                      aria-label="Execute"
                    >
                      <PlayOutlineIcon size={14} />
                      <span>Run</span>
                    </button>

                    {activeTab.running && (
                      <button
                        type="button"
                        className="btn btn-icon btn-danger dg-tb-btn"
                        onClick={() => onCancelTab(activeTab.id)}
                        disabled={activeTab.cancelling}
                        title="Cancel running query"
                        aria-label="Stop"
                      >
                        <StopIcon size={11} />
                      </button>
                    )}

                    <span className="toolbar-sep" />

                    <button
                      type="button"
                      className="btn btn-ghost dg-text-btn"
                      onClick={() => {
                        if (!activeTab.running) {
                          document
                            .querySelector(`[data-tab-editor="${activeTab.id}"]`)
                            ?.dispatchEvent(new CustomEvent('datacc-run-active', { detail: 'explain' }));
                        }
                      }}
                      disabled={activeTab.running || !activeTab.sql.trim()}
                      title="Explain the selection or statement at cursor (measured with ANALYZE if it only reads)"
                    >
                      <ExplainPlanIcon size={14} />
                      <span>Explain</span>
                    </button>

                    <button
                      type="button"
                      className="btn btn-ghost dg-text-btn"
                      onClick={() => setShowHistory(true)}
                      title={keyHint(`Query History (${history.length}, Ctrl+Alt+E)`)}
                    >
                      <ClockIcon size={14} strokeWidth={1.25} />
                      {history.length > 0 && <span className="dg-count-quiet">{history.length}</span>}
                    </button>

                    <button
                      type="button"
                      className="btn btn-ghost dg-text-btn"
                      onClick={handleFormatSQL}
                      disabled={!activeTab.sql.trim()}
                      title="Format SQL keywords and clauses"
                    >
                      <FormatSqlIcon size={14} strokeWidth={1.25} />
                      <span>Format</span>
                    </button>
                    <span className="toolbar-sep" />
                    <select
                      className="dg-quiet-select"
                      title="Transaction mode: Auto commits every run, Manual waits for Commit or Rollback"
                      aria-label="Transaction mode"
                      value={activeTab.manualTx ? 'manual' : 'auto'}
                      onChange={(e) => onSetManualTx(activeTab.id, e.target.value === 'manual')}
                    >
                      <option value="auto">Tx: Auto</option>
                      <option value="manual">Tx: Manual</option>
                    </select>
                    {(activeTab.manualTx || activeTab.txStatus !== 'idle') && (
                      <>
                        <button
                          type="button"
                          className="btn btn-ghost dg-text-btn"
                          disabled={activeTab.running || activeTab.txStatus !== 'active'}
                          title="Commit the open transaction"
                          onClick={() => onEndTransaction(activeTab.id, 'COMMIT')}
                        >
                          Commit
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost dg-text-btn"
                          disabled={activeTab.running || activeTab.txStatus === 'idle'}
                          title="Undo everything since the transaction began"
                          onClick={() => onEndTransaction(activeTab.id, 'ROLLBACK')}
                        >
                          Rollback
                        </button>
                      </>
                    )}
                    {activeTab.txStatus !== 'idle' && (
                      <span
                        className={`dg-tx-label dg-tx-open ${activeTab.txStatus}`}
                        title={
                          activeTab.txStatus === 'failed'
                            ? 'A statement failed: roll back to go on'
                            : 'Commit keeps the changes, Rollback undoes them'
                        }
                      >
                        {activeTab.txStatus === 'failed' ? 'Transaction failed' : 'Transaction open'}
                      </span>
                    )}

                    {activeTab.running && (
                      <span className="running-timer">
                        <span className="spinner" />
                        <span>
                          {[queueLabel(activeTab.queuePosition), formatElapsed(activeTab.elapsedMs)]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      </span>
                    )}
                  </div>

                  <div className="editor-toolbar-right">
                    {dbName && databases.length > 1 && (
                      <label
                        className="dg-schema-selector"
                        title={
                          pendingInTab > 0
                            ? 'Apply or revert the pending changes to switch database'
                            : 'Database this console runs in'
                        }
                      >
                        <DatabaseIcon size={12} />
                        <select
                          className="dg-schema-select"
                          aria-label="Console database"
                          value={dbName}
                          disabled={activeTab.running || activeTab.applying || pendingInTab > 0}
                          onChange={(e) => onUpdateDatabase(activeTab.id, e.target.value)}
                        >
                          {databases.map((d) => (
                            <option key={d.name} value={d.name} disabled={!d.connectable}>
                              {d.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    {dbName && schema && schema.schemas.length > 0 && (
                      <label className="dg-schema-selector" title="Active schema context">
                        <SchemaObjectIcon size={12} />
                        {databases.length <= 1 && <span>{dbName}.</span>}
                        <select
                          className="dg-schema-select"
                          value={selectedSchema}
                          onChange={(e) => onUpdateActiveSchema(activeTab.id, e.target.value)}
                        >
                          {schema.schemas.map((s) => (
                            <option key={s.name} value={s.name}>
                              {s.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}

                    <select
                      className="dg-quiet-select"
                      title="Max rows returned"
                      value={activeTab.limit}
                      onChange={(e) => onUpdateLimit(activeTab.id, Number(e.target.value))}
                    >
                      {LIMIT_OPTIONS.map((opt) => (
                        <option key={opt} value={opt}>
                          Limit {opt}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="editor-wrap">
                  <SqlEditor
                    key={activeTab.id}
                    tabId={activeTab.id}
                    value={activeTab.sql}
                    theme={theme}
                    schema={schema}
                    connectionLabel={connectionLabel}
                    activeSchema={selectedSchema}
                    onChange={(val) => onUpdateSQL(activeTab.id, val)}
                    onCursorChange={onCursorChange}
                    onErrorCountChange={setSyntaxErrors}
                    onShowObject={onShowObject}
                    runError={
                      activeTab.failedRun && activeTab.error?.position
                        ? { ...activeTab.failedRun, position: activeTab.error.position, message: activeTab.error.message }
                        : null
                    }
                    onRunStatement={(stmt, from, how) => {
                      if (activeTab.running) return;
                      if (how === 'explain') onExplainSQL(activeTab.id, stmt);
                      else onRunSQL(activeTab.id, stmt, from);
                    }}
                  />
                  {syntaxErrors > 0 && (
                    <div
                      className="dg-inspection-badge"
                      title={`${syntaxErrors} syntax issue${syntaxErrors > 1 ? 's' : ''} detected`}
                    >
                      <AlertCircleIcon size={11} />
                      <span>{syntaxErrors}</span>
                    </div>
                  )}
                </div>
              </section>
            </div>
          </Panel>

          <PanelResizeHandle className="resize-handle-v" />

          <Panel defaultSize={60} minSize={20}>
            <div className="island-panel" style={{ display: 'flex', flexDirection: 'column' }}>
              {activeTab.results.length > 0 && (
                <div className="result-tabs" role="tablist" aria-label="Results" ref={resultTabsRef}>
                  {activeTab.results.map((r, i) => {
                    const isActive = i === activeTab.activeResult;
                    return (
                      <div
                        key={i}
                        role="tab"
                        tabIndex={0}
                        aria-selected={isActive}
                        className={`tab-item${isActive ? ' active' : ''}`}
                        title={r.sql.slice(0, 500)}
                        onClick={() => onSelectResult(activeTab.id, i)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && e.target === e.currentTarget) onSelectResult(activeTab.id, i);
                        }}
                      >
                        <span>{r.title}</span>
                        <button
                          type="button"
                          className={`result-pin${r.pinned ? ' on' : ''}`}
                          aria-pressed={r.pinned ?? false}
                          aria-label={r.pinned ? `Unpin ${r.title}` : `Pin ${r.title}`}
                          title={r.pinned ? 'Unpin: the next run replaces it' : 'Pin: keep this result on the next run'}
                          disabled={activeTab.running}
                          onClick={(e) => {
                            e.stopPropagation();
                            onPinResult(activeTab.id, i, !r.pinned);
                          }}
                        >
                          <PinIcon size={11} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
              <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
                {renderResultsGrid()}
              </div>
            </div>
          </Panel>
        </PanelGroup>
      )}

      {menu && <ContextMenu menu={menu} onClose={closeMenu} />}

      {showHistory && (
        <div className="modal-backdrop" onClick={() => setShowHistory(false)}>
          <div
            className="modal-card"
            style={{ maxWidth: 740, maxHeight: '82vh' }}
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
          >
            <div className="modal-header">
              <span>Query History ({history.length}, in-memory)</span>
              <button
                type="button"
                className="btn btn-icon btn-ghost"
                onClick={() => setShowHistory(false)}
                aria-label="Close history"
              >
                <CloseIcon size={12} />
              </button>
            </div>
            <div style={{ padding: '8px 12px', borderBottom: '1px solid var(--border-subtle)', display: 'flex', gap: 8 }}>
              <input
                type="text"
                className="input"
                placeholder="Filter executed SQL…"
                value={histFilter}
                onChange={(e) => setHistFilter(e.target.value)}
              />
              <button
                type="button"
                className="btn btn-danger"
                onClick={onClearHistory}
                disabled={history.length === 0}
              >
                Clear
              </button>
            </div>
            <div className="history-list">
              {history
                .filter((h) => !histFilter.trim() || h.sql.toLowerCase().includes(histFilter.trim().toLowerCase()))
                .map((h) => (
                  <div key={h.id} className="history-item">
                    <div className="history-meta status-mono">
                      <span className={`history-status ${h.status}`}>{h.status.toUpperCase()}</span>
                      <span>{new Date(h.executedAt).toLocaleTimeString()}</span>
                      <span>{h.durationMs.toFixed(1)} ms</span>
                      {h.rowCount !== null && <span>{h.rowCount} rows</span>}
                      <div style={{ marginLeft: 'auto', display: 'flex', gap: 4 }}>
                        <button
                          type="button"
                          className="btn"
                          style={{ height: 20, padding: '0 6px', fontSize: 11 }}
                          onClick={() => takeFromHistory(h.sql, false)}
                        >
                          Load
                        </button>
                        <button
                          type="button"
                          className="btn btn-execute"
                          style={{ height: 20, padding: '0 6px', fontSize: 11 }}
                          onClick={() => takeFromHistory(h.sql, true)}
                        >
                          Run
                        </button>
                        <button
                          type="button"
                          className="btn btn-icon"
                          style={{ width: 22, height: 20 }}
                          title="Copy SQL"
                          onClick={() => void writeClipboard(h.sql).catch(() => {})}
                        >
                          <CopyIcon size={10} />
                        </button>
                      </div>
                    </div>
                    <pre className="history-sql">{h.sql}</pre>
                    {h.errorMessage && <div className="history-err">{h.errorMessage}</div>}
                  </div>
                ))}
              {history.length === 0 && (
                <div className="results-empty">No queries executed in this session yet.</div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
