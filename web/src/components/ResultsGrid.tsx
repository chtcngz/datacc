import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type ColumnSizingState,
  type SortingState,
} from '@tanstack/react-table';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  buildCSVFromGrid,
  buildJSONFromGrid,
  buildPreviewSQL,
  buildDelimitedFromGrid,
  buildMarkdownFromGrid,
  buildSQLInsertsFromGrid,
  countPendingChanges,
  triggerBlobDownload,
} from '../sqlPreview';
import {
  EMPTY_SELECTION,
  existingRowKey,
  extendSelection,
  insertRowKey,
  isCellSelected,
  isHitSelected,
  isRowSelected,
  moveSelection,
  tabSelection,
  parseRowKey,
  selectAll,
  selectCell,
  selectionToTSV,
  startSelection,
  summarizeSelection,
  type GridHit,
  type GridOrder,
  type GridSelection,
} from '../gridSelection';
import { addCondition, conditionsFor, relatedRows, type RelatedRows } from '../cellCondition';
import { aggregate } from '../aggregates';
import { arrangeColumns, moveColumn } from '../gridColumns';
import { nextOrderBy, nextSort, parseOrderBy, type SortKey } from '../sortClause';
import { isDateTimeType, readableDate, typedCharacter } from '../cellText';
import type { CellEdits } from '../pendingEdits';
import { buildRowsText, ROW_FORMATS, type ExportRow, type RowFormat } from '../rowExport';
import { detectExplainPlan, ExplainPlanView } from './ExplainPlan';
import type {
  ApiErrorInfo,
  PendingChanges,
  PendingInsertRow,
  QueryResponse,
  TableColumnMeta,
} from '../types';
import {
  CheckIcon,
  ChevronDownIcon,
  CloseIcon,
  ConsoleIcon,
  CopyIcon,
  DownloadIcon,
  DuplicateIcon,
  EyeIcon,
  ChevronRightIcon,
  FilterIcon,
  TableIcon,
  FirstPageIcon,
  KeyIcon,
  LastPageIcon,
  MinusIcon,
  MoreVerticalIcon,
  NextPageIcon,
  OrderByIcon,
  PlusIcon,
  PrevPageIcon,
  RefreshIcon,
  SearchIcon,
  SidebarRightIcon,
  SortAscIcon,
  SortBothIcon,
  SortDescIcon,
  StopIcon,
  SubmitUpIcon,
  TransposeIcon,
  TrashIcon,
  TypeArrayIcon,
  TypeBinaryIcon,
  TypeBoolIcon,
  TypeDateIcon,
  TypeJsonIcon,
  TypeNumericIcon,
  TypeTextIcon,
  TypeUuidIcon,
  UndoIcon,
} from './Icons';
import { LocalFilterPopover, serializeFilterValue } from './LocalFilterPopover';

interface ResultsGridProps {
  running: boolean;
  elapsedMs: number;
  result: QueryResponse | null;
  error: ApiErrorInfo | null;
  pendingChanges: PendingChanges;
  applying: boolean;
  mutateError: ApiErrorInfo | null;
  applyNotice: string | null;
  exporting: boolean;
  exportError: string | null;
  canFullExport: boolean;
  isTableTab?: boolean;
  whereClause?: string;
  orderByClause?: string;
  totalRowCount?: number | null;
  countingRows?: boolean;
  onAddRow: () => void;
  onDuplicateRows?: (rows: Record<string, unknown>[]) => void;
  onSetRowsDeleted: (rowIndexes: number[], deleted: boolean) => void;
  onSetCellsTo: (edits: CellEdits, value: null | undefined) => void;
  onRemoveInsertRows: (tempIds: string[]) => void;
  onUpdateCell: (rowIndex: number, colName: string, colIndex: number, value: unknown) => void;
  onUpdateInsertCell: (tempId: string, colName: string, value: unknown | undefined) => void;
  onRevertChanges: () => void;
  onApplyChanges: () => void;
  onDismissMutateError: () => void;
  onDismissApplyNotice: () => void;
  onDismissExportError: () => void;
  onFullExport: (format: 'csv' | 'json') => void;
  onOpenCustomSQL?: (title: string, sql: string, autoRun: boolean) => void;
  canPaginate?: boolean;
  page?: number;
  onChangePage?: (page: number) => void;
  onChangePageSize?: (pageSize: number) => void;
  onApplyWhereOrder?: (whereClause: string, orderByClause: string) => void;
  onOpenRelated?: (related: RelatedRows) => void;
  onCountRows?: () => void;
  onGoLastPage?: () => void;
  onRefresh?: () => void;
  onCancel?: () => void;
  onViewDDL?: () => void;
  /** Describes the table, or one column of it. */
  onQuickDoc?: (column?: string) => void;
}

type SelectedCellTarget =
  | {
      kind: 'existing';
      /** ORIGINAL row index in result.rows (row.index), NEVER visual index! */
      rowIndex: number;
      colIndex: number;
      colName: string;
      dataType: string;
    }
  | {
      kind: 'insert';
      tempId: string;
      colIndex: number;
      colName: string;
      dataType: string;
    };

type InCellEditState = {
  kind: 'existing' | 'insert';
  rowIndex?: number;
  tempId?: string;
  colIndex: number;
  colName: string;
  dataType: string;
  isBool: boolean;
  nullable: boolean;
  hasDefault: boolean;
  initialUnsetOrNull: boolean;
  touched: boolean;
  currentValue: unknown | undefined;
  hasCurrentValue: boolean;
  draftText: string;
  validationError: string | null;
};

function isNumericDataType(dataType: string): boolean {
  const t = dataType.toLowerCase();
  return (
    t === 'int2' ||
    t === 'int4' ||
    t === 'int8' ||
    t === 'oid' ||
    t === 'numeric' ||
    t === 'decimal' ||
    t === 'float4' ||
    t === 'float8' ||
    t === 'money' ||
    t.startsWith('int') ||
    t.startsWith('numeric') ||
    t.startsWith('float')
  );
}

function isArrayDataType(dataType: string): boolean {
  const t = dataType.toLowerCase();
  return t.startsWith('_') || t.endsWith('[]') || t.includes('array');
}

function isJSONDataType(dataType: string): boolean {
  const t = dataType.toLowerCase();
  return t === 'json' || t === 'jsonb';
}

function isBoolDataType(dataType: string): boolean {
  const t = dataType.toLowerCase();
  return t === 'bool' || t === 'boolean';
}

function renderColumnTypeIcon(dataType: string, isPK: boolean, isFK: boolean) {
  if (isFK && !isPK) {
    return (
      <span className="col-hdr-icon fk">
        <KeyIcon size={11} />
      </span>
    );
  }
  if (isPK) {
    return (
      <span className="col-hdr-icon pk" title="Primary Key">
        <KeyIcon size={11} />
      </span>
    );
  }
  const t = dataType.toLowerCase();
  if (isArrayDataType(t)) {
    return (
      <span className="col-hdr-icon t-array">
        <TypeArrayIcon size={11} />
      </span>
    );
  }
  if (isJSONDataType(t)) {
    return (
      <span className="col-hdr-icon t-json">
        <TypeJsonIcon size={11} />
      </span>
    );
  }
  if (t.includes('uuid')) {
    return (
      <span className="col-hdr-icon t-uuid">
        <TypeUuidIcon size={11} />
      </span>
    );
  }
  if (isBoolDataType(t)) {
    return (
      <span className="col-hdr-icon t-bool">
        <TypeBoolIcon size={11} />
      </span>
    );
  }
  if (t.includes('timestamp') || t.includes('date') || t.includes('time') || t.includes('interval')) {
    return (
      <span className="col-hdr-icon t-date">
        <TypeDateIcon size={11} />
      </span>
    );
  }
  if (t.includes('bytea') || t.startsWith('bit')) {
    return (
      <span className="col-hdr-icon t-binary">
        <TypeBinaryIcon size={11} />
      </span>
    );
  }
  if (isNumericDataType(t)) {
    return (
      <span className="col-hdr-icon t-num">
        <TypeNumericIcon size={11} />
      </span>
    );
  }
  return (
    <span className="col-hdr-icon t-text">
      <TypeTextIcon size={11} />
    </span>
  );
}

