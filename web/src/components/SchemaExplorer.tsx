import { useEffect, useMemo, useRef, useState } from 'react';
import { quoteIdent } from '../api';
import type { ColumnInfo, SchemaInfo, SchemaResponse, TableInfo } from '../types';
import {
  ChevronDownIcon,
  ChevronRightIcon,
  ConsoleIcon,
  CopyIcon,
  DatabaseIcon,
  IndexIcon,
  KeyIcon,
  PlayIcon,
  PlusIcon,
  RefreshIcon,
  SchemaIcon,
  SearchIcon,
  TableIcon,
  TypeArrayIcon,
  TypeBinaryIcon,
  TypeBoolIcon,
  TypeDateIcon,
  TypeJsonIcon,
  TypeNumericIcon,
  TypeTextIcon,
  TypeUuidIcon,
  ViewIcon,
} from './Icons';

interface SchemaExplorerProps {
  schema: SchemaResponse | null;
  loading: boolean;
  error: string | null;
  includeSystem: boolean;
  onToggleSystem: (include: boolean) => void;
  onRefresh: () => void;
  onOpenTable: (schemaName: string, tableName: string) => void;
  onOpenCustomSQL: (title: string, sql: string, autoRun: boolean) => void;
  onViewDDL?: (schemaName: string, tableName: string) => void;
}

interface ContextMenuState {
  x: number;
  y: number;
  schemaName: string;
  table: TableInfo;
}

