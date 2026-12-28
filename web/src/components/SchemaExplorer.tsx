import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { buildJdbcUrl } from '../api';
import { writeClipboard } from '../clipboard';
import { isToggleClick } from '../treeClick';
import type { SqlObject } from '../sqlObjects';
import { ident, qualified, quoted, type ObjectRef } from '../tableSql';
import type { StructureChange } from './StructureDialog';
import { ContextMenu, type MenuItem, type MenuState } from './ContextMenu';
import type {
  ColumnInfo,
  DatabaseInfo,
  DatabaseSchemaState,
  DataSourceConfig,
  RoutineInfo,
  SchemaInfo,
  SchemaResponse,
  TableInfo,
} from '../types';
import {
  ActivityIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ConsoleIcon,
  CopyIcon,
  DatabaseIcon,
  DockSwapIcon,
  DuplicateIcon,
  EditIcon,
  EyeIcon,
  FolderIcon,
  FunctionIcon,
  IndexIcon,
  KeyIcon,
  PlayIcon,
  PlusIcon,
  PostgresLogoIcon,
  RefreshIcon,
  SchemaObjectIcon,
  SearchIcon,
  SequenceIcon,
  SettingsGearIcon,
  TableDataIcon,
  TableIcon,
  TrashIcon,
  TriggerIcon,
  TypeArrayIcon,
  TypeBinaryIcon,
  TypeBoolIcon,
  TypeDateIcon,
  TypeJsonIcon,
  TypeNumericIcon,
  TypeTextIcon,
  TypeUuidIcon,
  UploadIcon,
  DiagramIcon,
  ViewIcon,
} from './Icons';
import { keyHint } from '../keyHint';

interface SchemaExplorerProps {
  /** The connected database's schema. */
  schema: SchemaResponse | null;
  /** The server's other databases that were opened, by name. */
  otherSchemas: Record<string, DatabaseSchemaState>;
  /** The database of the tab in view. */
  currentDatabase: string;
  onLoadDatabase: (database: string) => void;
  dataSources: DataSourceConfig[];
  activeDataSourceId: string;
  hasCopiedDataSource: boolean;
  hostLabel?: string;
  loading: boolean;
  error: string | null;
  includeSystem: boolean;
  dockSide: 'left' | 'right';
  onToggleDockSide: () => void;
  onToggleSystem: (include: boolean) => void;
  onRefresh: () => void;
  onOpenTable: (schemaName: string, tableName: string, database: string) => void;
  onOpenCustomSQL: (title: string, sql: string, autoRun: boolean, database: string) => void;
  onViewDDL?: (schemaName: string, tableName: string, database: string) => void;
  onQuickDoc: (object: SqlObject, database: string) => void;
  /** Opens the dialog that makes, changes, renames or drops something. */
  onChangeStructure: (change: StructureChange, database: string) => void;
  onOpenRoutine: (routine: RoutineInfo, database: string) => void;
  /** Asks for a file and imports it into the table, or into a new one. */
  onImport: (schemaName: string, table: TableInfo | null, database: string) => void;
  /** The diagram of a table and its neighbours, or of the whole schema. */
  onShowDiagram: (schemaName: string, table: string | null, database: string) => void;
  onCompare: (schemaName: string, table: string | null, database: string) => void;
  /** What the connected server does, or the sizes of its tables. */
  onServer: (view: 'activity' | 'tables') => void;
  onNewConsole?: (database?: string) => void;
  onOpenProperties: (dsId?: string) => void;
  onAddDataSource: () => void;
  onActivateDataSource: (ds: DataSourceConfig) => void;
  onCopyDataSource: (dsId: string) => string | null;
  onPasteDataSource: () => string | null;
  onDuplicateDataSource: (dsId: string) => string | null;
  onRemoveDataSource: (dsId: string) => void;
}

interface TableContextMenuState {
  kind: 'table';
  x: number;
  y: number;
  database: string;
  schemaName: string;
  table: TableInfo;
}

interface DSContextMenuState {
  kind: 'ds';
  x: number;
  y: number;
  ds: DataSourceConfig;
}

type ContextMenuState = TableContextMenuState | DSContextMenuState;

/** How SQL names each kind of relation. */
const RELATION_WORDS = {
  table: 'table',
  view: 'view',
  matview: 'materialized view',
  foreign_table: 'foreign table',
} as const;

function isViewKind(kind: TableInfo['kind']): boolean {
  return kind === 'view' || kind === 'matview';
}

