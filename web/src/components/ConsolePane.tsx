import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels';
import type { ConsoleTab, SchemaResponse, ThemeMode } from '../types';
import {
  CloseIcon,
  ConsoleIcon,
  DatabaseIcon,
  FormatSqlIcon,
  PlayIcon,
  PlusIcon,
  StopIcon,
  TableIcon,
} from './Icons';
import { ResultsGrid } from './ResultsGrid';
import { SqlEditor, type CursorPosition } from './SqlEditor';
import { countPendingChanges } from '../sqlPreview';
import { formatSQL } from '../sqlFormat';

interface ConsolePaneProps {
  tabs: ConsoleTab[];
  activeTabId: string;
  theme: ThemeMode;
  schema: SchemaResponse | null;
  dbName: string;
  exporting: boolean;
  exportError: string | null;
  onSelectTab: (tabId: string) => void;
  onAddTab: () => void;
  onCloseTab: (tabId: string) => void;
  onUpdateSQL: (tabId: string, sql: string) => void;
  onUpdateLimit: (tabId: string, limit: number) => void;
  onRunSQL: (tabId: string, sql: string) => void;
  onCancelTab: (tabId: string) => void;
  onCursorChange: (pos: CursorPosition) => void;
  onAddRow: (tabId: string) => void;
  onToggleDeleteRow: (tabId: string, rowIndex: number) => void;
  onRemoveInsertRow: (tabId: string, tempId: string) => void;
  onUpdateCell: (tabId: string, rowIndex: number, colName: string, colIndex: number, value: unknown) => void;
  onUpdateInsertCell: (tabId: string, tempId: string, colName: string, value: unknown | undefined) => void;
  onRevertChanges: (tabId: string) => void;
  onApplyChanges: (tabId: string) => void;
  onDismissMutateError: (tabId: string) => void;
  onDismissApplyNotice: (tabId: string) => void;
  onDismissExportError: () => void;
  onFullExport: (tabId: string, format: 'csv' | 'json') => void;
  onOpenCustomSQL: (title: string, sql: string, autoRun: boolean) => void;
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
  dbName,
  exporting,
  exportError,
  onSelectTab,
  onAddTab,
  onCloseTab,
  onUpdateSQL,
  onUpdateLimit,
  onRunSQL,
  onCancelTab,
  onCursorChange,
  onAddRow,
  onToggleDeleteRow,
  onRemoveInsertRow,
  onUpdateCell,
  onUpdateInsertCell,
  onRevertChanges,
  onApplyChanges,
  onDismissMutateError,
  onDismissApplyNotice,
  onDismissExportError,
  onFullExport,
  onOpenCustomSQL,
}: ConsolePaneProps) {
  const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0];

  const handleRunButton = () => {
    if (!activeTab || activeTab.running) return;
    const editorHost = document.querySelector(`[data-tab-editor="${activeTab.id}"]`);
    if (editorHost) {
      editorHost.dispatchEvent(new Event('ccdb-run-active'));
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

  return (
    <PanelGroup direction="vertical" style={{ height: '100%', width: '100%' }}>
      <Panel defaultSize={40} minSize={18}>
        <div className="island-panel">
          <section className="console-pane" aria-label="SQL Console">
            <div className="tab-bar" role="tablist">
              {tabs.map((tab) => {
                const isActive = tab.id === activeTab.id;
                const pendingTotal = countPendingChanges(tab.pendingChanges).total;
                const isTableTab = Boolean(tab.sourceTablePreview);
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
                        onCloseTab(tab.id);
                      }
                    }}
                    title={`${tab.title} (middle-click to close)`}
                  >
                    {tab.running ? (
                      <span className="spinner" />
                    ) : isTableTab ? (
                      <span className="tab-icon-table">
                        <TableIcon size={12} />
                      </span>
                    ) : (
                      <span className="tab-icon-console">
                        <ConsoleIcon size={12} />
                      </span>
                    )}
                    <span>{tab.title}</span>
                    {pendingTotal > 0 && (
                      <span className="tab-dirty-dot" title={`${pendingTotal} pending change(s)`} />
                    )}
                    <button
                      type="button"
                      className="tab-close"
                      aria-label={`Close ${tab.title}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onCloseTab(tab.id);
                      }}
                    >
                      <CloseIcon size={10} />
                    </button>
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

            <div className="editor-toolbar">
              <div className="editor-toolbar-left">
                <button
                  type="button"
                  className="btn btn-execute"
                  onClick={handleRunButton}
                  disabled={activeTab.running || !activeTab.sql.trim()}
                  title="Execute selection or statement at cursor (Ctrl+Enter / Cmd+Enter)"
                >
                  <PlayIcon size={10} />
                  <span>Execute</span>
                </button>

                {activeTab.running && (
                  <button
                    type="button"
                    className="btn btn-danger"
                    onClick={() => onCancelTab(activeTab.id)}
                    disabled={activeTab.cancelling}
                    title="Cancel running query"
                  >
                    <StopIcon size={10} />
                    <span>{activeTab.cancelling ? 'Stopping…' : 'Stop'}</span>
                  </button>
                )}

                <span className="toolbar-sep" />

                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={handleFormatSQL}
                  disabled={!activeTab.sql.trim()}
                  title="Format SQL keywords and clauses"
                >
                  <FormatSqlIcon size={12} />
                  <span>Format SQL</span>
                </button>

                {activeTab.running ? (
                  <span className="running-timer">
                    <span className="spinner" />
                    <span>{formatElapsed(activeTab.elapsedMs)}</span>
                  </span>
                ) : (
                  <span className="shortcut-hint">Ctrl+Enter</span>
                )}
              </div>

              <div className="editor-toolbar-right">
                {dbName && (
                  <span className="db-context-chip" title={`Active database: ${dbName}`}>
                    <DatabaseIcon size={11} />
                    <span>{dbName}</span>
                  </span>
                )}
                <label
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    fontSize: 11,
                    color: 'var(--text-secondary)',
                  }}
                >
                  <span>Limit</span>
                  <select
                    className="limit-select"
                    value={activeTab.limit}
                    onChange={(e) => onUpdateLimit(activeTab.id, Number(e.target.value))}
                  >
                    {LIMIT_OPTIONS.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </div>

            <SqlEditor
              key={activeTab.id}
              tabId={activeTab.id}
              value={activeTab.sql}
              theme={theme}
              schema={schema}
              onChange={(val) => onUpdateSQL(activeTab.id, val)}
              onCursorChange={onCursorChange}
              onRunStatement={(stmt) => {
                if (!activeTab.running) {
                  onRunSQL(activeTab.id, stmt);
                }
              }}
            />
          </section>
        </div>
      </Panel>

      <PanelResizeHandle className="resize-handle-v" />

      <Panel defaultSize={60} minSize={20}>
        <div className="island-panel">
          <ResultsGrid
            key={activeTab.id}
            running={activeTab.running}
            elapsedMs={activeTab.elapsedMs}
            result={activeTab.result}
            error={activeTab.error}
            pendingChanges={activeTab.pendingChanges}
            applying={activeTab.applying}
            mutateError={activeTab.mutateError}
            applyNotice={activeTab.applyNotice}
            exporting={exporting}
            exportError={exportError}
            canFullExport={canFullExport}
            onAddRow={() => onAddRow(activeTab.id)}
            onToggleDeleteRow={(rowIndex) => onToggleDeleteRow(activeTab.id, rowIndex)}
            onRemoveInsertRow={(tempId) => onRemoveInsertRow(activeTab.id, tempId)}
            onUpdateCell={(rowIndex, colName, colIndex, value) =>
              onUpdateCell(activeTab.id, rowIndex, colName, colIndex, value)
            }
            onUpdateInsertCell={(tempId, colName, value) =>
              onUpdateInsertCell(activeTab.id, tempId, colName, value)
            }
            onRevertChanges={() => onRevertChanges(activeTab.id)}
            onApplyChanges={() => onApplyChanges(activeTab.id)}
            onDismissMutateError={() => onDismissMutateError(activeTab.id)}
            onDismissApplyNotice={() => onDismissApplyNotice(activeTab.id)}
            onDismissExportError={onDismissExportError}
            onFullExport={(format) => onFullExport(activeTab.id, format)}
            onOpenCustomSQL={onOpenCustomSQL}
          />
        </div>
      </Panel>
    </PanelGroup>
  );
}