function formatRowsCount(n: number | null): string {
  if (n === null) return '';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function isViewKind(kind: TableInfo['kind']): boolean {
  return kind === 'view' || kind === 'matview';
}

function renderColumnTypeIcon(col: ColumnInfo) {
  if (col.isPrimaryKey) {
    return (
      <span className="tree-icon pk" title="Primary Key">
        <KeyIcon />
      </span>
    );
  }
  const t = col.type.toLowerCase();
  if (t.endsWith('[]') || t.startsWith('_') || t.includes('array')) {
    return (
      <span className="tree-icon t-array">
        <TypeArrayIcon />
      </span>
    );
  }
  if (t.includes('json')) {
    return (
      <span className="tree-icon t-json">
        <TypeJsonIcon />
      </span>
    );
  }
  if (t.includes('uuid')) {
    return (
      <span className="tree-icon t-uuid">
        <TypeUuidIcon />
      </span>
    );
  }
  if (t.includes('bool')) {
    return (
      <span className="tree-icon t-bool">
        <TypeBoolIcon />
      </span>
    );
  }
  if (t.includes('timestamp') || t.includes('date') || t.includes('time') || t.includes('interval')) {
    return (
      <span className="tree-icon t-date">
        <TypeDateIcon />
      </span>
    );
  }
  if (t.includes('bytea') || t.startsWith('bit')) {
    return (
      <span className="tree-icon t-binary">
        <TypeBinaryIcon />
      </span>
    );
  }
  if (
    t.includes('int') ||
    t.includes('serial') ||
    t.includes('numeric') ||
    t.includes('decimal') ||
    t.includes('float') ||
    t.includes('double') ||
    t.includes('real') ||
    t.includes('money') ||
    t === 'oid'
  ) {
    return (
      <span className="tree-icon t-num">
        <TypeNumericIcon />
      </span>
    );
  }
  return (
    <span className="tree-icon t-text">
      <TypeTextIcon />
    </span>
  );
}

function buildSelectColumnsSQL(schemaName: string, table: TableInfo): string {
  const qualified = `${quoteIdent(schemaName)}.${quoteIdent(table.name)}`;
  if (table.columns.length === 0) {
    return `SELECT * FROM ${qualified} LIMIT 500;`;
  }
  const cols = table.columns.map((c) => `  ${quoteIdent(c.name)}`).join(',\n');
  return `SELECT\n${cols}\nFROM ${qualified}\nLIMIT 500;`;
}

function buildInsertTemplateSQL(schemaName: string, table: TableInfo): string {
  const qualified = `${quoteIdent(schemaName)}.${quoteIdent(table.name)}`;
  const cols = table.columns.filter((c) => c.default === null);
  const targetCols = cols.length > 0 ? cols : table.columns;
  const colNames = targetCols.map((c) => quoteIdent(c.name)).join(', ');
  const placeholders = targetCols.map((c) => (c.nullable ? 'NULL' : `/* ${c.name}: ${c.type} */`)).join(', ');
  return `INSERT INTO ${qualified} (${colNames})\nVALUES (${placeholders});`;
}

function buildWhereTemplate(table: TableInfo): string {
  if (table.primaryKey.length > 0) {
    return table.primaryKey.map((pk) => `${quoteIdent(pk)} = /* ${pk} */`).join(' AND ');
  }
  return '/* condition */';
}

function buildUpdateTemplateSQL(schemaName: string, table: TableInfo): string {
  const qualified = `${quoteIdent(schemaName)}.${quoteIdent(table.name)}`;
  const pkSet = new Set(table.primaryKey);
  const nonPK = table.columns.filter((c) => !pkSet.has(c.name));
  const targetCols = nonPK.length > 0 ? nonPK : table.columns;
  const sets = targetCols
    .map((c) => `  ${quoteIdent(c.name)} = /* ${c.type} */`)
    .join(',\n');
  return `UPDATE ${qualified}\nSET\n${sets}\nWHERE ${buildWhereTemplate(table)};`;
}

function buildDeleteTemplateSQL(schemaName: string, table: TableInfo): string {
  const qualified = `${quoteIdent(schemaName)}.${quoteIdent(table.name)}`;
  return `DELETE FROM ${qualified}\nWHERE ${buildWhereTemplate(table)};`;
}

export function SchemaExplorer({
  schema,
  loading,
  error,
  includeSystem,
  onToggleSystem,
  onRefresh,
  onOpenTable,
  onOpenCustomSQL,
  onViewDDL,
}: SchemaExplorerProps) {
  const [filter, setFilter] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(['db']));
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);
  const ctxMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!schema) return;
    setExpanded((prev) => {
      if (prev.size > 1) return prev;
      const next = new Set(prev);
      next.add('db');
      const publicSchema = schema.schemas.find((s) => s.name === 'public');
      const defaultSchema = publicSchema ?? schema.schemas.find((s) => !s.isSystem) ?? schema.schemas[0];
      if (defaultSchema) {
        next.add(`s:${defaultSchema.name}`);
      }
      return next;
    });
  }, [schema]);

  // Dismiss context menu on Escape or outside click.
  useEffect(() => {
    if (!ctxMenu) return;
    const onDocDown = (e: MouseEvent) => {
      if (ctxMenuRef.current && !ctxMenuRef.current.contains(e.target as Node)) {
        setCtxMenu(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCtxMenu(null);
    };
    const onResize = () => setCtxMenu(null);
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
    };
  }, [ctxMenu]);

  const toggleKey = (key: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleTable = (tKey: string, cKey: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(tKey)) {
        next.delete(tKey);
      } else {
        next.add(tKey);
        next.add(cKey);
      }
      return next;
    });
  };

  const handleTableContextMenu = (
    e: React.MouseEvent,
    schemaName: string,
    table: TableInfo,
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const menuW = 236;
    const menuH = table.kind === 'table' ? 264 : 168;
    const x = Math.min(Math.max(8, e.clientX), window.innerWidth - menuW - 8);
    const y = Math.min(Math.max(8, e.clientY), window.innerHeight - menuH - 8);
    setCtxMenu({ x, y, schemaName, table });
  };

  const needle = filter.trim().toLowerCase();

  const filteredSchemas: SchemaInfo[] = useMemo(() => {
    if (!schema) return [];
    if (!needle) return schema.schemas;
    const out: SchemaInfo[] = [];
    for (const sc of schema.schemas) {
      const schemaMatch = sc.name.toLowerCase().includes(needle);
      const tables = sc.tables.filter((t) => {
        if (schemaMatch || t.name.toLowerCase().includes(needle)) return true;
        return t.columns.some((c) => c.name.toLowerCase().includes(needle));
      });
      if (schemaMatch || tables.length > 0) {
        out.push({ ...sc, tables });
      }
    }
    return out;
  }, [schema, needle]);

  const isOpen = (key: string, forceWhenFiltering = false) =>
    (needle.length > 0 && forceWhenFiltering) || expanded.has(key);

  const handleCopyQuotedName = async (schemaName: string, tableName: string) => {
    const qualified = `${quoteIdent(schemaName)}.${quoteIdent(tableName)}`;
    try {
      await navigator.clipboard.writeText(qualified);
    } catch {
      // Ignore clipboard failures in restricted iframes.
    }
    setCtxMenu(null);
  };

  return (
    <aside className="explorer" aria-label="Database Explorer">
      <div className="explorer-header">
        <span>Database</span>
        <button
          type="button"
          className="btn btn-icon btn-ghost"
          onClick={onRefresh}
          title="Refresh schema"
          disabled={loading}
        >
          <RefreshIcon size={13} />
        </button>
      </div>

      <div className="explorer-controls">
        <div className="search-box">
          <SearchIcon size={12} />
          <input
            type="text"
            className="input"
            placeholder="Filter tables or columns…"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </div>
        <label className="system-toggle">
          <input
            type="checkbox"
            checked={includeSystem}
            onChange={(e) => onToggleSystem(e.target.checked)}
          />
          <span>System schemas</span>
        </label>
      </div>

      <div className="explorer-tree">
        {error && <div className="explorer-error">{error}</div>}
        {!schema && loading && <div className="explorer-message">Loading schema…</div>}
        {!schema && !loading && !error && (
          <div className="explorer-message">No schema metadata available.</div>
        )}

        {schema && (
          <div>
            <div
              className="tree-row tree-row-db"
              onClick={() => toggleKey('db')}
              title={`Database: ${schema.database} (PostgreSQL ${schema.serverVersion})`}
            >
              <button
                type="button"
                className="chevron-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  toggleKey('db');
                }}
              >
                {isOpen('db', true) ? <ChevronDownIcon /> : <ChevronRightIcon />}
              </button>
              <span className="tree-icon db">
                <DatabaseIcon />
              </span>
              <span className="tree-label">{schema.database}</span>
              <span className="tree-meta">pg {schema.serverVersion}</span>
            </div>

            {isOpen('db', true) && (
              <div className="tree-children-db">
                {filteredSchemas.length === 0 && (
                  <div className="explorer-message">No matching objects.</div>
                )}
                {filteredSchemas.map((sc) => {
                  const sKey = `s:${sc.name}`;
                  const sOpen = isOpen(sKey, true);
                  return (
                    <div key={sc.name}>
                      <div
                        className="tree-row tree-row-schema"
                        onClick={() => toggleKey(sKey)}
                        title={`Schema: ${sc.name}`}
                      >
                        <button
                          type="button"
                          className="chevron-btn"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleKey(sKey);
                          }}
                        >
                          {sOpen ? <ChevronDownIcon /> : <ChevronRightIcon />}
                        </button>
                        <span className="tree-icon schema">
                          <SchemaIcon />
                        </span>
                        <span className="tree-label">{sc.name}</span>
                        <span className="tree-meta">{sc.tables.length}</span>
                      </div>

                      {sOpen && (
                        <div className="tree-children-schema">
                          {sc.tables.map((tbl) => {
                            const tKey = `t:${sc.name}.${tbl.name}`;
                            const colMatch =
                              needle.length > 0 &&
                              !tbl.name.toLowerCase().includes(needle) &&
                              tbl.columns.some((c) => c.name.toLowerCase().includes(needle));
                            const tOpen = isOpen(tKey, colMatch);
                            const cKey = `c:${sc.name}.${tbl.name}`;
                            const iKey = `i:${sc.name}.${tbl.name}`;
                            const estLabel = formatRowsCount(tbl.estimatedRows);

                            return (
                              <div key={tKey}>
                                <div
                                  className="tree-row tree-row-table"
                                  onClick={() => onOpenTable(sc.name, tbl.name)}
                                  onContextMenu={(e) => handleTableContextMenu(e, sc.name, tbl)}
                                  title={`Click to query "${sc.name}"."${tbl.name}" (${tbl.kind}) — Right-click for actions`}
                                >
                                  <button
                                    type="button"
                                    className="chevron-btn"
                                    aria-label={`Toggle ${tbl.name}`}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      toggleTable(tKey, cKey);
                                    }}
                                  >
                                    {tOpen ? <ChevronDownIcon /> : <ChevronRightIcon />}
                                  </button>
                                  <span
                                    className={`tree-icon ${isViewKind(tbl.kind) ? 'view' : 'table'}`}
                                  >
                                    {isViewKind(tbl.kind) ? <ViewIcon /> : <TableIcon />}
                                  </span>
                                  <span className="tree-label">{tbl.name}</span>
                                  {estLabel && (
                                    <span className="tree-meta tree-row-est">~{estLabel}</span>
                                  )}
                                  <button
                                    type="button"
                                    className="tree-hover-action"
                                    title="Open Data (LIMIT 500)"
                                    aria-label={`Open ${tbl.name}`}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onOpenTable(sc.name, tbl.name);
                                    }}
                                  >
                                    <PlayIcon size={9} />
                                  </button>
                                </div>

                                {tOpen && (
                                  <div className="tree-children-table">
                                    <div
                                      className="tree-row tree-row-section"
                                      onClick={() => toggleKey(cKey)}
                                    >
                                      <button
                                        type="button"
                                        className="chevron-btn"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          toggleKey(cKey);
                                        }}
                                      >
                                        {isOpen(cKey, colMatch) ? (
                                          <ChevronDownIcon />
                                        ) : (
                                          <ChevronRightIcon />
                                        )}
                                      </button>
                                      <span className="tree-label">
                                        Columns ({tbl.columns.length})
                                      </span>
                                    </div>

                                    {isOpen(cKey, colMatch) && (
                                      <div className="tree-children-section">
                                        {tbl.columns.map((col) => (
                                          <div
                                            key={`${cKey}.${col.name}`}
                                            className="tree-row tree-row-leaf"
                                            title={`${col.name}: ${col.type}${col.nullable ? ' NULL' : ' NOT NULL'}${col.default ? ` DEFAULT ${col.default}` : ''}`}
                                          >
                                            {renderColumnTypeIcon(col)}
                                            <span className="tree-label">{col.name}</span>
                                            {col.isPrimaryKey && (
                                              <span className="badge-pk">PK</span>
                                            )}
                                            {!col.nullable && !col.isPrimaryKey && (
                                              <span className="badge-nn" title="NOT NULL">
                                                NN
                                              </span>
                                            )}
                                            <span className="tree-meta">{col.type}</span>
                                          </div>
                                        ))}
                                      </div>
                                    )}

                                    {tbl.indexes.length > 0 && (
                                      <>
                                        <div
                                          className="tree-row tree-row-section"
                                          onClick={() => toggleKey(iKey)}
                                        >
                                          <button
                                            type="button"
                                            className="chevron-btn"
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              toggleKey(iKey);
                                            }}
                                          >
                                            {isOpen(iKey) ? (
                                              <ChevronDownIcon />
                                            ) : (
                                              <ChevronRightIcon />
                                            )}
                                          </button>
                                          <span className="tree-label">
                                            Indexes ({tbl.indexes.length})
                                          </span>
                                        </div>

                                        {isOpen(iKey) && (
                                          <div className="tree-children-section">
                                            {tbl.indexes.map((idx) => (
                                              <div
                                                key={`${iKey}.${idx.name}`}
                                                className="tree-row tree-row-leaf"
                                                title={idx.definition}
                                              >
                                                <span
                                                  className={`tree-icon ${idx.primary ? 'pk' : ''}`}
                                                >
                                                  <IndexIcon />
                                                </span>
                                                <span className="tree-label">{idx.name}</span>
                                                {idx.primary && (
                                                  <span className="badge-pk">PK</span>
                                                )}
                                                {!idx.primary && idx.unique && (
                                                  <span className="badge-uniq">U</span>
                                                )}
                                                <span className="tree-meta">
                                                  {idx.method}({idx.columns.join(', ')})
                                                </span>
                                              </div>
                                            ))}
                                          </div>
                                        )}
                                      </>
                                    )}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {ctxMenu && (
        <div
          ref={ctxMenuRef}
          className="context-menu"
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
          role="menu"
        >
          <div className="context-menu-header">
            {ctxMenu.schemaName}.{ctxMenu.table.name}
          </div>
          <button
            type="button"
            className="context-menu-item"
            onClick={() => {
              onOpenTable(ctxMenu.schemaName, ctxMenu.table.name);
              setCtxMenu(null);
            }}
          >
            <PlayIcon size={11} />
            <span>Open Data (LIMIT 500)</span>
          </button>
          <button
            type="button"
            className="context-menu-item"
            onClick={() => {
              const sql = buildSelectColumnsSQL(ctxMenu.schemaName, ctxMenu.table);
              onOpenCustomSQL(ctxMenu.table.name, sql, true);
              setCtxMenu(null);
            }}
          >
            <ConsoleIcon size={12} />
            <span>New Console: SELECT columns</span>
          </button>
          {ctxMenu.table.kind === 'table' && (
            <>
              <button
                type="button"
                className="context-menu-item"
                onClick={() => {
                  const sql = buildInsertTemplateSQL(ctxMenu.schemaName, ctxMenu.table);
                  onOpenCustomSQL(`INSERT ${ctxMenu.table.name}`, sql, false);
                  setCtxMenu(null);
                }}
              >
                <PlusIcon size={12} />
                <span>New Console: INSERT template</span>
              </button>
              <button
                type="button"
                className="context-menu-item"
                onClick={() => {
                  const sql = buildUpdateTemplateSQL(ctxMenu.schemaName, ctxMenu.table);
                  onOpenCustomSQL(`UPDATE ${ctxMenu.table.name}`, sql, false);
                  setCtxMenu(null);
                }}
              >
                <ConsoleIcon size={12} />
                <span>New Console: UPDATE template</span>
              </button>
              <button
                type="button"
                className="context-menu-item"
                onClick={() => {
                  const sql = buildDeleteTemplateSQL(ctxMenu.schemaName, ctxMenu.table);
                  onOpenCustomSQL(`DELETE ${ctxMenu.table.name}`, sql, false);
                  setCtxMenu(null);
                }}
              >
                <ConsoleIcon size={12} />
                <span>New Console: DELETE template</span>
              </button>
            </>
          )}
          <div className="context-menu-divider" />
          {onViewDDL && (
            <button
              type="button"
              className="context-menu-item"
              onClick={() => {
                onViewDDL(ctxMenu.schemaName, ctxMenu.table.name);
                setCtxMenu(null);
              }}
            >
              <ConsoleIcon size={12} />
              <span>
                {ctxMenu.table.kind === 'table' ? 'View DDL (CREATE TABLE)' : 'View DDL'}
              </span>
            </button>
          )}
          <button
            type="button"
            className="context-menu-item"
            onClick={() => void handleCopyQuotedName(ctxMenu.schemaName, ctxMenu.table.name)}
          >
            <CopyIcon size={12} />
            <span>Copy Quoted Name</span>
          </button>
        </div>
      )}
    </aside>
  );
}