function renderColumnTypeIcon(col: ColumnInfo, foreign: boolean) {
  if (col.isPrimaryKey) {
    return (
      <span className="tree-icon pk" title="Primary Key">
        <KeyIcon />
      </span>
    );
  }
  if (foreign) {
    return (
      <span className="tree-icon fk" title="Foreign Key">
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
  const qualified = `${ident(schemaName)}.${ident(table.name)}`;
  if (table.columns.length === 0) {
    return `select * from ${qualified} limit 500;`;
  }
  const cols = table.columns.map((c) => `    ${ident(c.name)}`).join(',\n');
  return `select\n${cols}\nfrom ${qualified}\nlimit 500;`;
}

function buildInsertTemplateSQL(schemaName: string, table: TableInfo): string {
  const qualified = `${ident(schemaName)}.${ident(table.name)}`;
  const cols = table.columns.filter((c) => c.default === null);
  const targetCols = cols.length > 0 ? cols : table.columns;
  const colNames = targetCols.map((c) => ident(c.name)).join(', ');
  const placeholders = targetCols.map((c) => (c.nullable ? 'NULL' : `/* ${c.name}: ${c.type} */`)).join(', ');
  return `insert into ${qualified} (${colNames})\nvalues (${placeholders});`;
}

function buildWhereTemplate(table: TableInfo): string {
  if (table.primaryKey.length > 0) {
    return table.primaryKey.map((pk) => `${ident(pk)} = /* ${pk} */`).join(' and ');
  }
  return '/* condition */';
}

function buildUpdateTemplateSQL(schemaName: string, table: TableInfo): string {
  const qualified = `${ident(schemaName)}.${ident(table.name)}`;
  const pkSet = new Set(table.primaryKey);
  const nonPK = table.columns.filter((c) => !pkSet.has(c.name));
  const targetCols = nonPK.length > 0 ? nonPK : table.columns;
  const sets = targetCols
    .map((c) => `    ${ident(c.name)} = /* ${c.type} */`)
    .join(',\n');
  return `update ${qualified}\nset\n${sets}\nwhere ${buildWhereTemplate(table)};`;
}

function buildDeleteTemplateSQL(schemaName: string, table: TableInfo): string {
  const qualified = `${ident(schemaName)}.${ident(table.name)}`;
  return `delete from ${qualified}\nwhere ${buildWhereTemplate(table)};`;
}

/** Key of a database's node in the tree, or of a node under it. */
function dbKey(database: string, node = ''): string {
  return `db:${JSON.stringify(database)}${node}`;
}

function filterSchemas(schemas: SchemaInfo[], needle: string): SchemaInfo[] {
  if (!needle) return schemas;
  const out: SchemaInfo[] = [];
  for (const sc of schemas) {
    const schemaMatch = sc.name.toLowerCase().includes(needle);
    const tables = sc.tables.filter((t) => {
      if (schemaMatch || t.name.toLowerCase().includes(needle)) return true;
      return t.columns.some((c) => c.name.toLowerCase().includes(needle));
    });
    const sequences = (sc.sequences ?? []).filter(
      (seq) => schemaMatch || seq.name.toLowerCase().includes(needle),
    );
    const named = <T extends { name: string }>(list: T[] | undefined) =>
      (list ?? []).filter((x) => schemaMatch || x.name.toLowerCase().includes(needle));
    const routines = named(sc.routines);
    const types = named(sc.types);
    if (schemaMatch || tables.length + sequences.length + routines.length + types.length > 0) {
      out.push({ ...sc, tables, sequences, routines, types });
    }
  }
  return out;
}

/** The table selected in the tree, or something under it. */
interface SelectedNode {
  database: string;
  schemaName: string;
  table: TableInfo;
  part?: { kind: 'column' | 'key' | 'index'; name: string };
}

interface DatabaseNode {
  info: DatabaseInfo;
  schema: SchemaResponse | null;
  loading: boolean;
  error: string | null;
  schemas: SchemaInfo[]; // those the filter leaves
}

export function SchemaExplorer({
  schema,
  otherSchemas,
  currentDatabase,
  onLoadDatabase,
  dataSources,
  activeDataSourceId,
  hasCopiedDataSource,
  hostLabel = '127.0.0.1',
  loading,
  error,
  includeSystem,
  dockSide,
  onToggleDockSide,
  onToggleSystem,
  onRefresh,
  onOpenTable,
  onOpenCustomSQL,
  onViewDDL,
  onQuickDoc,
  onChangeStructure,
  onOpenRoutine,
  onImport,
  onShowDiagram,
  onCompare,
  onServer,
  onNewConsole,
  onOpenProperties,
  onAddDataSource,
  onActivateDataSource,
  onCopyDataSource,
  onPasteDataSource,
  onDuplicateDataSource,
  onRemoveDataSource,
}: SchemaExplorerProps) {
  const [filter, setFilter] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [selectedDsId, setSelectedDsId] = useState<string>(activeDataSourceId);
  const [selectedNode, setSelectedNode] = useState<SelectedNode | null>(null);
  const [objMenu, setObjMenu] = useState<MenuState | null>(null);
  const closeObjMenu = useCallback(() => setObjMenu(null), []);
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const ctxMenuRef = useRef<HTMLDivElement | null>(null);

  const flashToast = (msg: string) => {
    setToast(msg);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 1800);
  };

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (activeDataSourceId) {
      setSelectedDsId(activeDataSourceId);
      setExpanded((prev) => {
        const next = new Set(prev);
        next.add(`ds:${activeDataSourceId}`);
        return next;
      });
    }
  }, [activeDataSourceId]);

  // A schema just read opens at its public schema's tables; the connected database opens too.
  const seenSchemasRef = useRef(new WeakSet<SchemaResponse>());
  useEffect(() => {
    const loaded = [schema, ...Object.values(otherSchemas).map((o) => o.schema)];
    const fresh = loaded.filter((s): s is SchemaResponse => s !== null && !seenSchemasRef.current.has(s));
    if (fresh.length === 0) return;
    for (const s of fresh) seenSchemasRef.current.add(s);
    setExpanded((prev) => {
      const next = new Set(prev);
      for (const s of fresh) {
        if (s === schema) {
          if (activeDataSourceId) next.add(`ds:${activeDataSourceId}`);
          next.add(dbKey(s.database));
        }
        const defaultSchema =
          s.schemas.find((x) => x.name === 'public') ?? s.schemas.find((x) => !x.isSystem) ?? s.schemas[0];
        if (defaultSchema) {
          next.add(dbKey(s.database, `s:${defaultSchema.name}`));
          next.add(dbKey(s.database, `f:tables:${defaultSchema.name}`));
        }
      }
      return next;
    });
  }, [schema, otherSchemas, activeDataSourceId]);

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

  const toggleTableExpand = (tKey: string, cKey: string) => {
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
    database: string,
    schemaName: string,
    table: TableInfo,
  ) => {
    e.preventDefault();
    e.stopPropagation();
    setSelectedNode({ database, schemaName, table });
    const menuW = 240;
    const menuH = table.kind === 'table' ? 446 : 300;
    const x = Math.min(Math.max(8, e.clientX), window.innerWidth - menuW - 8);
    const y = Math.min(Math.max(8, e.clientY), window.innerHeight - menuH - 8);
    setCtxMenu({ kind: 'table', x, y, database, schemaName, table });
  };

  const handleDSContextMenu = (e: React.MouseEvent, ds: DataSourceConfig) => {
    e.preventDefault();
    e.stopPropagation();
    setSelectedDsId(ds.id);
    setSelectedNode(null);
    const menuW = 236;
    const menuH = 290;
    const x = Math.min(Math.max(8, e.clientX), window.innerWidth - menuW - 8);
    const y = Math.min(Math.max(8, e.clientY), window.innerHeight - menuH - 8);
    setCtxMenu({ kind: 'ds', x, y, ds });
  };

  const handleExplorerKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    const tag = (e.target as HTMLElement).tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    const targetDsId = selectedDsId || activeDataSourceId;

    if (selectedNode) {
      const { database, schemaName, table, part } = selectedNode;
      let handled = true;
      if (e.key === 'F4') onOpenTable(schemaName, table.name, database);
      else if (mod && key === 'b') onViewDDL?.(schemaName, table.name, database);
      else if (e.ctrlKey && !e.altKey && key === 'q') {
        onQuickDoc({ schemaName, table, column: part?.kind === 'column' ? part.name : undefined }, database);
      } else if (mod && key === 'c' && !window.getSelection()?.toString()) copyText(part?.name ?? table.name);
      else handled = false;
      if (handled) {
        e.preventDefault();
        return;
      }
    }

    if (mod && key === 'c' && !selectedNode && targetDsId) {
      const selText = window.getSelection()?.toString() ?? '';
      if (!selText) {
        e.preventDefault();
        const copiedName = onCopyDataSource(targetDsId);
        if (copiedName) flashToast(`Copied '${copiedName}'`);
      }
      return;
    }

    if (mod && key === 'v' && hasCopiedDataSource) {
      e.preventDefault();
      const createdName = onPasteDataSource();
      if (createdName) flashToast(`Created '${createdName}'`);
      return;
    }

    if (mod && key === 'd' && !selectedNode && targetDsId) {
      e.preventDefault();
      const createdName = onDuplicateDataSource(targetDsId);
      if (createdName) flashToast(`Created '${createdName}'`);
      return;
    }

    if ((e.shiftKey || e.altKey) && e.key === 'Enter' && targetDsId) {
      e.preventDefault();
      onOpenProperties(targetDsId);
      return;
    }

    if (e.key === 'Delete' && !selectedNode && targetDsId && dataSources.length > 1) {
      e.preventDefault();
      onRemoveDataSource(targetDsId);
    }
  };

  const needle = filter.trim().toLowerCase();

  // The connected database first, then the server's others by name.
  const databaseNodes: DatabaseNode[] = useMemo(() => {
    if (!schema) return [];
    const others = (schema.databases ?? []).filter((d) => d.name !== schema.database);
    const nodes = [{ name: schema.database, connectable: true }, ...others].map((info, i) => {
      const state =
        i === 0
          ? { schema, loading: false, error: null }
          : otherSchemas[info.name] ?? { schema: null, loading: false, error: null };
      return { info, ...state, schemas: filterSchemas(state.schema?.schemas ?? [], needle) };
    });
    if (!needle) return nodes;
    return nodes.filter(
      (n, i) => i === 0 || n.schemas.length > 0 || n.info.name.toLowerCase().includes(needle),
    );
  }, [schema, otherSchemas, needle]);

  const toggleDatabase = (node: DatabaseNode) => {
    if (!node.info.connectable) return;
    // Opening it reads it; one that failed is tried again.
    if (!node.schema && !node.loading && (node.error || !expanded.has(dbKey(node.info.name)))) {
      onLoadDatabase(node.info.name);
      setExpanded((prev) => new Set(prev).add(dbKey(node.info.name)));
      return;
    }
    toggleKey(dbKey(node.info.name));
  };

  const isOpen = (key: string, forceWhenFiltering = false) =>
    (needle.length > 0 && forceWhenFiltering) || expanded.has(key);

  const copyText = (text: string, what = `'${text}'`) => {
    void writeClipboard(text).catch(() => {});
    flashToast(`Copied ${what}`);
  };

  const copyNameItem = (name: string): MenuItem => ({
    label: 'Copy Name',
    icon: <CopyIcon size={12} />,
    run: () => copyText(name),
  });

  const openObjMenu = (e: React.MouseEvent, title: string, items: (MenuItem | null)[]) => {
    e.preventDefault();
    e.stopPropagation();
    setCtxMenu(null);
    setObjMenu({ x: e.clientX, y: e.clientY, title, items });
  };

  const openPartMenu = (e: React.MouseEvent, node: SelectedNode & Required<Pick<SelectedNode, 'part'>>, definition?: string) => {
    const { database, schemaName, table, part } = node;
    const qualified = `${ident(schemaName)}.${ident(table.name)}`;
    setSelectedNode(node);
    openObjMenu(e, `${table.name}.${part.name}`, [
      {
        label: 'Open Data',
        icon: <TableDataIcon size={12} />,
        shortcut: 'F4',
        run: () => onOpenTable(schemaName, table.name, database),
      },
      {
        label: 'Go to DDL',
        icon: <ConsoleIcon size={12} />,
        shortcut: keyHint('Ctrl+B'),
        run: () => onViewDDL?.(schemaName, table.name, database),
      },
      {
        label: 'Quick Documentation',
        icon: <EyeIcon size={12} />,
        shortcut: keyHint('Ctrl+Q'),
        run: () =>
          onQuickDoc({ schemaName, table, column: part.kind === 'column' ? part.name : undefined }, database),
      },
      ...(part.kind === 'column'
        ? [
            {
              label: 'New Console: SELECT column',
              icon: <ConsoleIcon size={12} />,
              run: () =>
                onOpenCustomSQL(
                  table.name,
                  `select ${ident(part.name)}\nfrom ${qualified}\nlimit 500;`,
                  true,
                  database,
                ),
            },
          ]
        : []),
      null,
      copyNameItem(part.name),
      {
        label: 'Copy Quoted Name',
        icon: <CopyIcon size={12} />,
        run: () => copyText(quoted(part.name)),
      },
      ...(definition
        ? [{ label: 'Copy Definition', icon: <CopyIcon size={12} />, run: () => copyText(definition, 'definition') }]
        : []),
      ...(part.kind === 'column' && isViewKind(table.kind)
        ? []
        : [
            null,
            ...structureItems(
              {
                kind: part.kind === 'key' ? 'constraint' : part.kind,
                schema: schemaName,
                table: table.name,
                name: part.name,
              },
              database,
            ),
          ]),
    ]);
  };

  const structureItems = (ref: ObjectRef, database: string): MenuItem[] => [
    {
      label: 'Rename…',
      icon: <EditIcon size={12} />,
      run: () => onChangeStructure({ kind: 'rename', ref }, database),
    },
    { label: 'Drop…', danger: true, icon: <TrashIcon size={12} />, run: () => onChangeStructure({ kind: 'drop', ref }, database) },
  ];
  const newTableItem = (schemaName: string, database: string): MenuItem => ({
    label: 'New Table…',
    icon: <PlusIcon size={12} />,
    run: () => onChangeStructure({ kind: 'table', schema: schemaName, table: null }, database),
  });

  const importItem = (schemaName: string, table: TableInfo | null, database: string): MenuItem => ({
    label: 'Import from File…',
    icon: <UploadIcon size={12} />,
    run: () => onImport(schemaName, table, database),
  });

  const diagramItem = (schemaName: string, table: string | null, database: string): MenuItem => ({
    label: 'Show Diagram',
    icon: <DiagramIcon size={12} />,
    run: () => onShowDiagram(schemaName, table, database),
  });

  const compareItem = (schemaName: string, table: string | null, database: string): MenuItem => ({
    label: 'Compare With…',
    icon: <DockSwapIcon size={12} />,
    run: () => onCompare(schemaName, table, database),
  });

  /** A folder of the tree with its rows, shown once it is opened. */
  const renderFolder = (key: string, name: string, count: number, rows: () => JSX.Element[], force = false) => (
    <div key={key}>
      <div
        className="tree-row tree-row-section"
        onClick={() => toggleKey(key)}
        onContextMenu={(e) => openFolderMenu(e, name, key)}
      >
        <button type="button" className="chevron-btn" aria-label={`Toggle ${name}`}>
          {isOpen(key, force) ? <ChevronDownIcon size={11} /> : <ChevronRightIcon size={11} />}
        </button>
        <span className="tree-icon folder">
          <FolderIcon size={13} />
        </span>
        <span className="tree-label">{name}</span>
        <span className="tree-count">{count}</span>
      </div>
      {isOpen(key, force) && <div className="tree-children-indent">{rows()}</div>}
    </div>
  );

  const renderRoutine = (db: string, schemaName: string, r: RoutineInfo) => {
    const signature = `${r.name}(${r.arguments})`;
    const hasSource = r.kind !== 'aggregate';
    return (
      <div
        key={r.oid}
        className="tree-row tree-row-leaf"
        title={`${r.kind} ${signature}${r.returns ? ` returns ${r.returns}` : ''}`}
        onDoubleClick={() => hasSource && onOpenRoutine(r, db)}
        onContextMenu={(e) =>
          openObjMenu(e, signature, [
            {
              label: 'Edit Source',
              icon: <ConsoleIcon size={12} />,
              disabled: !hasSource,
              run: () => onOpenRoutine(r, db),
            },
            {
              label: r.kind === 'procedure' ? 'New Console: CALL' : 'New Console: SELECT',
              icon: <PlayIcon size={11} />,
              run: () =>
                onOpenCustomSQL(
                  r.name,
                  `${r.kind === 'procedure' ? 'call' : 'select'} ${qualified(schemaName, r.name)}(${r.arguments ? `/* ${r.arguments} */` : ''});`,
                  false,
                  db,
                ),
            },
            null,
            ...structureItems({ kind: r.kind, schema: schemaName, name: r.name, arguments: r.arguments }, db),
            null,
            copyNameItem(r.name),
          ])
        }
      >
        <span className="tree-icon fn">
          <FunctionIcon size={12} />
        </span>
        <span className="tree-label">{r.name}</span>
        <span className="tree-meta-inline">
          ({r.arguments}){r.returns ? `: ${r.returns}` : ''}
        </span>
      </div>
    );
  };

  const definitionItems = (name: string, definition: string, database: string): MenuItem[] => [
    {
      label: 'Open Definition',
      icon: <ConsoleIcon size={12} />,
      run: () => onOpenCustomSQL(name, definition, false, database),
    },
    { label: 'Copy Definition', icon: <CopyIcon size={12} />, run: () => copyText(definition, 'definition') },
  ];

  const refreshItem: MenuItem = { label: 'Refresh', icon: <RefreshIcon size={12} />, run: onRefresh };
  const newConsoleItem = (database: string): MenuItem => ({
    label: 'New Query Console',
    icon: <ConsoleIcon size={12} />,
    run: () => onNewConsole?.(database),
  });
  const openFolderMenu = (e: React.MouseEvent, name: string, key: string) =>
    openObjMenu(e, name, [
      { label: expanded.has(key) ? 'Collapse' : 'Expand', run: () => toggleKey(key) },
      refreshItem,
    ]);

  const handleCopyQuotedName = async (schemaName: string, tableName: string) => {
    const qualified = `${quoted(schemaName)}.${quoted(tableName)}`;
    try {
      await writeClipboard(qualified);
    } catch {
      // Ignore clipboard failures in restricted iframes.
    }
    setCtxMenu(null);
  };

  const renderTableItem = (db: string, scName: string, tbl: TableInfo) => {
    const tKey = dbKey(db, `t:${scName}.${tbl.name}`);
    const cKey = dbKey(db, `c:${scName}.${tbl.name}`);
    const kKey = dbKey(db, `k:${scName}.${tbl.name}`);
    const iKey = dbKey(db, `i:${scName}.${tbl.name}`);
    const colMatch =
      needle.length > 0 &&
      !tbl.name.toLowerCase().includes(needle) &&
      tbl.columns.some((c) => c.name.toLowerCase().includes(needle));
    const tOpen = isOpen(tKey, colMatch);
    const isSel =
      selectedNode?.database === db && selectedNode.schemaName === scName && selectedNode.table.name === tbl.name;
    const keys = tbl.keys ?? [];
    const triggers = tbl.triggers ?? [];
    const foreign = new Set(keys.filter((k) => k.type === 'foreign').flatMap((k) => k.columns));
    const indexed = new Set(tbl.indexes.filter((i) => !i.primary).flatMap((i) => i.columns));
    /** What a column, key or index row needs to be selected and right-clicked. */
    const partRow = (kind: 'column' | 'key' | 'index', name: string, definition?: string) => {
      const node = { database: db, schemaName: scName, table: tbl, part: { kind, name } };
      const selected = isSel && selectedNode?.part?.kind === kind && selectedNode.part.name === name;
      return {
        className: `tree-row tree-row-leaf${selected ? ' selected-node' : ''}`,
        onClick: () => setSelectedNode(node),
        onContextMenu: (e: React.MouseEvent) => openPartMenu(e, node, definition),
      };
    };

    return (
      <div key={tKey}>
        <div
          className={`tree-row tree-row-table${isSel && !selectedNode?.part ? ' selected-node' : ''}`}
          tabIndex={0}
          onClick={(e) => {
            setSelectedNode({ database: db, schemaName: scName, table: tbl });
            if (isToggleClick(e)) toggleTableExpand(tKey, cKey);
          }}
          onDoubleClick={() => onOpenTable(scName, tbl.name, db)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
              onOpenTable(scName, tbl.name, db);
            } else if (e.key === 'ArrowRight' && !tOpen) {
              toggleTableExpand(tKey, cKey);
            } else if (e.key === 'ArrowLeft' && tOpen) {
              toggleTableExpand(tKey, cKey);
            }
          }}
          onContextMenu={(e) => handleTableContextMenu(e, db, scName, tbl)}
          title={`Click to expand, double-click to open "${scName}"."${tbl.name}"`}
        >
          <button
            type="button"
            className="chevron-btn"
            aria-label={`Toggle ${tbl.name}`}
            onClick={(e) => {
              e.stopPropagation();
              toggleTableExpand(tKey, cKey);
            }}
          >
            {tOpen ? <ChevronDownIcon size={11} /> : <ChevronRightIcon size={11} />}
          </button>
          <span className={`tree-icon ${isViewKind(tbl.kind) ? 'view' : 'table'}`}>
            {isViewKind(tbl.kind) ? <ViewIcon size={13} /> : <TableIcon size={13} />}
          </span>
          <span className="tree-label">{tbl.name}</span>
          {tbl.locked && (
            <span
              className="tree-locked"
              title="Locked by another connection when the tree was read. Column defaults and index definitions are missing until you refresh; Server shows who holds the lock."
            >
              locked
            </span>
          )}
          <button
            type="button"
            className="tree-hover-action"
            title="Open data"
            aria-label={`Open ${tbl.name}`}
            onClick={(e) => {
              e.stopPropagation();
              onOpenTable(scName, tbl.name, db);
            }}
          >
            <TableDataIcon size={13} />
          </button>
        </div>

        {tOpen && (
          <div className="tree-children-indent">
            <div
              className="tree-row tree-row-section"
              onClick={() => toggleKey(cKey)}
              onContextMenu={(e) => openFolderMenu(e, `${tbl.name}: columns`, cKey)}
            >
              <button
                type="button"
                className="chevron-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  toggleKey(cKey);
                }}
              >
                {isOpen(cKey, colMatch) ? <ChevronDownIcon size={11} /> : <ChevronRightIcon size={11} />}
              </button>
              <span className="tree-icon folder">
                <FolderIcon size={13} />
              </span>
              <span className="tree-label">columns</span>
              <span className="tree-count">{tbl.columns.length}</span>
            </div>

            {isOpen(cKey, colMatch) && (
              <div className="tree-children-indent">
                {tbl.columns.map((col) => (
                  <div
                    key={`${cKey}.${col.name}`}
                    {...partRow('column', col.name)}
                    title={`${col.name}: ${col.type}${col.nullable ? ' NULL' : ' NOT NULL'}${col.default ? ` DEFAULT ${col.default}` : ''}`}
                  >
                    {renderColumnTypeIcon(col, foreign.has(col.name))}
                    <span className="tree-label">{col.name}</span>
                    <span className="tree-meta-inline">
                      {col.type}
                      {col.default ? ` = ${col.default}` : ''}
                    </span>
                    {indexed.has(col.name) && (
                      <span className="tree-icon idx" title="Indexed">
                        <IndexIcon size={11} />
                      </span>
                    )}
                    {!col.nullable && !col.isPrimaryKey && (
                      <span className="badge-nn" title="NOT NULL">
                        NN
                      </span>
                    )}
                  </div>
                ))}
              </div>
            )}

            {keys.length > 0 && (
              <>
                <div
                  className="tree-row tree-row-section"
                  onClick={() => toggleKey(kKey)}
                  onContextMenu={(e) => openFolderMenu(e, `${tbl.name}: keys`, kKey)}
                >
                  <button
                    type="button"
                    className="chevron-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleKey(kKey);
                    }}
                  >
                    {isOpen(kKey) ? <ChevronDownIcon size={11} /> : <ChevronRightIcon size={11} />}
                  </button>
                  <span className="tree-icon folder">
                    <FolderIcon size={13} />
                  </span>
                  <span className="tree-label">keys</span>
                  <span className="tree-count">{keys.length}</span>
                </div>

                {isOpen(kKey) && (
                  <div className="tree-children-indent">
                    {keys.map((k) => (
                      <div
                        key={`${kKey}.${k.name}`}
                        {...partRow('key', k.name, k.definition)}
                        title={k.definition}
                      >
                        <span className={`tree-icon ${k.type === 'primary' || k.type === 'unique' ? 'pk' : 'fk'}`}>
                          <KeyIcon size={12} />
                        </span>
                        <span className="tree-label">{k.name}</span>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}

            {tbl.indexes.length > 0 && (
              <>
                <div
                  className="tree-row tree-row-section"
                  onClick={() => toggleKey(iKey)}
                  onContextMenu={(e) => openFolderMenu(e, `${tbl.name}: indexes`, iKey)}
                >
                  <button
                    type="button"
                    className="chevron-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleKey(iKey);
                    }}
                  >
                    {isOpen(iKey) ? <ChevronDownIcon size={11} /> : <ChevronRightIcon size={11} />}
                  </button>
                  <span className="tree-icon folder">
                    <FolderIcon size={13} />
                  </span>
                  <span className="tree-label">indexes</span>
                  <span className="tree-count">{tbl.indexes.length}</span>
                </div>

                {isOpen(iKey) && (
                  <div className="tree-children-indent">
                    {tbl.indexes.map((idx) => (
                      <div
                        key={`${iKey}.${idx.name}`}
                        {...partRow('index', idx.name, idx.definition)}
                        title={idx.definition}
                      >
                        <span className={`tree-icon ${idx.primary ? 'pk' : 'idx'}`}>
                          <IndexIcon size={12} />
                        </span>
                        <span className="tree-label">{idx.name}</span>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}

            {triggers.length > 0 &&
              renderFolder(dbKey(db, `g:${scName}.${tbl.name}`), 'triggers', triggers.length, () =>
                triggers.map((tr) => (
                  <div
                    key={tr.name}
                    className={`tree-row tree-row-leaf${tr.enabled ? '' : ' off'}`}
                    title={`${tr.definition}${tr.enabled ? '' : ' (disabled)'}`}
                    onDoubleClick={() => onOpenCustomSQL(tr.name, tr.definition, false, db)}
                    onContextMenu={(e) =>
                      openObjMenu(e, `${tbl.name}.${tr.name}`, [
                        ...definitionItems(tr.name, tr.definition, db),
                        copyNameItem(tr.name),
                        null,
                        ...structureItems({ kind: 'trigger', schema: scName, table: tbl.name, name: tr.name }, db),
                      ])
                    }
                  >
                    <span className="tree-icon trg">
                      <TriggerIcon size={12} />
                    </span>
                    <span className="tree-label">{tr.name}</span>
                  </div>
                )),
              )}
          </div>
        )}
      </div>
    );
  };

  const renderedSources: DataSourceConfig[] =
    dataSources.length > 0
      ? dataSources
      : schema
        ? [
            {
              id: 'fallback',
              name: `${schema.database}@${hostLabel}`,
              color: 'none',
              host: hostLabel,
              port: 5432,
              user: 'postgres',
              password: '',
              database: schema.database,
              sslMode: 'prefer',
            },
          ]
        : [];

  return (
    <aside
      className="explorer dg-explorer"
      aria-label="Database Explorer"
      tabIndex={0}
      onKeyDown={handleExplorerKeyDown}
    >
      <div className="explorer-header">
        <span>Database Explorer</span>
        <button
          type="button"
          className="btn btn-icon btn-ghost dg-tb-btn"
          onClick={onToggleDockSide}
          title={`Dock explorer to ${dockSide === 'right' ? 'left' : 'right'}`}
          aria-label="Swap explorer dock side"
        >
          <DockSwapIcon size={14} strokeWidth={1.25} />
        </button>
      </div>

      <div className="dg-explorer-toolbar">
        <button
          type="button"
          className="btn btn-icon btn-ghost dg-tb-btn"
          onClick={onAddDataSource}
          title="New Data Source"
          aria-label="New Data Source"
        >
          <PlusIcon size={15} strokeWidth={1.25} />
        </button>
        <button
          type="button"
          className="btn btn-icon btn-ghost dg-tb-btn"
          onClick={() => onOpenProperties(selectedDsId || activeDataSourceId)}
          title="Data Source Properties (Shift+Enter)"
          aria-label="Data Source Properties"
        >
          <SettingsGearIcon size={15} strokeWidth={1.25} />
        </button>
        <button
          type="button"
          className="btn btn-icon btn-ghost dg-tb-btn"
          onClick={onRefresh}
          title="Refresh schema"
          disabled={loading}
        >
          <RefreshIcon size={15} strokeWidth={1.25} />
        </button>
        <span className="toolbar-sep" />
        <button
          type="button"
          className="btn btn-icon btn-ghost dg-tb-btn"
          onClick={() => onNewConsole?.(selectedNode?.database)}
          title="Open SQL Console"
        >
          <ConsoleIcon size={15} strokeWidth={1.25} />
        </button>
        <button
          type="button"
          className="btn btn-icon btn-ghost dg-tb-btn"
          disabled={!selectedNode}
          onClick={() => selectedNode && onOpenTable(selectedNode.schemaName, selectedNode.table.name, selectedNode.database)}
          title={selectedNode ? `Open data: ${selectedNode.table.name}` : 'Select a table to open data'}
        >
          <TableDataIcon size={15} strokeWidth={1.25} />
        </button>
        <button
          type="button"
          className="btn btn-ghost dg-text-btn"
          disabled={!selectedNode || !onViewDDL}
          onClick={() => selectedNode && onViewDDL?.(selectedNode.schemaName, selectedNode.table.name, selectedNode.database)}
          title={selectedNode ? `View DDL: ${selectedNode.table.name}` : 'Select a table to view DDL'}
        >
          DDL
        </button>
        <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 2 }}>
          <button
            type="button"
            className={`btn btn-icon btn-ghost dg-tb-btn${includeSystem ? ' active-tb' : ''}`}
            onClick={() => onToggleSystem(!includeSystem)}
            title={includeSystem ? 'Hide system schemas (pg_catalog, information_schema)' : 'Show system schemas'}
          >
            <EyeIcon size={15} strokeWidth={1.25} />
          </button>
        </div>
      </div>

      <div className="explorer-controls">
        <div className="search-box">
          <SearchIcon size={12} />
          <input
            type="search"
            className="input"
            aria-label="Filter objects"
            placeholder="Filter tables, columns, functions…"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </div>
      </div>

      {toast && <div className="explorer-toast">{toast}</div>}

      <div className="explorer-tree">
        {error && <div className="explorer-error">{error}</div>}
        {!schema && loading && <div className="explorer-message">Loading schema…</div>}
        {!schema && !loading && !error && renderedSources.length === 0 && (
          <div className="explorer-message">No schema metadata available.</div>
        )}

        {renderedSources.map((ds) => {
          const isActive = ds.id === activeDataSourceId || ds.id === 'fallback';
          const isSelectedDs = !selectedNode && selectedDsId === ds.id;
          const dsKey = `ds:${ds.id}`;
          const dbCount = isActive ? schema?.databases?.length ?? 0 : 0;

          return (
            <div key={ds.id}>
              <div
                className={`tree-row tree-row-ds${isSelectedDs ? ' selected-node' : ''}${isActive ? ' active-ds' : ' inactive-ds'}`}
                tabIndex={0}
                onClick={(e) => {
                  setSelectedDsId(ds.id);
                  setSelectedNode(null);
                  if (isActive && isToggleClick(e)) toggleKey(dsKey);
                }}
                onDoubleClick={() => {
                  if (!isActive) onActivateDataSource(ds);
                }}
                onContextMenu={(e) => handleDSContextMenu(e, ds)}
                title={keyHint(`${ds.name} (${ds.host}:${ds.port}/${ds.database}) — Right-click for Properties, Ctrl+C/Ctrl+V to duplicate`)}
              >
                <button
                  type="button"
                  className="chevron-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!isActive) {
                      onActivateDataSource(ds);
                    } else {
                      toggleKey(dsKey);
                    }
                  }}
                >
                  {isActive && isOpen(dsKey, true) ? (
                    <ChevronDownIcon size={13} />
                  ) : (
                    <ChevronRightIcon size={13} />
                  )}
                </button>
                <span className="tree-icon">
                  <PostgresLogoIcon size={14} />
                </span>
                {ds.color !== 'none' && <span className={`ds-color-dot c-${ds.color}`} />}
                <span className="tree-label">{ds.name}</span>
                {dbCount > 1 && (
                  <span className="tree-pill-muted" title={`${dbCount} databases on this server`}>
                    {dbCount}
                  </span>
                )}
                {!isActive && (
                  <button
                    type="button"
                    className="tree-hover-action tree-connect-btn"
                    title={`Connect to ${ds.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onActivateDataSource(ds);
                    }}
                  >
                    Connect
                  </button>
                )}
              </div>

              {isActive && schema && isOpen(dsKey, true) && (
                <div className="tree-children-indent">
                  {databaseNodes.map((node) => {
                    const db = node.info.name;
                    const nodeOpen = node.info.connectable && isOpen(dbKey(db), true);
                    return (
                      <div key={db}>
                        <div
                          className={`tree-row tree-row-db${db === currentDatabase ? ' current-db' : ''}${node.info.connectable ? '' : ' unavailable-db'}`}
                          tabIndex={0}
                          onClick={() => toggleDatabase(node)}
                          onContextMenu={(e) =>
                            openObjMenu(e, db, [
                              { ...newConsoleItem(db), disabled: !node.info.connectable },
                              refreshItem,
                              null,
                              copyNameItem(db),
                            ])
                          }
                          onKeyDown={(e) => {
                            if (e.target === e.currentTarget && e.key === 'Enter' && !e.shiftKey && !e.altKey) {
                              toggleDatabase(node);
                            }
                          }}
                          title={
                            node.info.connectable
                              ? `Database: ${db}`
                              : `Database: ${db} (this user may not connect to it)`
                          }
                        >
                          <button
                            type="button"
                            className="chevron-btn"
                            aria-label={`Toggle database ${db}`}
                            disabled={!node.info.connectable}
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleDatabase(node);
                            }}
                          >
                            {nodeOpen ? <ChevronDownIcon size={11} /> : <ChevronRightIcon size={11} />}
                          </button>
                          <span className="tree-icon db">
                            <DatabaseIcon size={13} />
                          </span>
                          <span className="tree-label">{db}</span>
                          {node.loading && <span className="spinner tree-spinner" />}
                          {node.info.connectable && (
                            <button
                              type="button"
                              className="tree-hover-action"
                              title={`New console in ${db}`}
                              aria-label={`New console in ${db}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                onNewConsole?.(db);
                              }}
                            >
                              <ConsoleIcon size={11} />
                            </button>
                          )}
                        </div>

                        {nodeOpen && node.error && <div className="explorer-error">{node.error}</div>}
                        {nodeOpen && !node.schema && node.loading && (
                          <div className="explorer-message">Loading schema…</div>
                        )}
                        {nodeOpen && node.schema && (
                          <div className="tree-children-indent">
                            {node.schemas.length === 0 && (
                              <div className="explorer-message">No matching objects.</div>
                            )}
                            {node.schemas.map((sc) => {
                              const sKey = dbKey(db, `s:${sc.name}`);
                              const sOpen = isOpen(sKey, true);
                              const regularTables = sc.tables.filter((t) => !isViewKind(t.kind));
                              const views = sc.tables.filter((t) => isViewKind(t.kind));
                              const sequences = sc.sequences ?? [];
                              const routines = sc.routines ?? [];
                              const types = sc.types ?? [];
                              const tFolderKey = dbKey(db, `f:tables:${sc.name}`);
                              const vFolderKey = dbKey(db, `f:views:${sc.name}`);
                              const seqFolderKey = dbKey(db, `f:seqs:${sc.name}`);

                              return (
                                <div key={sc.name}>
                                  <div
                                    className="tree-row tree-row-schema"
                                    onClick={() => toggleKey(sKey)}
                                    onContextMenu={(e) =>
                                      openObjMenu(e, `${db}.${sc.name}`, [
                                        newConsoleItem(db),
                                        newTableItem(sc.name, db),
                                        importItem(sc.name, null, db),
                                        diagramItem(sc.name, null, db),
                                        compareItem(sc.name, null, db),
                                        refreshItem,
                                        null,
                                        ...structureItems({ kind: 'schema', schema: sc.name, name: sc.name }, db),
                                        null,
                                        copyNameItem(sc.name),
                                      ])
                                    }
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
                                      {sOpen ? <ChevronDownIcon size={11} /> : <ChevronRightIcon size={11} />}
                                    </button>
                                    <span className="tree-icon schema">
                                      <SchemaObjectIcon size={13} />
                                    </span>
                                    <span className="tree-label">{sc.name}</span>
                                  </div>

                                  {sOpen && (
                                    <div className="tree-children-indent">
                                      {regularTables.length > 0 && (
                                        <>
                                          <div
                                            className="tree-row tree-row-section"
                                            onClick={() => toggleKey(tFolderKey)}
                                            onContextMenu={(e) => openFolderMenu(e, 'tables', tFolderKey)}
                                          >
                                            <button
                                              type="button"
                                              className="chevron-btn"
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                toggleKey(tFolderKey);
                                              }}
                                            >
                                              {isOpen(tFolderKey, true) ? (
                                                <ChevronDownIcon size={11} />
                                              ) : (
                                                <ChevronRightIcon size={11} />
                                              )}
                                            </button>
                                            <span className="tree-icon folder">
                                              <FolderIcon size={13} />
                                            </span>
                                            <span className="tree-label">tables</span>
                                            <span className="tree-count">{regularTables.length}</span>
                                          </div>
                                          {isOpen(tFolderKey, true) && (
                                            <div className="tree-children-indent">
                                              {regularTables.map((tbl) => renderTableItem(db, sc.name, tbl))}
                                            </div>
                                          )}
                                        </>
                                      )}

                                      {views.length > 0 && (
                                        <>
                                          <div
                                            className="tree-row tree-row-section"
                                            onClick={() => toggleKey(vFolderKey)}
                                            onContextMenu={(e) => openFolderMenu(e, 'views', vFolderKey)}
                                          >
                                            <button
                                              type="button"
                                              className="chevron-btn"
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                toggleKey(vFolderKey);
                                              }}
                                            >
                                              {isOpen(vFolderKey, true) ? (
                                                <ChevronDownIcon size={11} />
                                              ) : (
                                                <ChevronRightIcon size={11} />
                                              )}
                                            </button>
                                            <span className="tree-icon folder">
                                              <FolderIcon size={13} />
                                            </span>
                                            <span className="tree-label">views</span>
                                            <span className="tree-count">{views.length}</span>
                                          </div>
                                          {isOpen(vFolderKey, true) && (
                                            <div className="tree-children-indent">
                                              {views.map((tbl) => renderTableItem(db, sc.name, tbl))}
                                            </div>
                                          )}
                                        </>
                                      )}

                                      {sequences.length > 0 && (
                                        <>
                                          <div
                                            className="tree-row tree-row-section"
                                            onClick={() => toggleKey(seqFolderKey)}
                                            onContextMenu={(e) => openFolderMenu(e, 'sequences', seqFolderKey)}
                                          >
                                            <button
                                              type="button"
                                              className="chevron-btn"
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                toggleKey(seqFolderKey);
                                              }}
                                            >
                                              {isOpen(seqFolderKey, true) ? (
                                                <ChevronDownIcon size={11} />
                                              ) : (
                                                <ChevronRightIcon size={11} />
                                              )}
                                            </button>
                                            <span className="tree-icon folder">
                                              <FolderIcon size={13} />
                                            </span>
                                            <span className="tree-label">sequences</span>
                                            <span className="tree-count">{sequences.length}</span>
                                          </div>
                                          {isOpen(seqFolderKey, true) && (
                                            <div className="tree-children-indent">
                                              {sequences.map((seq) => (
                                                <div
                                                  key={`seq:${sc.name}.${seq.name}`}
                                                  className="tree-row tree-row-leaf"
                                                  onContextMenu={(e) =>
                                                    openObjMenu(e, seq.name, [
                                                      {
                                                        label: 'New Console: SELECT sequence',
                                                        icon: <ConsoleIcon size={12} />,
                                                        run: () =>
                                                          onOpenCustomSQL(
                                                            seq.name,
                                                            `select * from ${ident(sc.name)}.${ident(seq.name)};`,
                                                            true,
                                                            db,
                                                          ),
                                                      },
                                                      null,
                                                      copyNameItem(seq.name),
                                                      null,
                                                      ...structureItems(
                                                        { kind: 'sequence', schema: sc.name, name: seq.name },
                                                        db,
                                                      ),
                                                    ])
                                                  }
                                                  title={`${sc.name}.${seq.name} (${seq.dataType ?? 'bigint'})`}
                                                >
                                                  <span className="tree-icon seq">
                                                    <SequenceIcon size={12} />
                                                  </span>
                                                  <span className="tree-label">{seq.name}</span>
                                                </div>
                                              ))}
                                            </div>
                                          )}
                                        </>
                                      )}

                                      {routines.length > 0 &&
                                        renderFolder(
                                          dbKey(db, `f:routines:${sc.name}`),
                                          'routines',
                                          routines.length,
                                          () => routines.map((r) => renderRoutine(db, sc.name, r)),
                                          true,
                                        )}

                                      {types.length > 0 &&
                                        renderFolder(
                                          dbKey(db, `f:types:${sc.name}`),
                                          'types',
                                          types.length,
                                          () =>
                                            types.map((ty) => (
                                              <div
                                                key={ty.name}
                                                className="tree-row tree-row-leaf"
                                                title={ty.definition}
                                                onDoubleClick={() => onOpenCustomSQL(ty.name, ty.definition, false, db)}
                                                onContextMenu={(e) =>
                                                  openObjMenu(e, `${sc.name}.${ty.name}`, [
                                                    ...definitionItems(ty.name, ty.definition, db),
                                                    copyNameItem(ty.name),
                                                    null,
                                                    ...structureItems(
                                                      {
                                                        kind: ty.kind === 'domain' ? 'domain' : 'type',
                                                        schema: sc.name,
                                                        name: ty.name,
                                                      },
                                                      db,
                                                    ),
                                                  ])
                                                }
                                              >
                                                <span className="tree-icon t-json">
                                                  <TypeJsonIcon />
                                                </span>
                                                <span className="tree-label">{ty.name}</span>
                                                <span className="tree-meta-inline">{ty.kind}</span>
                                              </div>
                                            )),
                                          true,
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
          );
        })}
      </div>

      {objMenu && <ContextMenu menu={objMenu} onClose={closeObjMenu} />}

      {/* Data Source Context Menu */}
      {ctxMenu && ctxMenu.kind === 'ds' && (
        <div
          ref={ctxMenuRef}
          className="context-menu"
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
          role="menu"
        >
          <div className="context-menu-header">{ctxMenu.ds.name}</div>
          <button
            type="button"
            className="context-menu-item"
            onClick={() => {
              onOpenProperties(ctxMenu.ds.id);
              setCtxMenu(null);
            }}
          >
            <SettingsGearIcon size={12} />
            <span>Properties…</span>
            <span className="ctx-shortcut">Shift+Enter</span>
          </button>
          {ctxMenu.ds.id !== activeDataSourceId && (
            <button
              type="button"
              className="context-menu-item"
              onClick={() => {
                onActivateDataSource(ctxMenu.ds);
                setCtxMenu(null);
              }}
            >
              <PlayIcon size={11} />
              <span>Connect / Switch Active</span>
            </button>
          )}
          <button
            type="button"
            className="context-menu-item"
            onClick={() => {
              onNewConsole?.();
              setCtxMenu(null);
            }}
          >
            <ConsoleIcon size={12} />
            <span>New Query Console</span>
          </button>
          <button
            type="button"
            className="context-menu-item"
            onClick={() => {
              onRefresh();
              setCtxMenu(null);
            }}
          >
            <RefreshIcon size={12} />
            <span>Refresh</span>
          </button>
          {ctxMenu.ds.id === activeDataSourceId && (
            <>
              <button
                type="button"
                className="context-menu-item"
                onClick={() => {
                  onServer('activity');
                  setCtxMenu(null);
                }}
              >
                <ActivityIcon size={12} />
                <span>Running Queries and Locks</span>
              </button>
              <button
                type="button"
                className="context-menu-item"
                onClick={() => {
                  onServer('tables');
                  setCtxMenu(null);
                }}
              >
                <TableIcon size={12} />
                <span>Table and Index Sizes</span>
              </button>
            </>
          )}
          <div className="context-menu-divider" />
          <button
            type="button"
            className="context-menu-item"
            onClick={() => {
              const name = onDuplicateDataSource(ctxMenu.ds.id);
              if (name) flashToast(`Created '${name}'`);
              setCtxMenu(null);
            }}
          >
            <DuplicateIcon size={12} />
            <span>Duplicate</span>
            <span className="ctx-shortcut">{keyHint('Ctrl+D')}</span>
          </button>
          <button
            type="button"
            className="context-menu-item"
            onClick={() => {
              const name = onCopyDataSource(ctxMenu.ds.id);
              if (name) flashToast(`Copied '${name}'`);
              setCtxMenu(null);
            }}
          >
            <CopyIcon size={12} />
            <span>Copy</span>
            <span className="ctx-shortcut">{keyHint('Ctrl+C')}</span>
          </button>
          <button
            type="button"
            className="context-menu-item"
            disabled={!hasCopiedDataSource}
            onClick={() => {
              const name = onPasteDataSource();
              if (name) flashToast(`Created '${name}'`);
              setCtxMenu(null);
            }}
          >
            <DuplicateIcon size={12} />
            <span>Paste</span>
            <span className="ctx-shortcut">{keyHint('Ctrl+V')}</span>
          </button>
          <button
            type="button"
            className="context-menu-item"
            onClick={() => {
              void writeClipboard(buildJdbcUrl(ctxMenu.ds)).catch(() => {});
              flashToast('Copied JDBC URL');
              setCtxMenu(null);
            }}
          >
            <CopyIcon size={12} />
            <span>Copy JDBC URL</span>
          </button>
          <div className="context-menu-divider" />
          <button
            type="button"
            className="context-menu-item danger"
            disabled={dataSources.length <= 1}
            onClick={() => {
              onRemoveDataSource(ctxMenu.ds.id);
              setCtxMenu(null);
            }}
          >
            <TrashIcon size={12} />
            <span>Remove</span>
            <span className="ctx-shortcut">Delete</span>
          </button>
        </div>
      )}

      {/* Table / View Context Menu */}
      {ctxMenu && ctxMenu.kind === 'table' && (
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
              onOpenTable(ctxMenu.schemaName, ctxMenu.table.name, ctxMenu.database);
              setCtxMenu(null);
            }}
          >
            <TableDataIcon size={12} />
            <span>Open Data</span>
            <span className="ctx-shortcut">F4</span>
          </button>
          {onViewDDL && (
            <button
              type="button"
              className="context-menu-item"
              onClick={() => {
                onViewDDL(ctxMenu.schemaName, ctxMenu.table.name, ctxMenu.database);
                setCtxMenu(null);
              }}
            >
              <ConsoleIcon size={12} />
              <span>Go to DDL</span>
              <span className="ctx-shortcut">{keyHint('Ctrl+B')}</span>
            </button>
          )}
          <button
            type="button"
            className="context-menu-item"
            onClick={() => {
              onQuickDoc({ schemaName: ctxMenu.schemaName, table: ctxMenu.table }, ctxMenu.database);
              setCtxMenu(null);
            }}
          >
            <EyeIcon size={12} />
            <span>Quick Documentation</span>
            <span className="ctx-shortcut">{keyHint('Ctrl+Q')}</span>
          </button>
          <div className="context-menu-divider" />
          <button
            type="button"
            className="context-menu-item"
            onClick={() => {
              const sql = buildSelectColumnsSQL(ctxMenu.schemaName, ctxMenu.table);
              onOpenCustomSQL(ctxMenu.table.name, sql, true, ctxMenu.database);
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
                  onOpenCustomSQL(`INSERT ${ctxMenu.table.name}`, sql, false, ctxMenu.database);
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
                  onOpenCustomSQL(`UPDATE ${ctxMenu.table.name}`, sql, false, ctxMenu.database);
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
                  onOpenCustomSQL(`DELETE ${ctxMenu.table.name}`, sql, false, ctxMenu.database);
                  setCtxMenu(null);
                }}
              >
                <ConsoleIcon size={12} />
                <span>New Console: DELETE template</span>
              </button>
            </>
          )}
          <div className="context-menu-divider" />
          <button
            type="button"
            className="context-menu-item"
            onClick={() => void handleCopyQuotedName(ctxMenu.schemaName, ctxMenu.table.name)}
          >
            <CopyIcon size={12} />
            <span>Copy Quoted Name</span>
          </button>
          <div className="context-menu-divider" />
          {[
            newTableItem(ctxMenu.schemaName, ctxMenu.database),
            ...(ctxMenu.table.kind === 'table'
              ? [
                  {
                    label: 'Modify Table…',
                    icon: <EditIcon size={12} />,
                    run: () =>
                      onChangeStructure(
                        { kind: 'table', schema: ctxMenu.schemaName, table: ctxMenu.table },
                        ctxMenu.database,
                      ),
                  },
                  importItem(ctxMenu.schemaName, ctxMenu.table, ctxMenu.database),
                  diagramItem(ctxMenu.schemaName, ctxMenu.table.name, ctxMenu.database),
                  compareItem(ctxMenu.schemaName, ctxMenu.table.name, ctxMenu.database),
                ]
              : []),
            ...structureItems(
              { kind: RELATION_WORDS[ctxMenu.table.kind], schema: ctxMenu.schemaName, name: ctxMenu.table.name },
              ctxMenu.database,
            ),
          ].map((item) => (
            <button
              key={item.label}
              type="button"
              className="context-menu-item"
              onClick={() => {
                setCtxMenu(null);
                item.run();
              }}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </div>
      )}
    </aside>
  );
}