function formatCellPlainText(value: unknown): string {
  if (value === null) return 'NULL';
  if (value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

function formatCellPrettyText(value: unknown): string {
  if (value === null) return 'NULL';
  if (value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value, null, 2);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

function renderCellContent(value: unknown, dataType: string) {
  if (value === null) {
    return <span className="cell-null">NULL</span>;
  }
  if (value === undefined) return <span className="cell-default">DEFAULT</span>;
  if (value === '') {
    return '';
  }
  if (typeof value === 'boolean' || (isBoolDataType(dataType) && (value === 'true' || value === 'false'))) {
    const checked = value === true || value === 'true';
    return (
      <span className={`cell-bool-wrap ${checked ? 'on' : 'off'}`}>
        <span className="cell-bool-box">{checked ? '✓' : ''}</span>
        <span>{checked ? 'true' : 'false'}</span>
      </span>
    );
  }
  if (typeof value === 'number' || isNumericDataType(dataType)) {
    return <span className="cell-num">{String(value)}</span>;
  }
  if (typeof value === 'object') {
    return <span className="cell-json">{formatCellPlainText(value)}</span>;
  }
  if (isDateTimeType(dataType)) return readableDate(String(value));
  return String(value);
}

function estimateColWidth(name: string, dataType: string, sampleRows?: unknown[][], colIndex?: number): number {
  let contentLen = Math.max(name.length, 6);
  if (sampleRows && colIndex !== undefined) {
    const cap = Math.min(sampleRows.length, 50);
    for (let i = 0; i < cap; i++) {
      const v = sampleRows[i]?.[colIndex];
      if (v === null || v === undefined) continue;
      const len = typeof v === 'object' ? JSON.stringify(v).length : String(v).length;
      if (len > contentLen) contentLen = len;
    }
  }
  const dt = dataType.toLowerCase();
  // Type icon, filter and sort buttons and padding take 82px; a sort rank up to 8 more.
  const headerMin = Math.min(320, Math.round(name.length * 8.2 + 92));
  if (dt === 'uuid' || dt === 'timestamptz') return Math.max(260, headerMin);
  if (dt === 'json' || dt === 'jsonb') return Math.max(240, headerMin);
  if (dt === 'bool') return headerMin;
  const contentWidth = contentLen * 8.1 + 24;
  return Math.min(320, Math.max(96, Math.round(Math.max(headerMin, contentWidth))));
}

function formatDuration(ms: number): string {
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)} s`;
  return `${ms.toFixed(ms < 10 ? 2 : 1)} ms`;
}

function formatPendingSummary(counts: ReturnType<typeof countPendingChanges>): string {
  const parts: string[] = [];
  if (counts.inserts > 0) parts.push(`${counts.inserts} ins`);
  if (counts.updates > 0) parts.push(`${counts.updates} upd`);
  if (counts.deletes > 0) parts.push(`${counts.deletes} del`);
  return parts.join(' · ');
}

function byteLengthUTF8(text: string): number {
  return new TextEncoder().encode(text).length;
}

function validateTypedValue(
  rawText: string,
  dataType: string,
): { ok: true; value: unknown } | { ok: false; error: string } {
  if (isJSONDataType(dataType)) {
    const trimmed = rawText.trim();
    try {
      JSON.parse(trimmed);
      // Keep raw trimmed JSON string so large integers never lose precision in JS float64.
      return { ok: true, value: trimmed };
    } catch {
      return { ok: false, error: 'Invalid JSON syntax.' };
    }
  }
  if (isArrayDataType(dataType)) {
    const trimmed = rawText.trim();
    if (trimmed.startsWith('{')) {
      return { ok: true, value: trimmed };
    }
    try {
      const parsed = JSON.parse(trimmed);
      if (!Array.isArray(parsed)) {
        return { ok: false, error: 'Array must be JSON [...] or PostgreSQL {...}.' };
      }
      return { ok: true, value: parsed };
    } catch {
      return { ok: false, error: 'Invalid array syntax. Use [...] or {...}.' };
    }
  }
  if (isBoolDataType(dataType)) {
    const lower = rawText.trim().toLowerCase();
    if (lower === 'true' || lower === 't') return { ok: true, value: true };
    if (lower === 'false' || lower === 'f') return { ok: true, value: false };
    return { ok: false, error: 'Boolean must be true or false.' };
  }
  // Empty string "" stays "" (never converted to NULL). Numbers/numeric stay string for precision.
  return { ok: true, value: rawText };
}

function compareGridValues(a: unknown, b: unknown, dataType: string): number {
  if (a === b) return 0;
  if (a === null || a === undefined) return 1;
  if (b === null || b === undefined) return -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (isNumericDataType(dataType)) {
    const sa = String(a).trim();
    const sb = String(b).trim();
    if (/^-?\d+$/.test(sa) && /^-?\d+$/.test(sb)) {
      try {
        const ba = BigInt(sa);
        const bb = BigInt(sb);
        return ba < bb ? -1 : ba > bb ? 1 : 0;
      } catch {
        // Fallback below
      }
    }
    const na = Number(sa);
    const nb = Number(sb);
    if (!Number.isNaN(na) && !Number.isNaN(nb)) return na - nb;
  }
  if (typeof a === 'boolean' && typeof b === 'boolean') return a === b ? 0 : a ? 1 : -1;
  return formatCellPlainText(a).localeCompare(formatCellPlainText(b));
}

const targetRowKey = (t: SelectedCellTarget): string =>
  t.kind === 'insert' ? insertRowKey(t.tempId) : existingRowKey(t.rowIndex);

/** The row header or cell that a DOM element is in. */
function hitFromElement(el: Element | null, order: GridOrder): GridHit | null {
  const row = el?.closest<HTMLElement>('[data-row]')?.dataset.row;
  if (row === undefined) return null;
  const col = el?.closest<HTMLElement>('[data-col]')?.dataset.col;
  return col === undefined
    ? { kind: 'row', row, col: order.cols[0] ?? 0 }
    : { kind: 'cell', row, col: Number(col) };
}

const GRID_ROW_HEIGHT = 26;
const ROWNUM_WIDTH = 50;

const PAGE_SIZE_OPTIONS = [100, 250, 500, 1000, 5000];

export function ResultsGrid({
  running,
  elapsedMs,
  result,
  error,
  pendingChanges,
  applying,
  mutateError,
  applyNotice,
  exporting,
  exportError,
  canFullExport,
  isTableTab = false,
  whereClause = '',
  orderByClause = '',
  totalRowCount = null,
  countingRows = false,
  onAddRow,
  onDuplicateRows,
  onSetRowsDeleted,
  onSetCellsTo,
  onRemoveInsertRows,
  onUpdateCell,
  onUpdateInsertCell,
  onRevertChanges,
  onApplyChanges,
  onDismissMutateError,
  onDismissApplyNotice,
  onDismissExportError,
  onFullExport,
  onOpenCustomSQL,
  canPaginate = false,
  page = 0,
  onChangePage,
  onChangePageSize,
  onApplyWhereOrder,
  onOpenRelated,
  onCountRows,
  onGoLastPage,
  onRefresh,
  onCancel,
  onViewDDL,
  onQuickDoc,
}: ResultsGridProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const colMenuRef = useRef<HTMLDivElement | null>(null);
  const pageSizeMenuRef = useRef<HTMLDivElement | null>(null);
  const pageMoreMenuRef = useRef<HTMLDivElement | null>(null);
  const whereInputRef = useRef<HTMLInputElement | null>(null);
  const quickFilterInputRef = useRef<HTMLInputElement | null>(null);
  const gridCtxMenuRef = useRef<HTMLDivElement | null>(null);
  const valueTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const skipBlurCommitRef = useRef(false);
  const copyToastTimerRef = useRef<number | null>(null);

  const stopDragRef = useRef<(() => void) | null>(null);
  const [selection, setSelection] = useState<GridSelection>(EMPTY_SELECTION);
  // The active cell of the selection. Setting it selects that cell alone.
  const selectedCell = useMemo<SelectedCellTarget | null>(() => {
    const col = selection.lead ? result?.columns[selection.lead.col] : undefined;
    if (!selection.lead || !col) return null;
    return {
      ...parseRowKey(selection.lead.row),
      colIndex: selection.lead.col,
      colName: col.name,
      dataType: col.dataType,
    };
  }, [selection.lead, result]);
  const setSelectedCell = useCallback((target: SelectedCellTarget) => {
    setSelection(selectCell({ row: targetRowKey(target), col: target.colIndex }));
  }, []);
  const [editing, setEditing] = useState<InCellEditState | null>(null);
  const [sorting, setSorting] = useState<SortingState>([]);
  const [columnSizing, setColumnSizing] = useState<ColumnSizingState>({});
  const [quickFilter, setQuickFilter] = useState('');
  const [showSearchBar, setShowSearchBar] = useState(false);
  const [columnFilters, setColumnFilters] = useState<Record<string, Set<string>>>({});
  const [openFilterCol, setOpenFilterCol] = useState<{
    colName: string;
    colIndex: number;
    rect: DOMRect;
  } | null>(null);
  const [hiddenCols, setHiddenCols] = useState<Set<string>>(() => new Set());
  /** Where the user dragged the columns, as indexes in result.columns. */
  const [colOrder, setColOrder] = useState<number[] | null>(null);
  const [pinnedCols, setPinnedCols] = useState<ReadonlySet<number>>(() => new Set());
  const [dragCol, setDragCol] = useState<number | null>(null);
  const [dropAt, setDropAt] = useState<{ colIndex: number; after: boolean } | null>(null);
  const [headMenu, setHeadMenu] = useState<{ x: number; y: number; colIndex: number } | null>(null);
  const [showColMenu, setShowColMenu] = useState(false);
  const [transpose, setTranspose] = useState(false);
  const [exportFormat, setExportFormat] = useState<'csv' | 'json' | 'sql' | 'tsv' | 'md'>('csv');
  const [whereDraft, setWhereDraft] = useState(whereClause);
  const [orderDraft, setOrderDraft] = useState(orderByClause);
  useEffect(() => setWhereDraft(whereClause), [whereClause]);
  useEffect(() => setOrderDraft(orderByClause), [orderByClause]);
  const [showPageSizeMenu, setShowPageSizeMenu] = useState(false);
  const [showPageMoreMenu, setShowPageMoreMenu] = useState(false);
  const [showValuePanel, setShowValuePanel] = useState(false);
  const [valueDraft, setValueDraft] = useState('');
  const [valueError, setValueError] = useState<string | null>(null);
  const [showNotices, setShowNotices] = useState(false);
  const [showExportMenu, setShowExportMenu] = useState(false);
  const [showPreviewModal, setShowPreviewModal] = useState(false);
  const [gridCtxMenu, setGridCtxMenu] = useState<{
    x: number;
    y: number;
    target: SelectedCellTarget;
  } | null>(null);
  const [copyToast, setCopyToast] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [previewCopied, setPreviewCopied] = useState(false);
  const [planMode, setPlanMode] = useState<'tree' | 'grid'>('tree');

  useEffect(() => {
    setWhereDraft(whereClause);
  }, [whereClause]);

  useEffect(() => {
    setOrderDraft(orderByClause);
  }, [orderByClause]);

  const flashCopyToast = useCallback((label: string) => {
    setCopyToast(label);
    if (copyToastTimerRef.current !== null) {
      window.clearTimeout(copyToastTimerRef.current);
    }
    copyToastTimerRef.current = window.setTimeout(() => {
      setCopyToast(null);
      copyToastTimerRef.current = null;
    }, 1800);
  }, []);

  useEffect(() => {
    return () => {
      if (copyToastTimerRef.current !== null) {
        window.clearTimeout(copyToastTimerRef.current);
      }
    };
  }, []);

  // Close Grid right-click context menu on outside click, Escape, scroll, or resize.
  useEffect(() => {
    if (!gridCtxMenu) return;
    const onDocDown = (e: MouseEvent) => {
      if (gridCtxMenuRef.current && !gridCtxMenuRef.current.contains(e.target as Node)) {
        setGridCtxMenu(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setGridCtxMenu(null);
    };
    const onDismiss = () => setGridCtxMenu(null);
    const scroller = scrollRef.current;
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', onDismiss);
    scroller?.addEventListener('scroll', onDismiss);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onDismiss);
      scroller?.removeEventListener('scroll', onDismiss);
    };
  }, [gridCtxMenu]);

  useEffect(() => {
    if (!headMenu) return;
    const close = () => setHeadMenu(null);
    const onDown = (e: MouseEvent) => {
      if (!(e.target as Element).closest('.head-menu')) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', close);
    };
  }, [headMenu]);

  // Close dropdown menus on outside click / Escape.
  useEffect(() => {
    if (!showExportMenu && !showColMenu && !showPageSizeMenu && !showPageMoreMenu) return;
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (showExportMenu && exportMenuRef.current && !exportMenuRef.current.contains(target)) {
        setShowExportMenu(false);
      }
      if (showColMenu && colMenuRef.current && !colMenuRef.current.contains(target)) {
        setShowColMenu(false);
      }
      if (showPageSizeMenu && pageSizeMenuRef.current && !pageSizeMenuRef.current.contains(target)) {
        setShowPageSizeMenu(false);
      }
      if (showPageMoreMenu && pageMoreMenuRef.current && !pageMoreMenuRef.current.contains(target)) {
        setShowPageMoreMenu(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowExportMenu(false);
        setShowColMenu(false);
        setShowPageSizeMenu(false);
        setShowPageMoreMenu(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [showExportMenu, showColMenu, showPageSizeMenu, showPageMoreMenu]);

  // Ctrl+F5 would otherwise reload the whole page, wherever the focus is.
  const refreshRef = useRef<(() => void) | undefined>(undefined);
  refreshRef.current = running ? undefined : onRefresh;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'F5' || !(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      if (!document.querySelector('.modal-backdrop')) refreshRef.current?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Close Preview SQL modal on Escape.
  useEffect(() => {
    if (!showPreviewModal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowPreviewModal(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [showPreviewModal]);

  // Reset transient grid UI state when a new query result arrives.
  useEffect(() => {
    stopDragRef.current?.();
    setSelection(EMPTY_SELECTION);
    setEditing(null);
    setSorting([]);
    setQuickFilter('');
    setColumnFilters({});
    setOpenFilterCol(null);
    setShowPreviewModal(false);
    setGridCtxMenu(null);
    setValueError(null);
    setPlanMode('tree');
    setShowPageSizeMenu(false);
    setShowPageMoreMenu(false);
  }, [result?.queryId]);

  const colMetaMap = useMemo(() => {
    const map = new Map<string, TableColumnMeta>();
    if (result?.table) {
      for (const col of result.table.columns) {
        map.set(col.name, col);
      }
    }
    return map;
  }, [result?.table]);

  /** The columns that point to another table, with its name; keys not wholly in the result are left out. */
  const foreignCols = useMemo(() => {
    const names = new Set(result?.columns.map((c) => c.name));
    const map = new Map<string, string>();
    for (const key of result?.table?.foreignKeys ?? []) {
      if (!key.columns.every((c) => names.has(c))) continue;
      for (const c of key.columns) if (!map.has(c)) map.set(c, key.table);
    }
    return map;
  }, [result]);

  const pendingCounts = useMemo(() => countPendingChanges(pendingChanges), [pendingChanges]);
  const isEditableTable = Boolean(result?.table?.editable);
  const explainPlan = useMemo(() => detectExplainPlan(result), [result]);

  const activeColFilterCount = useMemo(
    () => Object.values(columnFilters).filter((s) => s.size > 0).length,
    [columnFilters],
  );

  const columnNames = JSON.stringify(result?.columns.map((c) => c.name) ?? []);
  useEffect(() => {
    setColOrder(null);
    setPinnedCols(new Set());
  }, [columnNames]);

  const arranged = useMemo(
    () => arrangeColumns(result?.columns.length ?? 0, colOrder, pinnedCols),
    [result?.columns.length, colOrder, pinnedCols],
  );
  const visibleColumnsMeta = useMemo(() => {
    if (!result) return [];
    return arranged
      .map((colIndex) => ({ col: result.columns[colIndex], colIndex }))
      .filter(({ col }) => !hiddenCols.has(col.name));
  }, [result, arranged, hiddenCols]);

  const columns = useMemo<ColumnDef<unknown[]>[]>(() => {
    if (!result) return [];
    return visibleColumnsMeta.map(({ col, colIndex }) => {
      const meta = colMetaMap.get(col.name);
      const isColFiltered = Boolean(columnFilters[col.name]?.size);
      return {
        id: `c_${colIndex}`,
        accessorFn: (row: unknown[]) => row[colIndex],
        size: estimateColWidth(col.name, col.dataType, result.rows, colIndex),
        minSize: 64,
        maxSize: 900,
        sortingFn: (rowA, rowB) =>
          compareGridValues(rowA.original[colIndex], rowB.original[colIndex], col.dataType),
        header: () => (
          <div
            className="col-hdr-inline"
            title={`${col.name} (${col.dataType}, oid ${col.typeOid})${meta?.isPrimaryKey ? ' · PK' : ''}${foreignCols.has(col.name) ? ` · FK to ${foreignCols.get(col.name)}` : ''}${col.editable ? ' · editable' : ''}\nClick: select · Arrow: sort · Drag: move`}
          >
            {renderColumnTypeIcon(col.dataType, Boolean(meta?.isPrimaryKey), foreignCols.has(col.name))}
            <span className="col-name">{col.name || '?column?'}</span>
            <button
              type="button"
              className={`col-filter-btn${isColFiltered ? ' active' : ''}`}
              title={`Local filter for '${col.name}'`}
              aria-label={`Filter ${col.name}`}
              onClick={(e) => {
                e.stopPropagation();
                const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                setOpenFilterCol((prev) =>
                  prev && prev.colIndex === colIndex
                    ? null
                    : { colName: col.name, colIndex, rect },
                );
              }}
            >
              <FilterIcon size={11} />
            </button>
          </div>
        ),
        cell: (ctx) => renderCellContent(ctx.getValue(), col.dataType),
      };
    });
  }, [result, visibleColumnsMeta, colMetaMap, columnFilters, foreignCols]);

  const data = useMemo(() => {
    const raw = result?.rows ?? [];
    if (activeColFilterCount === 0 || !result) return raw;
    return raw.filter((row) => {
      for (const [colName, allowedSet] of Object.entries(columnFilters)) {
        if (!allowedSet || allowedSet.size === 0) continue;
        const cIdx = result.columns.findIndex((c) => c.name === colName);
        if (cIdx < 0) continue;
        const info = serializeFilterValue(row[cIdx]);
        if (!allowedSet.has(info.key)) return false;
      }
      return true;
    });
  }, [result, columnFilters, activeColFilterCount]);

  const table = useReactTable({
    data,
    columns,
    state: {
      sorting,
      columnSizing,
      globalFilter: quickFilter,
    },
    columnResizeMode: 'onChange',
    enableColumnResizing: true,
    onSortingChange: setSorting,
    onColumnSizingChange: setColumnSizing,
    onGlobalFilterChange: setQuickFilter,
    globalFilterFn: (row, _colId, filterValue) => {
      const needle = String(filterValue ?? '').trim().toLowerCase();
      if (!needle) return true;
      const cells = row.original;
      for (let i = 0; i < cells.length; i++) {
        const text = formatCellPlainText(cells[i]);
        if (text.toLowerCase().includes(needle)) return true;
        if (isDateTimeType(result?.columns[i]?.dataType ?? '') && readableDate(text).includes(needle)) return true;
      }
      return false;
    },
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });

  const tableRows = table.getRowModel().rows;
  const flatHeaders = table.getHeaderGroups()[0]?.headers ?? [];

  /** The left edge of each pinned column. */
  const pinnedLeft = new Map<number, number>();
  let pinnedEnd = ROWNUM_WIDTH;
  visibleColumnsMeta.forEach(({ colIndex }, i) => {
    if (!pinnedCols.has(colIndex)) return;
    pinnedLeft.set(colIndex, pinnedEnd);
    pinnedEnd += flatHeaders[i]?.getSize() ?? 0;
  });

  /** What the rows are sorted by: the server's ORDER BY for a table, else the grid's own sorting. */
  const serverSort = isTableTab && onApplyWhereOrder !== undefined;
  const sortKeys: SortKey[] = serverSort
    ? (parseOrderBy(orderByClause) ?? [])
    : sorting.map((s) => ({ column: s.id, desc: s.desc }));
  const sortKeyOf = (colIndex: number): SortKey | undefined => {
    const name = serverSort ? result?.columns[colIndex]?.name : `c_${colIndex}`;
    return sortKeys.find((k) => k.column === name);
  };
  const sortColumn = (colIndex: number, add: boolean) => {
    if (!result) return;
    if (serverSort) {
      onApplyWhereOrder?.(whereDraft, nextOrderBy(orderByClause, result.columns[colIndex].name, add));
    } else {
      setSorting(nextSort(sortKeys, `c_${colIndex}`, add).map((k) => ({ id: k.column, desc: k.desc })));
    }
  };

  const rowVirtualizer = useVirtualizer({
    count: tableRows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 26,
    overscan: 20,
  });

  const virtualRows = rowVirtualizer.getVirtualItems();
  const totalSize = rowVirtualizer.getTotalSize();
  const paddingTop = virtualRows.length > 0 ? virtualRows[0].start : 0;
  const paddingBottom =
    virtualRows.length > 0 ? totalSize - virtualRows[virtualRows.length - 1].end : 0;

  const order = useMemo<GridOrder>(
    () => ({
      rows: [
        ...pendingChanges.inserts.map((r) => insertRowKey(r.tempId)),
        ...tableRows.map((r) => existingRowKey(r.index)),
      ],
      cols: visibleColumnsMeta.map((c) => c.colIndex),
    }),
    [pendingChanges.inserts, tableRows, visibleColumnsMeta],
  );
  const orderRef = useRef(order);
  orderRef.current = order;
  const summary = useMemo(() => summarizeSelection(selection, order), [selection, order]);
  const selectedCols = useMemo(() => new Set(summary.cols), [summary]);

  const totals = useMemo(() => {
    if (!result || summary.cellCount < 2) return null;
    const names = result.columns.map((c) => c.name);
    const values: unknown[] = [];
    for (const key of summary.rows) {
      const ref = parseRowKey(key);
      const picked = selection.cells.get(key);
      const row = ref.kind === 'existing' ? result.rows[ref.rowIndex] : undefined;
      const changed =
        ref.kind === 'existing'
          ? pendingChanges.updates[ref.rowIndex]
          : pendingChanges.inserts.find((r) => r.tempId === ref.tempId)?.values;
      for (const c of summary.cols) {
        if (!picked?.has(c)) continue;
        values.push(changed && names[c] in changed ? changed[names[c]] : row?.[c]);
      }
    }
    return aggregate(values, summary.cols.every((c) => isNumericDataType(result.columns[c].dataType)));
  }, [result, selection, summary, pendingChanges]);

  const scrollLeadIntoView = (sel: GridSelection) => {
    const box = scrollRef.current;
    if (!box || !sel.lead) return;
    const headHeight = box.querySelector('thead')?.offsetHeight ?? 0;
    // Row offsets are counted below the sticky header, which covers the top of the box.
    const top = order.rows.indexOf(sel.lead.row) * GRID_ROW_HEIGHT;
    const bottom = top + GRID_ROW_HEIGHT + headHeight;
    if (top < box.scrollTop) box.scrollTop = top;
    else if (bottom > box.scrollTop + box.clientHeight) box.scrollTop = bottom - box.clientHeight;

    const th = box.querySelector<HTMLElement>(`th[data-head-col="${sel.lead.col}"]`);
    if (!th || pinnedLeft.has(sel.lead.col)) return;
    if (th.offsetLeft - pinnedEnd < box.scrollLeft) box.scrollLeft = th.offsetLeft - pinnedEnd;
    else if (th.offsetLeft + th.offsetWidth > box.scrollLeft + box.clientWidth) {
      box.scrollLeft = th.offsetLeft + th.offsetWidth - box.clientWidth;
    }
  };

  useEffect(() => () => stopDragRef.current?.(), []);

  /** Follows the mouse until the button is released; scrolls while it is held past an edge. */
  const startDrag = (start: GridHit, startX: number, startY: number) => {
    stopDragRef.current?.();
    let x = startX;
    let y = startY;
    let last = `${start.row}/${start.col}`;
    const follow = () => {
      const box = scrollRef.current;
      if (!box) return;
      const rect = box.getBoundingClientRect();
      const top = rect.top + (box.querySelector('thead')?.offsetHeight ?? 0) + 2;
      const left = rect.left + ROWNUM_WIDTH + 2;
      const right = rect.left + box.clientWidth - 2;
      const bottom = rect.top + box.clientHeight - 2;
      if (y < top) box.scrollTop -= GRID_ROW_HEIGHT;
      else if (y > bottom) box.scrollTop += GRID_ROW_HEIGHT;
      if (start.kind === 'cell') {
        if (x < left) box.scrollLeft -= 30;
        else if (x > right) box.scrollLeft += 30;
      }
      const under = document
        .elementsFromPoint(Math.min(Math.max(x, left), right), Math.min(Math.max(y, top), bottom))
        .find((el) => box.contains(el) && el.closest('[data-row]'));
      const hit = hitFromElement(under ?? null, orderRef.current);
      if (!hit) return;
      if (start.kind === 'row') hit.col = start.col;
      const at = `${hit.row}/${hit.col}`;
      if (at === last) return;
      last = at;
      setSelection((sel) => extendSelection(sel, orderRef.current, { ...hit, kind: start.kind }));
    };
    const stop = () => {
      window.clearInterval(timer);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', stop);
      stopDragRef.current = null;
    };
    const onMove = (e: MouseEvent) => {
      if ((e.buttons & 1) === 0) {
        stop();
        return;
      }
      x = e.clientX;
      y = e.clientY;
      follow();
    };
    const timer = window.setInterval(follow, 50);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', stop);
    stopDragRef.current = stop;
  };

  const handleGridMouseDown = (e: React.MouseEvent) => {
    const el = e.target as Element;
    if (e.button !== 0 || el.closest('.editing')) return;
    const hit = hitFromElement(el, order);
    if (!hit) return;
    // Text selected elsewhere in the pane would otherwise win over the cells on Ctrl+C.
    window.getSelection()?.removeAllRanges();
    if (e.shiftKey) setSelection((sel) => extendSelection(sel, order, hit));
    else setSelection((sel) => startSelection(sel, order, hit, e.ctrlKey || e.metaKey));
    startDrag(hit, e.clientX, e.clientY);
  };

  const getCellMetaAndValue = useCallback(
    (target: SelectedCellTarget | null) => {
      if (!target || !result) return null;
      const col = result.columns[target.colIndex];
      if (!col) return null;
      const meta = colMetaMap.get(col.name);
      if (target.kind === 'insert') {
        const ins = pendingChanges.inserts.find((r) => r.tempId === target.tempId);
        if (!ins) return null;
        const hasValue = Object.prototype.hasOwnProperty.call(ins.values, col.name);
        const value = hasValue ? ins.values[col.name] : undefined;
        return {
          col,
          meta,
          value,
          hasValue,
          isDirty: false,
          isDeleted: false,
          editable: isEditableTable && col.editable,
          nullable: meta?.nullable ?? true,
          hasDefault: meta?.hasDefault ?? false,
        };
      }
      const isDeleted = Boolean(pendingChanges.deletes[target.rowIndex]);
      const upd = pendingChanges.updates[target.rowIndex];
      const isDirty =
        !isDeleted && upd !== undefined && Object.prototype.hasOwnProperty.call(upd, col.name);
      const value = isDirty ? upd[col.name] : result.rows[target.rowIndex]?.[target.colIndex];
      return {
        col,
        meta,
        value,
        hasValue: true,
        isDirty,
        isDeleted,
        editable: isEditableTable && col.editable && !isDeleted,
        nullable: meta?.nullable ?? true,
        hasDefault: false,
      };
    },
    [result, colMetaMap, pendingChanges, isEditableTable],
  );

  const selectedInfo = useMemo(
    () => getCellMetaAndValue(selectedCell),
    [selectedCell, getCellMetaAndValue],
  );

  // Sync Value Editor draft whenever selected cell or its effective value changes.
  useEffect(() => {
    if (!selectedInfo) {
      setValueDraft('');
      setValueError(null);
      return;
    }
    const v = selectedInfo.value;
    if (v === null || v === undefined) {
      setValueDraft('');
    } else if (typeof v === 'object') {
      try {
        setValueDraft(JSON.stringify(v, null, 2));
      } catch {
        setValueDraft(String(v));
      }
    } else {
      setValueDraft(String(v));
    }
    setValueError(null);
  }, [
    selectedCell?.kind,
    selectedCell?.colIndex,
    selectedCell?.kind === 'existing' ? selectedCell.rowIndex : selectedCell?.tempId,
    selectedInfo?.value,
  ]);

  const openEditorForCell = useCallback(
    (target: SelectedCellTarget, typed?: string) => {
      if (!result || !isEditableTable) return;
      const info = getCellMetaAndValue(target);
      if (!info || !info.editable) return;

      const rawText =
        info.value === null || info.value === undefined
          ? ''
          : typeof info.value === 'object'
            ? JSON.stringify(info.value)
            : String(info.value);

      // JSON/ARRAY or multiline text automatically opens right Value Editor panel!
      if (isJSONDataType(info.col.dataType) || isArrayDataType(info.col.dataType) || (typed === undefined && rawText.includes('\n'))) {
        setEditing(null);
        setSelectedCell(target);
        setShowValuePanel(true);
        window.requestAnimationFrame(() => {
          valueTextareaRef.current?.focus();
        });
        return;
      }

      const initialUnsetOrNull =
        (target.kind === 'insert' && !info.hasValue) || info.value === null;

      skipBlurCommitRef.current = false;
      setSelectedCell(target);
      setEditing({
        kind: target.kind,
        rowIndex: target.kind === 'existing' ? target.rowIndex : undefined,
        tempId: target.kind === 'insert' ? target.tempId : undefined,
        colIndex: target.colIndex,
        colName: info.col.name,
        dataType: info.col.dataType,
        isBool: isBoolDataType(info.col.dataType),
        nullable: info.nullable,
        hasDefault: info.hasDefault,
        initialUnsetOrNull,
        touched: typed !== undefined,
        currentValue: info.value,
        hasCurrentValue: info.hasValue,
        draftText: typed ?? rawText,
        validationError: null,
      });
    },
    [result, isEditableTable, getCellMetaAndValue],
  );

  // Dynamically flip/align floating in-cell pills so they never clip under sticky thead, sticky rownum, or container edges.
  const positionFloatingOverlay = useCallback((el: HTMLDivElement | null, isActionsBar: boolean) => {
    if (!el) return;
    const container = scrollRef.current;
    const td = el.parentElement;
    if (!container || !td) return;

    const cRect = container.getBoundingClientRect();
    const tdRect = td.getBoundingClientRect();
    const theadHeight = container.querySelector('thead')?.getBoundingClientRect().height ?? 34;

    if (isActionsBar) {
      const spaceBelow = cRect.bottom - tdRect.bottom;
      const spaceAbove = tdRect.top - (cRect.top + theadHeight);
      if (spaceBelow < 34 && spaceAbove >= 32) {
        el.classList.add('flip-up');
      } else {
        el.classList.remove('flip-up');
      }
    }

    const spaceRight = cRect.right - tdRect.left;
    const spaceLeft = tdRect.right - (cRect.left + 52);
    if (spaceRight < 155 && spaceLeft >= 140) {
      el.classList.add('align-right');
    } else {
      el.classList.remove('align-right');
    }
  }, []);

  const commitSpecialForEdit = (value: unknown | undefined, ed: InCellEditState) => {
    skipBlurCommitRef.current = true;
    if (ed.kind === 'existing' && ed.rowIndex !== undefined) {
      onUpdateCell(ed.rowIndex, ed.colName, ed.colIndex, value);
    } else if (ed.kind === 'insert' && ed.tempId !== undefined) {
      onUpdateInsertCell(ed.tempId, ed.colName, value);
    }
    setEditing(null);
    rootRef.current?.focus();
  };

  const commitInCellDraft = (ed: InCellEditState): boolean => {
    const validated = validateTypedValue(ed.draftText, ed.dataType);
    if (!validated.ok) {
      setEditing({ ...ed, validationError: validated.error });
      return false;
    }
    commitSpecialForEdit(validated.value, ed);
    return true;
  };

  const moveToAdjacentEditableCol = (ed: InCellEditState, dir: 1 | -1) => {
    if (!result) return;
    let at = order.cols.indexOf(ed.colIndex) + dir;
    while (at >= 0 && at < order.cols.length) {
      const nextCol = order.cols[at];
      if (result.columns[nextCol].editable) {
        const nextTarget: SelectedCellTarget =
          ed.kind === 'existing' && ed.rowIndex !== undefined
            ? {
                kind: 'existing',
                rowIndex: ed.rowIndex,
                colIndex: nextCol,
                colName: result.columns[nextCol].name,
                dataType: result.columns[nextCol].dataType,
              }
            : {
                kind: 'insert',
                tempId: ed.tempId!,
                colIndex: nextCol,
                colName: result.columns[nextCol].name,
                dataType: result.columns[nextCol].dataType,
              };
        window.requestAnimationFrame(() => openEditorForCell(nextTarget));
        return;
      }
      at += dir;
    }
  };

  const moveEditWithTab = (ed: InCellEditState, dir: 1 | -1) => {
    if (!result) return;
    if (!ed.touched && ed.initialUnsetOrNull) {
      skipBlurCommitRef.current = true;
      setEditing(null);
      moveToAdjacentEditableCol(ed, dir);
      return;
    }
    if (!commitInCellDraft(ed)) return;
    moveToAdjacentEditableCol(ed, dir);
  };

  const handleApplyValueEditor = () => {
    if (!selectedCell || !selectedInfo || !selectedInfo.editable) return;
    const validated = validateTypedValue(valueDraft, selectedInfo.col.dataType);
    if (!validated.ok) {
      setValueError(validated.error);
      return;
    }
    setValueError(null);
    if (selectedCell.kind === 'existing') {
      onUpdateCell(selectedCell.rowIndex, selectedInfo.col.name, selectedCell.colIndex, validated.value);
    } else {
      onUpdateInsertCell(selectedCell.tempId, selectedInfo.col.name, validated.value);
    }
  };

  const handleValueSpecial = (value: unknown | undefined) => {
    if (!selectedCell || !selectedInfo || !selectedInfo.editable) return;
    setValueError(null);
    if (selectedCell.kind === 'existing') {
      onUpdateCell(selectedCell.rowIndex, selectedInfo.col.name, selectedCell.colIndex, value);
    } else {
      onUpdateInsertCell(selectedCell.tempId, selectedInfo.col.name, value);
    }
  };

  const handleFormatValueJSON = (pretty: boolean) => {
    try {
      const parsed = JSON.parse(valueDraft);
      setValueDraft(pretty ? JSON.stringify(parsed, null, 2) : JSON.stringify(parsed));
      setValueError(null);
    } catch {
      setValueError('Invalid JSON syntax.');
    }
  };

  const handleCopyText = async (text: string, isPreview = false, toastLabel?: string) => {
    try {
      await navigator.clipboard.writeText(text);
      if (toastLabel) {
        flashCopyToast(toastLabel);
      } else if (isPreview) {
        setPreviewCopied(true);
        window.setTimeout(() => setPreviewCopied(false), 1200);
      } else {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1200);
      }
    } catch {
      if (toastLabel) {
        flashCopyToast('Clipboard blocked');
      }
    }
  };

  const getRowDataForTarget = useCallback(
    (target: SelectedCellTarget): { effectiveRow: unknown[]; originalRow?: unknown[] } | null => {
      if (!result) return null;
      if (target.kind === 'insert') {
        const ins = pendingChanges.inserts.find((r) => r.tempId === target.tempId);
        if (!ins) return null;
        const effectiveRow = result.columns.map((c) =>
          Object.prototype.hasOwnProperty.call(ins.values, c.name) ? ins.values[c.name] : undefined,
        );
        return { effectiveRow };
      }
      const orig = result.rows[target.rowIndex];
      if (!orig) return null;
      const upd = pendingChanges.updates[target.rowIndex];
      const effectiveRow = result.columns.map((c, i) =>
        upd && Object.prototype.hasOwnProperty.call(upd, c.name) ? upd[c.name] : orig[i],
      );
      return { effectiveRow, originalRow: orig };
    },
    [result, pendingChanges],
  );

  const headMenuItems = (colIndex: number): { label: string; run: () => void }[] => {
    const name = result?.columns[colIndex].name ?? '';
    const pinned = pinnedCols.has(colIndex);
    const items = [
      { label: 'Sort', run: () => sortColumn(colIndex, false) },
      { label: 'Add to Sorting (Alt+click)', run: () => sortColumn(colIndex, true) },
      {
        label: pinned ? 'Unpin Column' : 'Pin Column',
        run: () =>
          setPinnedCols((prev) => new Set(pinned ? [...prev].filter((c) => c !== colIndex) : [...prev, colIndex])),
      },
      { label: 'Copy Name', run: () => void handleCopyText(name, false, 'Copied name') },
    ];
    if (visibleColumnsMeta.length > 1) {
      items.push({ label: 'Hide Column', run: () => setHiddenCols((prev) => new Set([...prev, name])) });
    }
    if (colOrder || pinnedCols.size > 0) {
      items.push({
        label: 'Reset Order and Pins',
        run: () => {
          setColOrder(null);
          setPinnedCols(new Set());
        },
      });
    }
    return items;
  };

  /** The rows that the foreign keys on a cell's column point to. */
  const foreignRowsOf = (target: SelectedCellTarget): RelatedRows[] => {
    const keys = result?.table?.foreignKeys.filter((k) => k.columns.includes(target.colName)) ?? [];
    const row = keys.length > 0 ? getRowDataForTarget(target)?.effectiveRow : undefined;
    if (!result || !row) return [];
    return keys.map((k) => relatedRows(k, result.columns, row)).filter((r): r is RelatedRows => r !== null);
  };

  const handleGridContextMenu = (e: React.MouseEvent) => {
    const el = e.target as Element;
    if (el.closest('.editing')) return;
    const hit = hitFromElement(el, order);
    const col = hit ? result?.columns[hit.col] : undefined;
    if (!hit || !col) return;
    e.preventDefault();
    // A right click inside the selection keeps it, so the menu acts on all of it.
    const inside = hit.kind === 'row' ? summary.rows.includes(hit.row) : isHitSelected(selection, order, hit);
    if (!inside) setSelection(startSelection(selection, order, hit, false));
    setGridCtxMenu({
      x: e.clientX,
      y: e.clientY,
      target: {
        ...parseRowKey(hit.row),
        colIndex: hit.col,
        colName: col.name,
        dataType: col.dataType,
      },
    });
  };

  // Keep the context menu, whose height depends on what is selected, inside the window.
  useLayoutEffect(() => {
    const menu = gridCtxMenuRef.current;
    if (!menu || !gridCtxMenu) return;
    const left = Math.max(8, Math.min(gridCtxMenu.x, window.innerWidth - menu.offsetWidth - 8));
    menu.style.left = `${left}px`;
    menu.style.top = `${Math.max(8, Math.min(gridCtxMenu.y, window.innerHeight - menu.offsetHeight - 8))}px`;
    menu.classList.toggle('sub-left', left + menu.offsetWidth + 200 > window.innerWidth);
    for (const sub of menu.querySelectorAll<HTMLElement>('.context-submenu')) {
      sub.style.display = 'flex';
      sub.style.top = '-5px';
      const overflow = sub.getBoundingClientRect().bottom - (window.innerHeight - 8);
      if (overflow > 0) sub.style.top = `${-5 - overflow}px`;
      sub.style.display = '';
    }
  }, [gridCtxMenu]);

  const cellPlainText = (target: SelectedCellTarget): string => {
    const info = getCellMetaAndValue(target);
    if (!info) return '';
    if (!info.hasValue) return 'DEFAULT';
    return info.value === null ? 'NULL' : formatCellPlainText(info.value);
  };

  const targetAt = (row: string, col: number): SelectedCellTarget => ({
    ...parseRowKey(row),
    colIndex: col,
    colName: result?.columns[col]?.name ?? '',
    dataType: result?.columns[col]?.dataType ?? '',
  });

  /** One cell is copied as its value; more are copied as tab-separated text. */
  const copySelection = () => {
    if (!result || summary.cellCount === 0) return;
    if (summary.cellCount === 1) {
      void handleCopyText(cellPlainText(targetAt(summary.rows[0], summary.cols[0])), false, 'Copied cell');
      return;
    }
    const text = selectionToTSV(selection, summary, (row, col) =>
      // A NULL is an empty field here, as in the CSV and TSV exports.
      formatCellPlainText(getCellMetaAndValue(targetAt(row, col))?.value ?? undefined),
    );
    void handleCopyText(text, false, `Copied ${summary.cellCount} cells`);
  };

  const selectedExportRows = (): ExportRow[] =>
    summary.rows.flatMap((key) => {
      const col = result?.columns[0];
      if (!col) return [];
      const row = getRowDataForTarget({
        ...parseRowKey(key),
        colIndex: 0,
        colName: col.name,
        dataType: col.dataType,
      });
      return row ? [row] : [];
    });

  const rowsLabel = (n: number) => (n === 1 ? 'row' : `${n} rows`);

  const copySelectedRows = (format: RowFormat) => {
    if (!result) return;
    const rows = selectedExportRows();
    if (rows.length === 0) return;
    const label = ROW_FORMATS.find((f) => f.id === format)?.label ?? format;
    void handleCopyText(buildRowsText(format, result, rows), false, `Copied ${rowsLabel(rows.length)} as ${label}`);
  };

  const downloadSelectedRows = (format: RowFormat) => {
    const rows = selectedExportRows();
    const spec = ROW_FORMATS.find((f) => f.id === format);
    if (!result || !spec || rows.length === 0) return;
    triggerBlobDownload(
      new Blob([buildRowsText(format, result, rows)], { type: `${spec.mime};charset=utf-8` }),
      `${result.table?.name || 'grid_export'}_selected${spec.suffix}`,
    );
  };

  const selectedRefs = useMemo(() => {
    const existing: number[] = [];
    const inserts: string[] = [];
    for (const key of summary.rows) {
      const ref = parseRowKey(key);
      if (ref.kind === 'existing') existing.push(ref.rowIndex);
      else inserts.push(ref.tempId);
    }
    return { existing, inserts };
  }, [summary]);
  // Deleting again restores, once every selected row is marked as deleted.
  const selectedAllDeleted =
    selectedRefs.inserts.length === 0 &&
    selectedRefs.existing.length > 0 &&
    selectedRefs.existing.every((idx) => pendingChanges.deletes[idx]);

  const deleteSelectedRows = () => {
    if (!isEditableTable || applying) return;
    if (selectedRefs.existing.length > 0) onSetRowsDeleted(selectedRefs.existing, !selectedAllDeleted);
    if (selectedRefs.inserts.length > 0) {
      onRemoveInsertRows(selectedRefs.inserts);
      if (selectedRefs.existing.length === 0) setSelection(EMPTY_SELECTION);
    }
  };

  /** The selected cells that can be NULL, or with 'default' set to DEFAULT. */
  const settableSelection = (to: 'null' | 'default'): CellEdits => {
    const edits: CellEdits = { existing: [], inserts: [] };
    if (!result || !isEditableTable) return edits;
    const cols = summary.cols.filter((c) => {
      const col = result.columns[c];
      const meta = colMetaMap.get(col.name);
      return col.editable && ((meta?.nullable ?? true) || (to === 'default' && meta?.hasDefault === true));
    });
    for (const key of summary.rows) {
      const ref = parseRowKey(key);
      for (const colIndex of cols) {
        if (!isCellSelected(selection, key, colIndex)) continue;
        if (ref.kind === 'insert') {
          edits.inserts.push({ tempId: ref.tempId, colName: result.columns[colIndex].name });
        } else if (!pendingChanges.deletes[ref.rowIndex]) {
          edits.existing.push({ rowIndex: ref.rowIndex, colIndex });
        }
      }
    }
    return edits;
  };

  const handleCurrentGridExport = (format: 'csv' | 'json' | 'sql' | 'tsv' | 'md') => {
    if (!result) return;
    setShowExportMenu(false);
    setExportFormat(format);
    const baseName = result.table?.name || 'grid_export';
    if (format === 'csv') {
      triggerBlobDownload(
        new Blob([buildCSVFromGrid(result)], { type: 'text/csv;charset=utf-8' }),
        `${baseName}.csv`,
      );
    } else if (format === 'json') {
      triggerBlobDownload(
        new Blob([buildJSONFromGrid(result)], { type: 'application/json;charset=utf-8' }),
        `${baseName}.json`,
      );
    } else if (format === 'sql') {
      triggerBlobDownload(
        new Blob([buildSQLInsertsFromGrid(result)], { type: 'text/sql;charset=utf-8' }),
        `${baseName}_inserts.sql`,
      );
    } else if (format === 'tsv') {
      triggerBlobDownload(
        new Blob([buildDelimitedFromGrid(result, '\t')], { type: 'text/tab-separated-values;charset=utf-8' }),
        `${baseName}.tsv`,
      );
    } else {
      triggerBlobDownload(
        new Blob([buildMarkdownFromGrid(result)], { type: 'text/markdown;charset=utf-8' }),
        `${baseName}.md`,
      );
    }
  };

  const duplicateSelectedRows = () => {
    if (!result || !onDuplicateRows || !isEditableTable || applying) return;
    const copies = selectedExportRows().map(({ effectiveRow }) => {
      const values: Record<string, unknown> = {};
      result.columns.forEach((col, i) => {
        const meta = colMetaMap.get(col.name);
        // Skip auto-generated primary key columns so PostgreSQL assigns a fresh PK.
        if (meta?.isPrimaryKey && meta?.hasDefault) return;
        if (effectiveRow[i] !== undefined) values[col.name] = effectiveRow[i];
      });
      return values;
    });
    if (copies.length === 0) return;
    onDuplicateRows(copies);
    flashCopyToast(`Duplicated ${rowsLabel(copies.length)} (staged NEW)`);
  };

  // Full Grid keyboard navigation + DataGrip shortcuts (Ctrl+D, Delete/Ctrl+Y, Alt+Insert, Ctrl+Enter, Ctrl+Shift+C, Ctrl+F, Ctrl+B)
  const handleGridKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!result || editing || gridCtxMenu) return;
    const tag = (e.target as HTMLElement).tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON') return;

    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();

    // Shortcuts with Ctrl+Alt go by the key's place: with AltGr held it types something else.
    if (mod && e.altKey && (e.code === 'KeyN' || e.code === 'KeyD')) {
      e.preventDefault();
      const toNull = e.code === 'KeyN';
      const edits = settableSelection(toNull ? 'null' : 'default');
      if (edits.existing.length + edits.inserts.length > 0) onSetCellsTo(edits, toNull ? null : undefined);
      return;
    }
    if (mod && e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      if (!canPaginate || !onChangePage || running) return;
      if (e.key === 'ArrowUp' && page > 0) onChangePage(page - 1);
      if (e.key === 'ArrowDown' && hasNextPage) onChangePage(page + 1);
      return;
    }

    if (mod && key === 'f') {
      e.preventDefault();
      if (isTableTab && whereInputRef.current) {
        whereInputRef.current.focus();
        whereInputRef.current.select();
      } else {
        setShowSearchBar(true);
        window.requestAnimationFrame(() => quickFilterInputRef.current?.focus());
      }
      return;
    }

    if (mod && key === 'b' && onViewDDL) {
      e.preventDefault();
      onViewDDL();
      return;
    }

    if (e.ctrlKey && !e.altKey && key === 'q' && onQuickDoc) {
      e.preventDefault();
      onQuickDoc(selectedCell?.colName);
      return;
    }

    if (mod && key === 'd' && selectedCell && isEditableTable) {
      e.preventDefault();
      duplicateSelectedRows();
      return;
    }

    if (e.altKey && e.key === 'Insert' && isEditableTable) {
      e.preventDefault();
      onAddRow();
      return;
    }

    if (mod && key === 'enter' && isEditableTable && pendingCounts.total > 0 && !applying) {
      e.preventDefault();
      onApplyChanges();
      return;
    }

    if (mod && key === 'a' && !transpose) {
      e.preventDefault();
      setSelection(selectAll(selection, order));
      return;
    }

    if (mod && e.shiftKey && key === 'c' && selectedCell) {
      e.preventDefault();
      copySelectedRows('insert');
      return;
    }

    if (mod && key === 'c' && selectedCell) {
      if (!window.getSelection()?.toString()) {
        e.preventDefault();
        copySelection();
      }
      return;
    }

    if ((e.key === 'Delete' || (mod && key === 'y')) && selectedCell && isEditableTable) {
      e.preventDefault();
      deleteSelectedRows();
      return;
    }

    if (!selectedCell) return;

    if (e.key === 'Tab' && !mod && !e.altKey && !transpose) {
      const next = tabSelection(selection, order, e.shiftKey ? -1 : 1);
      if (next) {
        e.preventDefault();
        setSelection(next);
        scrollLeadIntoView(next);
      }
      return;
    }

    if (e.key === 'F4') {
      e.preventDefault();
      const related = foreignRowsOf(selectedCell)[0];
      if (related) onOpenRelated?.(related);
      return;
    }

    if (e.key === 'Enter' || e.key === 'F2') {
      e.preventDefault();
      openEditorForCell(selectedCell);
      return;
    }

    if (e.key === ' ' && selectedInfo?.editable && isBoolDataType(selectedInfo.col.dataType)) {
      e.preventDefault();
      const next = !(selectedInfo.value === true || selectedInfo.value === 'true');
      if (selectedCell.kind === 'existing') {
        onUpdateCell(selectedCell.rowIndex, selectedInfo.col.name, selectedCell.colIndex, next);
      } else {
        onUpdateInsertCell(selectedCell.tempId, selectedInfo.col.name, next);
      }
      return;
    }

    if (e.key === 'Escape') {
      setSelectedCell(selectedCell);
      return;
    }

    const pageRows = Math.max(1, Math.floor((scrollRef.current?.clientHeight ?? 0) / GRID_ROW_HEIGHT) - 2);
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [0, -1],
      ArrowRight: [0, 1],
      ArrowUp: [-1, 0],
      ArrowDown: [1, 0],
      PageUp: [-pageRows, 0],
      PageDown: [pageRows, 0],
      Home: [mod ? -Infinity : 0, -Infinity],
      End: [mod ? Infinity : 0, Infinity],
    };
    const move = moves[e.key];
    if (move) {
      e.preventDefault();
      const next = moveSelection(selection, order, move[0], move[1], e.shiftKey);
      setSelection(next);
      scrollLeadIntoView(next);
      return;
    }

    const typed = typedCharacter(e.nativeEvent);
    if (typed !== null && selectedInfo?.editable) {
      e.preventDefault();
      openEditorForCell(selectedCell, typed);
    }
  };

  const previewSQL = useMemo(() => {
    if (!showPreviewModal || !result?.table) return '';
    return buildPreviewSQL(result.table, result.rows, result.columns, pendingChanges);
  }, [showPreviewModal, result, pendingChanges]);

  if (running && !result && !error) {
    return (
      <div className="results-pane">
        <div className="results-empty">
          <span className="spinner" style={{ width: 18, height: 18 }} />
          <span>Executing query… ({formatDuration(elapsedMs)})</span>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="results-pane">
        <div className="results-error-box">
          <div className="results-error-header">
            {error.sqlState && <span className="sqlstate-badge">{error.sqlState}</span>}
            <span>{error.code === 'QUERY_CANCELLED' ? 'Query Cancelled' : error.code}</span>
          </div>
          <div className="results-error-msg">{error.message}</div>
          {(error.detail || error.hint || error.position) && (
            <div className="results-error-meta">
              {error.detail && <div>Detail: {error.detail}</div>}
              {error.hint && <div>Hint: {error.hint}</div>}
              {error.position ? <div>Position: {error.position}</div> : null}
            </div>
          )}
        </div>
      </div>
    );
  }

  if (!result) {
    return (
      <div className="results-pane">
        <div className="results-empty">
          <span>Execute a query with Ctrl+Enter / Cmd+Enter</span>
          <span style={{ fontSize: 11 }}>
            or click any table in the Database Explorer to inspect and edit rows.
          </span>
        </div>
      </div>
    );
  }

  const isNonRowStatement = result.columns.length === 0;
  const filterActive = quickFilter.trim().length > 0 || activeColFilterCount > 0;
  const pageSize = result.limit || 500;
  const startRowNum = result.rowCount > 0 ? page * pageSize + 1 : 0;
  const endRowNum = page * pageSize + result.rowCount;
  const hasNextPage = Boolean(result.truncated || (totalRowCount != null && endRowNum < totalRowCount));
  const totalDisplay = countingRows
    ? '…'
    : totalRowCount != null
      ? String(totalRowCount)
      : result.truncated
        ? `${endRowNum + 1}+`
        : String(endRowNum);
  const selectedPlainText = selectedInfo
    ? selectedCell?.kind === 'insert' && !selectedInfo.hasValue
      ? 'DEFAULT'
      : selectedInfo.value === null
        ? 'NULL'
        : formatCellPlainText(selectedInfo.value)
    : '';
  const selectedCanFormatJSON =
    selectedInfo !== null &&
    (isJSONDataType(selectedInfo.col.dataType) || isArrayDataType(selectedInfo.col.dataType));

  const formatLabel =
    exportFormat === 'csv'
      ? 'CSV'
      : exportFormat === 'json'
        ? 'JSON'
        : exportFormat === 'sql'
          ? 'SQL'
          : exportFormat === 'tsv'
            ? 'TSV'
            : 'MD';

  return (
    <div className="results-pane" ref={rootRef} tabIndex={-1} onKeyDown={handleGridKeyDown}>
      {explainPlan && (
        <div className="grid-toolbar">
          <div className="grid-toolbar-left">
            <span className="edit-badge editable">Visual Execution Plan</span>
          </div>
          <div className="grid-toolbar-right">
            <div className="redis-view-toggle">
              <button
                type="button"
                className={`redis-view-btn${planMode === 'tree' ? ' active' : ''}`}
                onClick={() => setPlanMode('tree')}
              >
                Plan Tree
              </button>
              <button
                type="button"
                className={`redis-view-btn${planMode === 'grid' ? ' active' : ''}`}
                onClick={() => setPlanMode('grid')}
              >
                Raw JSON
              </button>
            </div>
          </div>
        </div>
      )}
      {!isNonRowStatement && !explainPlan && (
        <div className="grid-toolbar dg-grid-toolbar">
          <div className="grid-toolbar-left">
            {onRefresh && (
              <button
                type="button"
                className="btn btn-icon btn-ghost dg-tb-btn"
                onClick={onRefresh}
                disabled={running}
                title="Reload page (Ctrl+F5)"
              >
                <RefreshIcon size={13} />
              </button>
            )}
            {running && onCancel ? (
              <button
                type="button"
                className="btn btn-icon btn-danger dg-tb-btn"
                onClick={onCancel}
                title="Stop query"
              >
                <StopIcon size={10} />
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-icon btn-ghost dg-tb-btn"
                disabled
                title="No active query"
              >
                <StopIcon size={10} />
              </button>
            )}

            <span className="toolbar-sep" />

            {isEditableTable && (
              <>
                <button
                  type="button"
                  className="btn btn-icon btn-ghost dg-tb-btn"
                  onClick={onAddRow}
                  disabled={applying}
                  title="Add New Row (Alt+Insert)"
                  aria-label="Add Row"
                >
                  <PlusIcon size={13} />
                </button>
                <button
                  type="button"
                  className="btn btn-icon btn-ghost dg-tb-btn"
                  disabled={applying || !selectedCell}
                  onClick={deleteSelectedRows}
                  title={
                    !selectedCell
                      ? 'Select a row to delete (Delete)'
                      : `${selectedAllDeleted ? 'Restore' : 'Delete'} ${rowsLabel(summary.rows.length)} (Delete / Ctrl+Y)`
                  }
                  aria-label="Delete or Restore Row"
                >
                  {selectedAllDeleted ? <UndoIcon size={12} /> : <MinusIcon size={13} />}
                </button>
                <button
                  type="button"
                  className="btn btn-icon btn-ghost dg-tb-btn"
                  disabled={applying || pendingCounts.total === 0}
                  onClick={() => {
                    setEditing(null);
                    onRevertChanges();
                  }}
                  title="Revert pending changes"
                  aria-label="Revert"
                >
                  <UndoIcon size={12} />
                </button>
                <button
                  type="button"
                  className={`btn btn-icon dg-tb-btn${pendingCounts.total > 0 ? ' btn-execute' : ' btn-ghost'}`}
                  disabled={applying || pendingCounts.total === 0}
                  onClick={onApplyChanges}
                  title="Submit changes (Ctrl+Enter / Ctrl+S)"
                  aria-label="Submit"
                >
                  {applying ? (
                    <span className="spinner" style={{ borderTopColor: '#fff' }} />
                  ) : (
                    <SubmitUpIcon size={12} />
                  )}
                </button>
                {onDuplicateRows && (
                  <button
                    type="button"
                    className="btn btn-icon btn-ghost dg-tb-btn"
                    disabled={applying || !selectedCell}
                    onClick={duplicateSelectedRows}
                    title="Duplicate Row (Ctrl+D)"
                    aria-label="Duplicate Row"
                  >
                    <DuplicateIcon size={12} />
                  </button>
                )}
              </>
            )}

            {pendingCounts.total > 0 && (
              <>
                <span className="pending-badge">{formatPendingSummary(pendingCounts)}</span>
                <button
                  type="button"
                  className="btn"
                  style={{ height: 22, padding: '0 6px', fontSize: 11 }}
                  onClick={() => setShowPreviewModal(true)}
                  disabled={applying}
                  title="Preview DML SQL transaction"
                >
                  <EyeIcon size={11} />
                  <span>DML</span>
                </button>
              </>
            )}

            <span className="toolbar-sep" />

            {isTableTab && (
            <span className="dg-tx-label" title={isEditableTable ? `Editable table ${result.table?.schema}.${result.table?.name}` : result.table?.readOnlyReason ?? 'Read-only query'}>
              Tx: Auto
            </span>
            )}

            {onViewDDL && (
              <button
                type="button"
                className="btn btn-ghost dg-text-btn"
                onClick={onViewDDL}
                title="View table DDL (Ctrl+B)"
              >
                DDL
              </button>
            )}

            <button
              type="button"
              className={`btn btn-icon btn-ghost dg-tb-btn${showSearchBar ? ' active-tb' : ''}`}
              onClick={() => {
                setShowSearchBar((v) => !v);
                window.requestAnimationFrame(() => quickFilterInputRef.current?.focus());
              }}
              title="Toggle quick search bar (Ctrl+F)"
            >
              <SearchIcon size={13} />
            </button>

            <button
              type="button"
              className={`btn btn-icon btn-ghost dg-tb-btn${transpose ? ' active-tb' : ''}`}
              onClick={() => setTranspose((v) => !v)}
              title="Transpose view (rows as columns)"
            >
              <TransposeIcon size={13} />
            </button>

            <button
              type="button"
              className={`btn btn-icon btn-ghost dg-tb-btn${showValuePanel ? ' active-tb' : ''}`}
              onClick={() => setShowValuePanel((v) => !v)}
              title="Toggle right Value Editor panel"
            >
              <SidebarRightIcon size={13} />
            </button>

            {showSearchBar && (
              <div className="grid-filter-box">
                <SearchIcon size={11} />
                <input
                  ref={quickFilterInputRef}
                  type="text"
                  className="input grid-filter-input"
                  placeholder="Find in grid…"
                  value={quickFilter}
                  onChange={(e) => setQuickFilter(e.target.value)}
                />
                {quickFilter && (
                  <button
                    type="button"
                    className="grid-filter-clear"
                    onClick={() => setQuickFilter('')}
                    aria-label="Clear search"
                  >
                    <CloseIcon size={10} />
                  </button>
                )}
              </div>
            )}

            {activeColFilterCount > 0 && (
              <button
                type="button"
                className="dg-active-filter-chip"
                onClick={() => setColumnFilters({})}
                title="Clear all local column filters"
              >
                <FilterIcon size={10} />
                <span>{activeColFilterCount} filter{activeColFilterCount > 1 ? 's' : ''}</span>
                <CloseIcon size={9} />
              </button>
            )}
          </div>

          <div className="grid-toolbar-right">
            <div className="export-dropdown" ref={exportMenuRef}>
              <button
                type="button"
                className="btn btn-ghost dg-text-btn"
                onClick={() => setShowExportMenu((v) => !v)}
                disabled={exporting}
                title="Select export format"
              >
                <span>{formatLabel}</span>
                <ChevronDownIcon size={10} />
              </button>
              {showExportMenu && (
                <div className="export-menu" role="menu">
                  {summary.rows.length > 0 && !transpose && (
                    <>
                      {ROW_FORMATS.filter((f) => !f.existingOnly || selectedRefs.existing.length > 0).map((f) => (
                        <button
                          key={f.id}
                          type="button"
                          className="export-menu-item"
                          onClick={() => {
                            setShowExportMenu(false);
                            downloadSelectedRows(f.id);
                          }}
                        >
                          Selected {rowsLabel(summary.rows.length)} — {f.label}
                        </button>
                      ))}
                      <div className="export-menu-divider" />
                    </>
                  )}
                  <button
                    type="button"
                    className="export-menu-item"
                    onClick={() => handleCurrentGridExport('csv')}
                  >
                    Current Grid — CSV (.csv)
                  </button>
                  <button
                    type="button"
                    className="export-menu-item"
                    onClick={() => handleCurrentGridExport('json')}
                  >
                    Current Grid — JSON (.json)
                  </button>
                  <button
                    type="button"
                    className="export-menu-item"
                    onClick={() => handleCurrentGridExport('sql')}
                  >
                    Current Grid — SQL Inserts (.sql)
                  </button>
                  <button
                    type="button"
                    className="export-menu-item"
                    onClick={() => handleCurrentGridExport('tsv')}
                  >
                    Current Grid — TSV (.tsv)
                  </button>
                  <button
                    type="button"
                    className="export-menu-item"
                    onClick={() => handleCurrentGridExport('md')}
                  >
                    Current Grid — Markdown (.md)
                  </button>
                  <div className="export-menu-divider" />
                  <button
                    type="button"
                    className="export-menu-item"
                    disabled={!canFullExport}
                    onClick={() => {
                      setShowExportMenu(false);
                      onFullExport('csv');
                    }}
                  >
                    Full Query / Table — CSV (.csv)
                  </button>
                  <button
                    type="button"
                    className="export-menu-item"
                    disabled={!canFullExport}
                    onClick={() => {
                      setShowExportMenu(false);
                      onFullExport('json');
                    }}
                  >
                    Full Query / Table — JSON (.json)
                  </button>
                </div>
              )}
            </div>

            <button
              type="button"
              className="btn btn-icon btn-ghost dg-tb-btn"
              disabled={exporting}
              onClick={() => handleCurrentGridExport(exportFormat)}
              title={`Export current grid as ${formatLabel}`}
            >
              {exporting ? <span className="spinner" /> : <DownloadIcon size={13} />}
            </button>

            <div className="export-dropdown" ref={colMenuRef}>
              <button
                type="button"
                className={`btn btn-icon btn-ghost dg-tb-btn${hiddenCols.size > 0 ? ' active-tb' : ''}`}
                onClick={() => setShowColMenu((v) => !v)}
                title="Show / hide columns"
              >
                <EyeIcon size={13} />
              </button>
              {showColMenu && (
                <div className="export-menu col-vis-menu" role="menu">
                  <div className="context-menu-header">Visible Columns</div>
                  {result.columns.map((c) => {
                    const visible = !hiddenCols.has(c.name);
                    return (
                      <label key={c.name} className="col-vis-item">
                        <input
                          type="checkbox"
                          checked={visible}
                          onChange={() => {
                            setHiddenCols((prev) => {
                              const next = new Set(prev);
                              if (visible && next.size < result.columns.length - 1) {
                                next.add(c.name);
                              } else {
                                next.delete(c.name);
                              }
                              return next;
                            });
                          }}
                        />
                        <span>{c.name}</span>
                      </label>
                    );
                  })}
                  {hiddenCols.size > 0 && (
                    <button
                      type="button"
                      className="export-menu-item"
                      onClick={() => setHiddenCols(new Set())}
                    >
                      Show all columns
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Live SQL WHERE / ORDER BY bar (Screenshot 3) */}
      {!isNonRowStatement && !explainPlan && isTableTab && onApplyWhereOrder && (
        <div className="grid-sql-filter-bar">
          <div className="grid-sql-filter-cell where">
            <FilterIcon size={12} />
            <input
              ref={whereInputRef}
              type="text"
              className="grid-sql-filter-input"
              placeholder="WHERE"
              value={whereDraft}
              onChange={(e) => setWhereDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  onApplyWhereOrder(whereDraft, orderDraft);
                } else if (e.key === 'Escape') {
                  setWhereDraft(whereClause);
                  rootRef.current?.focus();
                }
              }}
            />
            {whereDraft && (
              <button
                type="button"
                className="grid-filter-clear"
                title="Clear WHERE"
                onClick={() => {
                  setWhereDraft('');
                  onApplyWhereOrder('', orderDraft);
                }}
              >
                <CloseIcon size={10} />
              </button>
            )}
          </div>
          <div className="grid-sql-filter-cell order">
            <OrderByIcon size={12} />
            <input
              type="text"
              className="grid-sql-filter-input"
              placeholder="ORDER BY"
              value={orderDraft}
              onChange={(e) => setOrderDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  onApplyWhereOrder(whereDraft, orderDraft);
                } else if (e.key === 'Escape') {
                  setOrderDraft(orderByClause);
                  rootRef.current?.focus();
                }
              }}
            />
            {orderDraft && (
              <button
                type="button"
                className="grid-filter-clear"
                title="Clear ORDER BY"
                onClick={() => {
                  setOrderDraft('');
                  onApplyWhereOrder(whereDraft, '');
                }}
              >
                <CloseIcon size={10} />
              </button>
            )}
          </div>
        </div>
      )}

      {mutateError && (
        <div className="inline-banner error">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0, flex: 1 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
              {mutateError.sqlState && <span className="sqlstate-badge">{mutateError.sqlState}</span>}
              <span>
                {mutateError.code === 'ROW_CONFLICT' ? 'Row Conflict (409)' : mutateError.code}
              </span>
              <span style={{ fontWeight: 400 }}>— Pending changes preserved</span>
            </div>
            <div className="status-mono" style={{ fontSize: 11.5, wordBreak: 'break-word' }}>
              {mutateError.message}
              {mutateError.detail ? ` | Detail: ${mutateError.detail}` : ''}
              {mutateError.hint ? ` | Hint: ${mutateError.hint}` : ''}
            </div>
          </div>
          <button
            type="button"
            className="btn btn-icon btn-ghost"
            onClick={onDismissMutateError}
            aria-label="Dismiss error"
          >
            <CloseIcon size={11} />
          </button>
        </div>
      )}

      {exportError && (
        <div className="inline-banner error">
          <span className="status-mono" style={{ flex: 1 }}>
            Export failed: {exportError}
          </span>
          <button
            type="button"
            className="btn btn-icon btn-ghost"
            onClick={onDismissExportError}
            aria-label="Dismiss export error"
          >
            <CloseIcon size={11} />
          </button>
        </div>
      )}

      {applyNotice && (
        <div className="inline-banner success">
          <span style={{ flex: 1 }}>{applyNotice}</span>
          <button
            type="button"
            className="btn btn-icon btn-ghost"
            onClick={onDismissApplyNotice}
            aria-label="Dismiss notice"
          >
            <CloseIcon size={11} />
          </button>
        </div>
      )}

      {explainPlan && planMode === 'tree' ? (
        <ExplainPlanView plan={explainPlan} />
      ) : isNonRowStatement ? (
        <div style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
          <div className="results-dml-box">
            <div className="results-dml-title">{result.commandTag || 'Statement executed'}</div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              Affected rows:{' '}
              <strong className="status-mono" style={{ color: 'var(--text-primary)' }}>
                {result.affectedRows ?? 0}
              </strong>{' '}
              · Completed in{' '}
              <span className="status-mono">{formatDuration(result.durationMs)}</span>
            </div>
          </div>
        </div>
      ) : (
        <div className="results-split">
          <div className="grid-container" ref={scrollRef}>
            {transpose ? (
              <table className="grid-table grid-transposed">
                <thead className="grid-thead">
                  <tr>
                    <th className="grid-th">Column</th>
                    {tableRows.slice(0, 60).map((row, idx) => (
                      <th key={row.id} className="grid-th" style={{ minWidth: 140 }}>
                        #{startRowNum + idx}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {visibleColumnsMeta.map(({ col, colIndex }) => (
                    <tr key={col.name} className="grid-row">
                      <td className="grid-td grid-td-rownum" style={{ width: 180, textAlign: 'left', paddingLeft: 10 }}>
                        {col.name}
                      </td>
                      {tableRows.slice(0, 60).map((row) => (
                        <td key={`${row.id}_${colIndex}`} className="grid-td">
                          {renderCellContent(row.original[colIndex], col.dataType)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
            <table
              className="grid-table"
              onMouseDown={handleGridMouseDown}
              onContextMenu={handleGridContextMenu}
            >
              <thead className="grid-thead">
                {table.getHeaderGroups().map((hg) => (
                  <tr key={hg.id}>
                    <th
                      className="grid-th grid-th-rownum"
                      title="Select all (Ctrl+A)"
                      onClick={() => {
                        setSelection(selectAll(selection, order));
                        rootRef.current?.focus();
                      }}
                    />
                    {hg.headers.map((header, hIdx) => {
                      const colMeta = visibleColumnsMeta[hIdx];
                      const sortKey = colMeta && sortKeyOf(colMeta.colIndex);
                      const left = colMeta && pinnedLeft.get(colMeta.colIndex);
                      const drop = dropAt && dropAt.colIndex === colMeta?.colIndex ? (dropAt.after ? ' drop-after' : ' drop-before') : '';
                      const isActiveCol = colMeta ? selectedCols.has(colMeta.colIndex) : false;
                      return (
                        <th
                          key={header.id}
                          data-head-col={colMeta?.colIndex}
                          className={`grid-th sortable${isActiveCol ? ' active-col' : ''}${left !== undefined ? ' pinned' : ''}${drop}`}
                          style={{
                            left,
                            width: header.getSize(),
                            minWidth: header.getSize(),
                            maxWidth: header.getSize(),
                          }}
                          onClick={(e) => {
                            if (!colMeta) return;
                            const hit: GridHit = {
                              kind: 'column',
                              row: order.rows[0] ?? '',
                              col: colMeta.colIndex,
                            };
                            setSelection(
                              e.shiftKey
                                ? extendSelection(selection, order, hit)
                                : startSelection(selection, order, hit, e.ctrlKey || e.metaKey),
                            );
                            rootRef.current?.focus();
                          }}
                          onContextMenu={(e) => {
                            if (!colMeta) return;
                            e.preventDefault();
                            e.stopPropagation();
                            setHeadMenu({ x: e.clientX, y: e.clientY, colIndex: colMeta.colIndex });
                          }}
                          onDragOver={(e) => {
                            if (dragCol === null || !colMeta) return;
                            e.preventDefault();
                            const rect = e.currentTarget.getBoundingClientRect();
                            const after = e.clientX > rect.left + rect.width / 2;
                            if (dropAt?.colIndex !== colMeta.colIndex || dropAt.after !== after) {
                              setDropAt({ colIndex: colMeta.colIndex, after });
                            }
                          }}
                          onDrop={(e) => {
                            if (dragCol === null || !dropAt) return;
                            e.preventDefault();
                            setColOrder(moveColumn(arranged, dragCol, dropAt.colIndex, dropAt.after));
                          }}
                        >
                          <div
                            className="col-hdr-row"
                            draggable={Boolean(colMeta)}
                            onDragStart={(e) => {
                              if (!colMeta) return;
                              e.dataTransfer.effectAllowed = 'move';
                              e.dataTransfer.setData('text/plain', colMeta.col.name);
                              setDragCol(colMeta.colIndex);
                            }}
                            onDragEnd={() => {
                              setDragCol(null);
                              setDropAt(null);
                            }}
                          >
                            {header.isPlaceholder
                              ? null
                              : flexRender(header.column.columnDef.header, header.getContext())}
                            <button
                              type="button"
                              className={`col-sort-icon${sortKey ? ' active' : ' muted'}`}
                              tabIndex={-1}
                              aria-label={`Sort by ${colMeta?.col.name}`}
                              title="Sort (Alt+click: keep the other columns)"
                              onClick={(e) => {
                                e.stopPropagation();
                                if (colMeta) sortColumn(colMeta.colIndex, e.altKey);
                              }}
                            >
                              {sortKey ? sortKey.desc ? <SortDescIcon /> : <SortAscIcon /> : <SortBothIcon />}
                              {sortKey && sortKeys.length > 1 && (
                                <span className="col-sort-rank">{sortKeys.indexOf(sortKey) + 1}</span>
                              )}
                            </button>
                          </div>
                          <div
                            className={`col-resizer${header.column.getIsResizing() ? ' isResizing' : ''}`}
                            onClick={(e) => e.stopPropagation()}
                            onMouseDown={(e) => {
                              e.stopPropagation();
                              header.getResizeHandler()(e);
                            }}
                            onTouchStart={(e) => {
                              e.stopPropagation();
                              header.getResizeHandler()(e);
                            }}
                            onDoubleClick={(e) => {
                              e.stopPropagation();
                              setColumnSizing((prev) => {
                                const next = { ...prev };
                                delete next[header.column.id];
                                return next;
                              });
                            }}
                          />
                        </th>
                      );
                    })}
                  </tr>
                ))}
              </thead>
              <tbody>
                {/* Staged NEW insert rows aligned to exact header sizes */}
                {pendingChanges.inserts.map((insRow: PendingInsertRow) => {
                  const rowKey = insertRowKey(insRow.tempId);
                  const isActiveInsRow =
                    selectedCell?.kind === 'insert' && selectedCell.tempId === insRow.tempId;
                  return (
                    <tr
                      key={insRow.tempId}
                      data-row={rowKey}
                      className={`grid-row row-inserted${isActiveInsRow ? ' row-active' : ''}`}
                    >
                      <td className={`grid-td grid-td-rownum${isActiveInsRow || selection.cells.has(rowKey) ? ' active-row' : ''}${isRowSelected(selection, order, rowKey) ? ' row-selected' : ''}`}>
                        <span className="new-row-badge">NEW</span>
                      </td>
                      {flatHeaders.map((header, visIdx) => {
                        const cIdx = visibleColumnsMeta[visIdx]?.colIndex ?? visIdx;
                        const col = result.columns[cIdx];
                        if (!col) return null;
                        const meta = colMetaMap.get(col.name);
                        const hasVal = Object.prototype.hasOwnProperty.call(insRow.values, col.name);
                        const val = hasVal ? insRow.values[col.name] : undefined;
                        const isLead = isActiveInsRow && selectedCell?.colIndex === cIdx;
                        const isSelected = isCellSelected(selection, rowKey, cIdx);
                        const isEditingHere =
                          editing?.kind === 'insert' &&
                          editing.tempId === insRow.tempId &&
                          editing.colIndex === cIdx;
                        const width = header.getSize();
                        const numericAlign = isNumericDataType(col.dataType);

                        return (
                          <td
                            key={`${insRow.tempId}_${cIdx}`}
                            data-col={cIdx}
                            className={`grid-td${isSelected ? ' selected' : ''}${isLead ? ' lead' : ''}${isEditingHere ? ' editing' : ''}${col.editable ? ' editable-cell' : ''}${numericAlign ? ' cell-align-right' : ''}${pinnedLeft.has(cIdx) ? ' pinned' : ''}`}
                            style={{ width, minWidth: width, maxWidth: width, left: pinnedLeft.get(cIdx) }}
                            title={
                              !hasVal
                                ? meta?.hasDefault
                                  ? 'DEFAULT (double-click to override)'
                                  : 'NULL (double-click to edit)'
                                : formatCellPlainText(val)
                            }
                            onDoubleClick={() =>
                              openEditorForCell({
                                kind: 'insert',
                                tempId: insRow.tempId,
                                colIndex: cIdx,
                                colName: col.name,
                                dataType: col.dataType,
                              })
                            }
                          >
                            {isEditingHere ? (
                              editing.isBool ? (
                                <div
                                  className="in-cell-bool-picker in-cell-bool"
                                  tabIndex={-1}
                                  ref={(el) => {
                                    positionFloatingOverlay(el, false);
                                    if (el && document.activeElement !== el && !el.contains(document.activeElement)) {
                                      el.focus();
                                    }
                                  }}
                                  onBlur={(e) => {
                                    if (
                                      !skipBlurCommitRef.current &&
                                      !e.currentTarget.contains(e.relatedTarget as Node | null)
                                    ) {
                                      setEditing(null);
                                    }
                                  }}
                                  onKeyDown={(e) => {
                                    e.stopPropagation();
                                    if (e.key === 'Escape') {
                                      e.preventDefault();
                                      skipBlurCommitRef.current = true;
                                      setEditing(null);
                                      rootRef.current?.focus();
                                    } else if (e.key.toLowerCase() === 't' || e.key === '1') {
                                      e.preventDefault();
                                      commitSpecialForEdit(true, editing);
                                    } else if (e.key.toLowerCase() === 'f' || e.key === '0') {
                                      e.preventDefault();
                                      commitSpecialForEdit(false, editing);
                                    } else if (
                                      editing.nullable &&
                                      (e.key.toLowerCase() === 'n' || e.key === 'Backspace' || e.key === 'Delete')
                                    ) {
                                      e.preventDefault();
                                      commitSpecialForEdit(null, editing);
                                    } else if (editing.hasDefault && e.key.toLowerCase() === 'd') {
                                      e.preventDefault();
                                      commitSpecialForEdit(undefined, editing);
                                    } else if (e.key === 'Tab') {
                                      e.preventDefault();
                                      skipBlurCommitRef.current = true;
                                      setEditing(null);
                                      moveToAdjacentEditableCol(editing, e.shiftKey ? -1 : 1);
                                    }
                                  }}
                                >
                                  <button
                                    type="button"
                                    className={`in-cell-chip${editing.hasCurrentValue && (editing.currentValue === true || editing.currentValue === 'true') ? ' active' : ''}`}
                                    onMouseDown={(e) => e.preventDefault()}
                                    onClick={() => commitSpecialForEdit(true, editing)}
                                  >
                                    true
                                  </button>
                                  <button
                                    type="button"
                                    className={`in-cell-chip${editing.hasCurrentValue && (editing.currentValue === false || editing.currentValue === 'false') ? ' active' : ''}`}
                                    onMouseDown={(e) => e.preventDefault()}
                                    onClick={() => commitSpecialForEdit(false, editing)}
                                  >
                                    false
                                  </button>
                                  {editing.nullable && (
                                    <button
                                      type="button"
                                      className={`in-cell-chip muted${editing.hasCurrentValue && editing.currentValue === null ? ' active' : ''}`}
                                      onMouseDown={(e) => e.preventDefault()}
                                      onClick={() => commitSpecialForEdit(null, editing)}
                                    >
                                      NULL
                                    </button>
                                  )}
                                  {editing.hasDefault && (
                                    <button
                                      type="button"
                                      className={`in-cell-chip accent${!editing.hasCurrentValue ? ' active' : ''}`}
                                      onMouseDown={(e) => e.preventDefault()}
                                      onClick={() => commitSpecialForEdit(undefined, editing)}
                                    >
                                      DEF
                                    </button>
                                  )}
                                </div>
                              ) : (
                                <>
                                  <input
                                    type="text"
                                    className="in-cell-input"
                                    value={editing.draftText}
                                    autoFocus
                                    onFocus={(e) => {
                                      const end = e.currentTarget.value.length;
                                      e.currentTarget.setSelectionRange(end, end);
                                    }}
                                    onChange={(e) =>
                                      setEditing({
                                        ...editing,
                                        touched: true,
                                        draftText: e.target.value,
                                        validationError: null,
                                      })
                                    }
                                    onBlur={() => {
                                      if (!skipBlurCommitRef.current) {
                                        if (!editing.touched && editing.initialUnsetOrNull) {
                                          setEditing(null);
                                        } else {
                                          commitInCellDraft(editing);
                                        }
                                      }
                                    }}
                                    onKeyDown={(e) => {
                                      e.stopPropagation();
                                      if (e.key === 'Escape') {
                                        e.preventDefault();
                                        skipBlurCommitRef.current = true;
                                        setEditing(null);
                                        rootRef.current?.focus();
                                      } else if (e.key === 'Enter') {
                                        e.preventDefault();
                                        commitInCellDraft(editing);
                                      } else if (e.key === 'Tab') {
                                        e.preventDefault();
                                        moveEditWithTab(editing, e.shiftKey ? -1 : 1);
                                      }
                                    }}
                                  />
                                  {(editing.nullable || editing.hasDefault || editing.validationError) && (
                                    <div
                                      className="in-cell-actions"
                                      ref={(el) => positionFloatingOverlay(el, true)}
                                    >
                                      {editing.nullable && (
                                        <button
                                          type="button"
                                          className="in-cell-chip muted"
                                          onMouseDown={(e) => e.preventDefault()}
                                          onClick={() => commitSpecialForEdit(null, editing)}
                                        >
                                          NULL
                                        </button>
                                      )}
                                      {editing.hasDefault && (
                                        <button
                                          type="button"
                                          className="in-cell-chip accent"
                                          onMouseDown={(e) => e.preventDefault()}
                                          onClick={() => commitSpecialForEdit(undefined, editing)}
                                        >
                                          DEFAULT
                                        </button>
                                      )}
                                      {editing.validationError && (
                                        <span className="in-cell-err">{editing.validationError}</span>
                                      )}
                                    </div>
                                  )}
                                </>
                              )
                            ) : !hasVal ? (
                              meta?.hasDefault ? (
                                <span className="cell-default">DEFAULT</span>
                              ) : (
                                <span className="cell-null">NULL</span>
                              )
                            ) : (
                              renderCellContent(val, col.dataType)
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}

                {paddingTop > 0 && (
                  <tr>
                    <td
                      style={{ height: paddingTop, padding: 0, border: 'none' }}
                      colSpan={columns.length + 1}
                    />
                  </tr>
                )}

                {virtualRows.map((vRow) => {
                  const row = tableRows[vRow.index];
                  const origRowIdx = row.index; // CRITICAL: ALWAYS original result.rows index!
                  const isDeleted = Boolean(pendingChanges.deletes[origRowIdx]);
                  const rowUpdates = pendingChanges.updates[origRowIdx];
                  const rowKey = existingRowKey(origRowIdx);
                  const isActiveRow =
                    selectedCell?.kind === 'existing' && selectedCell.rowIndex === origRowIdx;

                  return (
                    <tr
                      key={row.id}
                      data-row={rowKey}
                      className={`grid-row${isActiveRow ? ' row-active' : ''}${isDeleted ? ' row-deleted' : ''}`}
                      style={{ height: vRow.size }}
                    >
                      <td className={`grid-td grid-td-rownum${isActiveRow || selection.cells.has(rowKey) ? ' active-row' : ''}${isRowSelected(selection, order, rowKey) ? ' row-selected' : ''}`}>
                        {origRowIdx + 1}
                      </td>
                      {row.getVisibleCells().map((cell, visIdx) => {
                        const cIdx = visibleColumnsMeta[visIdx]?.colIndex ?? visIdx;
                        const colMeta = result.columns[cIdx];
                        if (!colMeta) return null;
                        const isDirty =
                          !isDeleted &&
                          rowUpdates !== undefined &&
                          Object.prototype.hasOwnProperty.call(rowUpdates, colMeta.name);
                        const val = isDirty ? rowUpdates[colMeta.name] : cell.getValue();
                        const isLead = isActiveRow && selectedCell?.colIndex === cIdx;
                        const isSelected = isCellSelected(selection, rowKey, cIdx);
                        const isEditingHere =
                          editing?.kind === 'existing' &&
                          editing.rowIndex === origRowIdx &&
                          editing.colIndex === cIdx;
                        const numericAlign = isNumericDataType(colMeta.dataType);
                        const width = cell.column.getSize();

                        return (
                          <td
                            key={cell.id}
                            data-col={cIdx}
                            className={`grid-td${isSelected ? ' selected' : ''}${isLead ? ' lead' : ''}${isDirty ? ' cell-dirty' : ''}${isEditingHere ? ' editing' : ''}${colMeta.editable && isEditableTable && !isDeleted ? ' editable-cell' : ''}${numericAlign ? ' cell-align-right' : ''}${pinnedLeft.has(cIdx) ? ' pinned' : ''}`}
                            style={{ width, minWidth: width, maxWidth: width, left: pinnedLeft.get(cIdx) }}
                            title={
                              val === null
                                ? 'SQL NULL'
                                : val === ''
                                  ? 'Empty string ""'
                                  : formatCellPlainText(val)
                            }
                            onDoubleClick={() =>
                              openEditorForCell({
                                kind: 'existing',
                                rowIndex: origRowIdx,
                                colIndex: cIdx,
                                colName: colMeta.name,
                                dataType: colMeta.dataType,
                              })
                            }
                          >
                            {isEditingHere ? (
                              editing.isBool ? (
                                <div
                                  className="in-cell-bool-picker in-cell-bool"
                                  tabIndex={-1}
                                  ref={(el) => {
                                    positionFloatingOverlay(el, false);
                                    if (el && document.activeElement !== el && !el.contains(document.activeElement)) {
                                      el.focus();
                                    }
                                  }}
                                  onBlur={(e) => {
                                    if (
                                      !skipBlurCommitRef.current &&
                                      !e.currentTarget.contains(e.relatedTarget as Node | null)
                                    ) {
                                      setEditing(null);
                                    }
                                  }}
                                  onKeyDown={(e) => {
                                    e.stopPropagation();
                                    if (e.key === 'Escape') {
                                      e.preventDefault();
                                      skipBlurCommitRef.current = true;
                                      setEditing(null);
                                      rootRef.current?.focus();
                                    } else if (e.key.toLowerCase() === 't' || e.key === '1') {
                                      e.preventDefault();
                                      commitSpecialForEdit(true, editing);
                                    } else if (e.key.toLowerCase() === 'f' || e.key === '0') {
                                      e.preventDefault();
                                      commitSpecialForEdit(false, editing);
                                    } else if (
                                      editing.nullable &&
                                      (e.key.toLowerCase() === 'n' || e.key === 'Backspace' || e.key === 'Delete')
                                    ) {
                                      e.preventDefault();
                                      commitSpecialForEdit(null, editing);
                                    } else if (e.key === 'Tab') {
                                      e.preventDefault();
                                      skipBlurCommitRef.current = true;
                                      setEditing(null);
                                      moveToAdjacentEditableCol(editing, e.shiftKey ? -1 : 1);
                                    }
                                  }}
                                >
                                  <button
                                    type="button"
                                    className={`in-cell-chip${editing.currentValue === true || editing.currentValue === 'true' ? ' active' : ''}`}
                                    onMouseDown={(e) => e.preventDefault()}
                                    onClick={() => commitSpecialForEdit(true, editing)}
                                  >
                                    true
                                  </button>
                                  <button
                                    type="button"
                                    className={`in-cell-chip${editing.currentValue === false || editing.currentValue === 'false' ? ' active' : ''}`}
                                    onMouseDown={(e) => e.preventDefault()}
                                    onClick={() => commitSpecialForEdit(false, editing)}
                                  >
                                    false
                                  </button>
                                  {editing.nullable && (
                                    <button
                                      type="button"
                                      className={`in-cell-chip muted${editing.currentValue === null ? ' active' : ''}`}
                                      onMouseDown={(e) => e.preventDefault()}
                                      onClick={() => commitSpecialForEdit(null, editing)}
                                    >
                                      NULL
                                    </button>
                                  )}
                                </div>
                              ) : (
                                <>
                                  <input
                                    type="text"
                                    className="in-cell-input"
                                    value={editing.draftText}
                                    autoFocus
                                    onFocus={(e) => {
                                      const end = e.currentTarget.value.length;
                                      e.currentTarget.setSelectionRange(end, end);
                                    }}
                                    onChange={(e) =>
                                      setEditing({
                                        ...editing,
                                        touched: true,
                                        draftText: e.target.value,
                                        validationError: null,
                                      })
                                    }
                                    onBlur={() => {
                                      if (!skipBlurCommitRef.current) {
                                        if (!editing.touched && editing.initialUnsetOrNull) {
                                          setEditing(null);
                                        } else {
                                          commitInCellDraft(editing);
                                        }
                                      }
                                    }}
                                    onKeyDown={(e) => {
                                      e.stopPropagation();
                                      if (e.key === 'Escape') {
                                        e.preventDefault();
                                        skipBlurCommitRef.current = true;
                                        setEditing(null);
                                        rootRef.current?.focus();
                                      } else if (e.key === 'Enter') {
                                        e.preventDefault();
                                        commitInCellDraft(editing);
                                      } else if (e.key === 'Tab') {
                                        e.preventDefault();
                                        moveEditWithTab(editing, e.shiftKey ? -1 : 1);
                                      }
                                    }}
                                  />
                                  {(editing.nullable || editing.validationError) && (
                                    <div
                                      className="in-cell-actions"
                                      ref={(el) => positionFloatingOverlay(el, true)}
                                    >
                                      {editing.nullable && (
                                        <button
                                          type="button"
                                          className="in-cell-chip muted"
                                          onMouseDown={(e) => e.preventDefault()}
                                          onClick={() => commitSpecialForEdit(null, editing)}
                                        >
                                          NULL
                                        </button>
                                      )}
                                      {editing.validationError && (
                                        <span className="in-cell-err">
                                          {editing.validationError}
                                        </span>
                                      )}
                                    </div>
                                  )}
                                </>
                              )
                            ) : (
                              renderCellContent(val, colMeta.dataType)
                            )}
                            {!isEditingHere && val !== null && foreignCols.has(colMeta.name) && onOpenRelated && (
                              <button
                                type="button"
                                className="cell-fk-btn"
                                tabIndex={-1}
                                title={`Go to ${foreignCols.get(colMeta.name)} (F4)`}
                                aria-label={`Go to ${foreignCols.get(colMeta.name)}`}
                                onMouseDown={(e) => e.stopPropagation()}
                                onDoubleClick={(e) => e.stopPropagation()}
                                onClick={() => {
                                  const related = foreignRowsOf({
                                    kind: 'existing',
                                    rowIndex: origRowIdx,
                                    colIndex: cIdx,
                                    colName: colMeta.name,
                                    dataType: colMeta.dataType,
                                  })[0];
                                  if (related) onOpenRelated(related);
                                }}
                              >
                                <ChevronRightIcon size={11} />
                              </button>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}

                {paddingBottom > 0 && (
                  <tr>
                    <td
                      style={{ height: paddingBottom, padding: 0, border: 'none' }}
                      colSpan={columns.length + 1}
                    />
                  </tr>
                )}

                {tableRows.length === 0 && pendingChanges.inserts.length === 0 && (
                  <tr>
                    <td
                      colSpan={columns.length + 1}
                      style={{
                        padding: '18px 12px',
                        color: 'var(--text-muted)',
                        fontFamily: 'var(--font-ui)',
                        fontStyle: 'italic',
                      }}
                    >
                      {filterActive ? 'No rows match the current filter.' : 'Query returned 0 rows.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
            )}

            {/* Floating DataGrip bottom paging pill (Screenshot 4) */}
            {canPaginate && onChangePage && !transpose && (
              <div className="grid-paging-pill" role="navigation" aria-label="Pagination">
                <button
                  type="button"
                  className="pg-pill-btn"
                  disabled={running || page <= 0}
                  onClick={() => onChangePage(0)}
                  title="First page"
                >
                  <FirstPageIcon size={12} />
                </button>
                <button
                  type="button"
                  className="pg-pill-btn"
                  disabled={running || page <= 0}
                  onClick={() => onChangePage(Math.max(0, page - 1))}
                  title="Previous page (Ctrl+Alt+Up)"
                >
                  <PrevPageIcon size={12} />
                </button>

                <div className="pg-pill-size-wrap" ref={pageSizeMenuRef}>
                  <button
                    type="button"
                    className="pg-pill-range"
                    onClick={() => setShowPageSizeMenu((v) => !v)}
                    title="Change page size"
                  >
                    <span>
                      {startRowNum}-{endRowNum}
                    </span>
                    <ChevronDownIcon size={10} />
                  </button>
                  {showPageSizeMenu && onChangePageSize && (
                    <div className="pg-pill-popover" role="menu">
                      {PAGE_SIZE_OPTIONS.map((sz) => (
                        <button
                          key={sz}
                          type="button"
                          className={`export-menu-item${sz === pageSize ? ' active-opt' : ''}`}
                          onClick={() => {
                            setShowPageSizeMenu(false);
                            onChangePageSize(sz);
                          }}
                        >
                          {sz} rows / page
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  className="pg-pill-of"
                  onClick={() => onCountRows?.()}
                  disabled={running || countingRows || !onCountRows}
                  title={totalRowCount == null && result.truncated ? 'Click to count exact total rows' : 'Total rows'}
                >
                  of {totalDisplay}
                </button>

                <button
                  type="button"
                  className="pg-pill-btn"
                  disabled={running || !hasNextPage}
                  onClick={() => onChangePage(page + 1)}
                  title="Next page (Ctrl+Alt+Down)"
                >
                  <NextPageIcon size={12} />
                </button>
                <button
                  type="button"
                  className="pg-pill-btn"
                  disabled={running || (!hasNextPage && totalRowCount == null)}
                  onClick={() => onGoLastPage?.()}
                  title="Last page"
                >
                  <LastPageIcon size={12} />
                </button>

                <span className="pg-pill-sep" />

                <div className="pg-pill-size-wrap" ref={pageMoreMenuRef}>
                  <button
                    type="button"
                    className="pg-pill-btn"
                    onClick={() => setShowPageMoreMenu((v) => !v)}
                    title="More pagination actions"
                  >
                    <MoreVerticalIcon size={13} />
                  </button>
                  {showPageMoreMenu && (
                    <div className="pg-pill-popover right" role="menu">
                      {onCountRows && (
                        <button
                          type="button"
                          className="export-menu-item"
                          onClick={() => {
                            setShowPageMoreMenu(false);
                            onCountRows();
                          }}
                        >
                          Count Total Rows
                        </button>
                      )}
                      {onRefresh && (
                        <button
                          type="button"
                          className="export-menu-item"
                          onClick={() => {
                            setShowPageMoreMenu(false);
                            onRefresh();
                          }}
                        >
                          Reload Current Page
                        </button>
                      )}
                      <button
                        type="button"
                        className="export-menu-item"
                        onClick={() => {
                          setShowPageMoreMenu(false);
                          void handleCopyText(buildSQLInsertsFromGrid(result), false, 'Copied page SQL INSERTs');
                        }}
                      >
                        Copy Page as SQL Inserts
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Right-docked DataGrip Value Editor & Inspector */}
          {showValuePanel && (
            <aside className="value-editor-panel" aria-label="Value Editor">
              <div className="value-editor-header">
                <div className="value-editor-title">
                  <span>{selectedInfo ? selectedInfo.col.name : 'Value Editor'}</span>
                  {selectedInfo && (
                    <span className="value-type-badge">{selectedInfo.col.dataType}</span>
                  )}
                  {selectedInfo?.meta?.isPrimaryKey && <span className="badge-pk">PK</span>}
                  {selectedInfo?.meta && !selectedInfo.meta.nullable && !selectedInfo.meta.isPrimaryKey && (
                    <span className="badge-nn">NN</span>
                  )}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
                  {selectedInfo && (
                    <button
                      type="button"
                      className="btn btn-icon btn-ghost"
                      style={{ width: 22, height: 22 }}
                      onClick={() => void handleCopyText(selectedPlainText)}
                      title={copied ? 'Copied' : 'Copy value'}
                    >
                      <CopyIcon size={11} />
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-icon btn-ghost"
                    style={{ width: 22, height: 22 }}
                    onClick={() => setShowValuePanel(false)}
                    aria-label="Close Value Editor"
                  >
                    <CloseIcon size={11} />
                  </button>
                </div>
              </div>

              {!selectedCell || !selectedInfo ? (
                <div className="value-editor-empty">
                  Select a cell to inspect or edit its full value.
                </div>
              ) : (
                <>
                  <div className="value-editor-meta">
                    <span>
                      {selectedCell.kind === 'insert'
                        ? 'NEW Row'
                        : `Row #${selectedCell.rowIndex + 1}`}
                      {selectedInfo.isDirty ? ' · modified' : ''}
                      {selectedCell.kind === 'insert' && !selectedInfo.hasValue
                        ? selectedInfo.hasDefault
                          ? ' · DEFAULT'
                          : ' · NULL'
                        : selectedInfo.value === null
                          ? ' · SQL NULL'
                          : selectedInfo.value === ''
                            ? ' · empty string'
                            : ''}
                    </span>
                    <span className="status-mono">
                      {selectedInfo.value === null ||
                      (selectedCell.kind === 'insert' && !selectedInfo.hasValue)
                        ? '0 B'
                        : `${byteLengthUTF8(valueDraft)} B · ${valueDraft.length} ch`}
                    </span>
                  </div>

                  {selectedCanFormatJSON && selectedInfo.editable && (
                    <div className="value-editor-tools">
                      <button
                        type="button"
                        className="btn"
                        style={{ height: 21, fontSize: 10.5 }}
                        onClick={() => handleFormatValueJSON(true)}
                      >
                        Format JSON
                      </button>
                      <button
                        type="button"
                        className="btn"
                        style={{ height: 21, fontSize: 10.5 }}
                        onClick={() => handleFormatValueJSON(false)}
                      >
                        Minify
                      </button>
                    </div>
                  )}

                  {selectedInfo.editable ? (
                    <div className="value-editor-body">
                      <textarea
                        ref={valueTextareaRef}
                        className="value-editor-textarea"
                        value={valueDraft}
                        placeholder='Empty string "" (use Set NULL for SQL NULL)'
                        onChange={(e) => {
                          setValueDraft(e.target.value);
                          setValueError(null);
                        }}
                        onKeyDown={(e) => {
                          if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                            e.preventDefault();
                            handleApplyValueEditor();
                          }
                        }}
                      />
                      {valueError && <div className="value-editor-error">{valueError}</div>}
                      <div className="value-editor-actions">
                        <div style={{ display: 'flex', gap: 5 }}>
                          {selectedInfo.nullable && (
                            <button
                              type="button"
                              className="btn"
                              style={{ height: 22, fontSize: 10.5 }}
                              onClick={() => handleValueSpecial(null)}
                            >
                              Set NULL
                            </button>
                          )}
                          {selectedCell.kind === 'insert' && selectedInfo.hasDefault && (
                            <button
                              type="button"
                              className="btn"
                              style={{ height: 22, fontSize: 10.5 }}
                              onClick={() => handleValueSpecial(undefined)}
                            >
                              Set DEFAULT
                            </button>
                          )}
                        </div>
                        <button
                          type="button"
                          className="btn btn-primary"
                          style={{ height: 22, fontSize: 10.5 }}
                          onClick={handleApplyValueEditor}
                          title="Apply value to cell (Ctrl+Enter)"
                        >
                          <CheckIcon size={11} />
                          <span>Apply Cell</span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    <pre className="value-editor-readonly">
                      {selectedCell.kind === 'insert' && !selectedInfo.hasValue ? (
                        <span className="cell-default">
                          {selectedInfo.hasDefault ? 'DEFAULT' : 'NULL'}
                        </span>
                      ) : selectedInfo.value === null ? (
                        <span className="cell-null">NULL</span>
                      ) : selectedInfo.value === '' ? (
                        <span style={{ color: 'var(--text-muted)', fontStyle: 'italic' }}>
                          (empty string)
                        </span>
                      ) : (
                        formatCellPrettyText(selectedInfo.value)
                      )}
                    </pre>
                  )}
                </>
              )}
            </aside>
          )}
        </div>
      )}

      {showNotices && result.notices.length > 0 && (
        <div className="notices-panel">
          {result.notices.map((n, i) => (
            <div key={i}>{n}</div>
          ))}
        </div>
      )}

      <div className="results-statusbar">
        <div className="status-group">
          <span className="status-mono">
            {filterActive
              ? `${tableRows.length} / ${result.rowCount} rows`
              : `${result.rowCount} ${result.rowCount === 1 ? 'row' : 'rows'}`}
          </span>
          {result.truncated && (
            <span className="truncated-badge">Limit {result.limit} (truncated)</span>
          )}
          {result.commandTag && (
            <span className="status-mono" style={{ color: 'var(--text-muted)' }}>
              {result.commandTag}
            </span>
          )}
          {result.notices.length > 0 && (
            <button
              type="button"
              className="notices-btn"
              onClick={() => setShowNotices((v) => !v)}
            >
              {result.notices.length} {result.notices.length === 1 ? 'notice' : 'notices'}
            </button>
          )}
          {summary.cellCount > 1 && !transpose && (
            <span className="status-mono">
              Selected: {summary.rows.length} {summary.rows.length === 1 ? 'row' : 'rows'} ·{' '}
              {summary.cellCount} cells
            </span>
          )}
          {totals && !transpose && (
            <span className="status-mono dg-aggregates" title="Of the selected values that are not NULL">
              {totals.numbers && (
                <>
                  Sum: <b>{totals.numbers.sum}</b> · Avg: <b>{totals.numbers.avg}</b> · Min: <b>{totals.numbers.min}</b> ·
                  Max: <b>{totals.numbers.max}</b> ·{' '}
                </>
              )}
              Count: <b>{totals.count}</b> · Distinct: <b>{totals.distinct}</b>
            </span>
          )}
          {copyToast && <span className="copy-toast">{copyToast}</span>}
        </div>
        <div className="status-group">
          {running && <span className="spinner" />}
          <span className="status-mono">{formatDuration(result.durationMs)}</span>
        </div>
      </div>

      {/* Local Column Filter Popover (Screenshot 6) */}
      {openFilterCol && result && (
        <LocalFilterPopover
          colName={openFilterCol.colName}
          colIndex={openFilterCol.colIndex}
          anchorRect={openFilterCol.rect}
          rows={result.rows}
          selectedKeys={columnFilters[openFilterCol.colName] ?? new Set()}
          onChange={(nextKeys) => {
            setColumnFilters((prev) => ({
              ...prev,
              [openFilterCol.colName]: nextKeys,
            }));
          }}
          onClose={() => setOpenFilterCol(null)}
        />
      )}

      {headMenu && result.columns[headMenu.colIndex] && (
        <div
          className="context-menu head-menu"
          role="menu"
          style={{ left: Math.min(headMenu.x, window.innerWidth - 230), top: headMenu.y }}
        >
          <div className="context-menu-header">{result.columns[headMenu.colIndex].name}</div>
          {headMenuItems(headMenu.colIndex).map((item) => (
            <button
              key={item.label}
              type="button"
              className="context-menu-item"
              onClick={() => {
                item.run();
                setHeadMenu(null);
              }}
            >
              <span>{item.label}</span>
            </button>
          ))}
        </div>
      )}

      {/* Grid Row / Cell Right-Click Context Menu */}
      {gridCtxMenu && (() => {
        const target = gridCtxMenu.target;
        const info = getCellMetaAndValue(target);
        const nRows = summary.rows.length;
        const multi = summary.cellCount > 1;
        const headerLabel = multi
          ? `${nRows} ${nRows === 1 ? 'row' : 'rows'} · ${summary.cellCount} cells selected`
          : target.kind === 'insert'
            ? `NEW Row · ${target.colName}`
            : `Row #${target.rowIndex + 1} · ${target.colName}`;
        const insertTitle = result.table ? `INSERT ${result.table.name}` : 'SQL INSERT';
        const formats = ROW_FORMATS.filter((f) => !f.existingOnly || selectedRefs.existing.length > 0);
        const conditions =
          isTableTab && onApplyWhereOrder && info
            ? conditionsFor(
                info.col,
                multi && selectedCols.has(target.colIndex)
                  ? summary.rows
                      .filter((row) => isCellSelected(selection, row, target.colIndex))
                      .map((row) => getCellMetaAndValue(targetAt(row, target.colIndex))?.value)
                  : [info.value],
              )
            : [];
        const foreign = multi || !onOpenRelated ? [] : foreignRowsOf(target);
        const rowNow = nRows === 1 && onOpenRelated ? getRowDataForTarget(target)?.effectiveRow : undefined;
        const referencing = rowNow
          ? (result.table?.referencedBy ?? [])
              .map((r) => relatedRows(r, result.columns, rowNow))
              .filter((r): r is RelatedRows => r !== null)
          : [];
        const nulls = info?.editable || multi ? settableSelection('null') : { existing: [], inserts: [] };
        const defaults = info?.editable || multi ? settableSelection('default') : { existing: [], inserts: [] };
        const defaultCount = defaults.existing.length + defaults.inserts.length;
        const nullCount = nulls.existing.length + nulls.inserts.length;
        const rowsText = nRows > 1 ? `${nRows} Rows` : 'Row';
        const formatSubmenu = (label: string, icon: JSX.Element, run: (format: RowFormat) => void) => (
          <div className="context-submenu-wrap">
            <button type="button" className="context-menu-item" aria-haspopup="menu">
              {icon}
              <span>{label}</span>
              <span className="context-submenu-arrow">
                <ChevronDownIcon size={10} />
              </span>
            </button>
            <div className="context-menu context-submenu" role="menu">
              {formats.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  className="context-menu-item"
                  onClick={() => {
                    run(f.id);
                    setGridCtxMenu(null);
                  }}
                >
                  <span>{f.label}</span>
                </button>
              ))}
            </div>
          </div>
        );

        return (
          <div
            ref={gridCtxMenuRef}
            className="context-menu"
            style={{ left: gridCtxMenu.x, top: gridCtxMenu.y }}
            role="menu"
          >
            <div className="context-menu-header">{headerLabel}</div>
            <button
              type="button"
              className="context-menu-item"
              onClick={() => {
                copySelection();
                setGridCtxMenu(null);
              }}
            >
              <CopyIcon size={12} />
              <span>{multi ? 'Copy Selection (Ctrl+C)' : 'Copy Value (Ctrl+C)'}</span>
            </button>
            {conditions.length > 0 && onApplyWhereOrder && (
              <div className="context-submenu-wrap">
                <button type="button" className="context-menu-item" aria-haspopup="menu">
                  <FilterIcon size={12} />
                  <span>Filter By</span>
                  <span className="context-submenu-arrow">
                    <ChevronDownIcon size={10} />
                  </span>
                </button>
                <div className="context-menu context-submenu" role="menu">
                  {conditions.map((c) => (
                    <button
                      key={c.sql}
                      type="button"
                      className="context-menu-item"
                      onClick={() => {
                        onApplyWhereOrder(addCondition(whereClause, c.sql), orderByClause);
                        setGridCtxMenu(null);
                      }}
                    >
                      <span>{c.label}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
            {foreign.map((r, i) => (
              <button
                key={`${r.schema}.${r.table}.${r.where}`}
                type="button"
                className="context-menu-item"
                onClick={() => {
                  onOpenRelated?.(r);
                  setGridCtxMenu(null);
                }}
              >
                <ChevronRightIcon size={12} />
                <span>
                  Go to {r.table}: {r.summary}
                  {i === 0 ? ' (F4)' : ''}
                </span>
              </button>
            ))}
            {referencing.length > 0 && (
              <div className="context-submenu-wrap">
                <button type="button" className="context-menu-item" aria-haspopup="menu">
                  <TableIcon size={12} />
                  <span>Rows That Reference This</span>
                  <span className="context-submenu-arrow">
                    <ChevronDownIcon size={10} />
                  </span>
                </button>
                <div className="context-menu context-submenu" role="menu">
                  {referencing.map((r) => (
                    <button
                      key={`${r.schema}.${r.table}.${r.where}`}
                      type="button"
                      className="context-menu-item"
                      onClick={() => {
                        onOpenRelated?.(r);
                        setGridCtxMenu(null);
                      }}
                    >
                      <span>
                        {r.table}: {r.summary}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
            {nRows > 0 && (
              <>
                <button
                  type="button"
                  className="context-menu-item"
                  onClick={() => {
                    copySelectedRows('insert');
                    setGridCtxMenu(null);
                  }}
                >
                  <ConsoleIcon size={12} />
                  <span>Copy {rowsText} as SQL INSERT</span>
                </button>
                {formatSubmenu(`Copy ${rowsText} As`, <CopyIcon size={12} />, copySelectedRows)}
                {formatSubmenu(`Export ${rowsText} to File`, <DownloadIcon size={12} />, downloadSelectedRows)}
              </>
            )}
            <div className="context-menu-divider" />
            {nRows > 0 && onOpenCustomSQL && (
              <button
                type="button"
                className="context-menu-item"
                onClick={() => {
                  const sql = buildRowsText('insert', result, selectedExportRows());
                  onOpenCustomSQL(insertTitle, sql, false);
                  setGridCtxMenu(null);
                }}
              >
                <PlusIcon size={12} />
                <span>Open in New Console: SQL INSERT</span>
              </button>
            )}
            <button
              type="button"
              className="context-menu-item"
              onClick={() => {
                setShowValuePanel(true);
                setGridCtxMenu(null);
              }}
            >
              <SidebarRightIcon size={12} />
              <span>Open in Value Editor</span>
            </button>
            {isEditableTable && (
              <>
                <div className="context-menu-divider" />
                {nullCount > 0 && (
                  <button
                    type="button"
                    className="context-menu-item"
                    onClick={() => {
                      onSetCellsTo(nulls, null);
                      setGridCtxMenu(null);
                    }}
                  >
                    <CloseIcon size={11} />
                    <span>Set NULL{nullCount > 1 ? ` (${nullCount} cells)` : ' (Ctrl+Alt+N)'}</span>
                  </button>
                )}
                {defaultCount > 0 && (
                  <button
                    type="button"
                    className="context-menu-item"
                    onClick={() => {
                      onSetCellsTo(defaults, undefined);
                      setGridCtxMenu(null);
                    }}
                  >
                    <UndoIcon size={11} />
                    <span>Set DEFAULT{defaultCount > 1 ? ` (${defaultCount} cells)` : ' (Ctrl+Alt+D)'}</span>
                  </button>
                )}
                {onDuplicateRows && (
                  <button
                    type="button"
                    className="context-menu-item"
                    onClick={() => {
                      duplicateSelectedRows();
                      setGridCtxMenu(null);
                    }}
                  >
                    <DuplicateIcon size={12} />
                    <span>Duplicate {rowsText} (Ctrl+D)</span>
                  </button>
                )}
                <button
                  type="button"
                  className="context-menu-item"
                  onClick={() => {
                    deleteSelectedRows();
                    setGridCtxMenu(null);
                  }}
                >
                  {selectedAllDeleted ? <UndoIcon size={12} /> : <TrashIcon size={12} />}
                  <span>
                    {selectedAllDeleted
                      ? `Restore ${rowsText}`
                      : selectedRefs.existing.length === 0
                        ? `Discard NEW ${rowsText}`
                        : `Delete ${rowsText}`}
                  </span>
                </button>
              </>
            )}
          </div>
        );
      })()}

      {/* Preview SQL Modal */}
      {showPreviewModal && (
        <div className="modal-backdrop" onClick={() => setShowPreviewModal(false)}>
          <div
            className="modal-card"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
          >
            <div className="modal-header">
              <span>Preview DML SQL ({formatPendingSummary(pendingCounts)})</span>
              <button
                type="button"
                className="btn btn-icon btn-ghost"
                onClick={() => setShowPreviewModal(false)}
                aria-label="Close preview"
              >
                <CloseIcon size={12} />
              </button>
            </div>
            <pre className="modal-sql-body">{previewSQL}</pre>
            <div className="modal-footer">
              <button
                type="button"
                className="btn"
                onClick={() => void handleCopyText(previewSQL, true)}
              >
                <CopyIcon size={11} />
                <span>{previewCopied ? 'Copied' : 'Copy SQL'}</span>
              </button>
              <div style={{ display: 'flex', gap: 6 }}>
                <button type="button" className="btn" onClick={() => setShowPreviewModal(false)}>
                  Close
                </button>
                <button
                  type="button"
                  className="btn btn-execute"
                  disabled={applying}
                  onClick={() => {
                    setShowPreviewModal(false);
                    onApplyChanges();
                  }}
                >
                  <CheckIcon size={11} />
                  <span>Submit Changes</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
