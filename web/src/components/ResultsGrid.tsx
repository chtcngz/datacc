import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  buildRowDeleteSQL,
  buildRowInsertSQL,
  buildRowJSON,
  buildRowUpdateSQL,
  buildSQLInsertsFromGrid,
  countPendingChanges,
  triggerBlobDownload,
} from '../sqlPreview';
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
  EyeIcon,
  FilterIcon,
  KeyIcon,
  LockIcon,
  PlusIcon,
  SidebarRightIcon,
  SortAscIcon,
  SortDescIcon,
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
  onAddRow: () => void;
  onToggleDeleteRow: (rowIndex: number) => void;
  onRemoveInsertRow: (tempId: string) => void;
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

function renderColumnTypeIcon(dataType: string, isPK: boolean) {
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
  return String(value);
}

function estimateColWidth(name: string, dataType: string): number {
  const headerLen = Math.max(name.length, dataType.length);
  if (dataType === 'uuid' || dataType === 'timestamptz') return 265;
  if (dataType === 'json' || dataType === 'jsonb') return 240;
  if (dataType === 'bool') return 94;
  if (dataType === 'int2' || dataType === 'int4') return 108;
  return Math.min(340, Math.max(126, headerLen * 8 + 44));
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
  canPaginate = false,
  page = 0,
  onChangePage,
}: ResultsGridProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const gridCtxMenuRef = useRef<HTMLDivElement | null>(null);
  const valueTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const skipBlurCommitRef = useRef(false);
  const copyToastTimerRef = useRef<number | null>(null);

  const [selectedCell, setSelectedCell] = useState<SelectedCellTarget | null>(null);
  const [editing, setEditing] = useState<InCellEditState | null>(null);
  const [sorting, setSorting] = useState<SortingState>([]);
  const [columnSizing, setColumnSizing] = useState<ColumnSizingState>({});
  const [quickFilter, setQuickFilter] = useState('');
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

  // Close Export dropdown on outside click / Escape.
  useEffect(() => {
    if (!showExportMenu) return;
    const onDocClick = (e: MouseEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) {
        setShowExportMenu(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowExportMenu(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [showExportMenu]);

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
    setSelectedCell(null);
    setEditing(null);
    setSorting([]);
    setQuickFilter('');
    setShowPreviewModal(false);
    setGridCtxMenu(null);
    setValueError(null);
    setPlanMode('tree');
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

  const pendingCounts = useMemo(() => countPendingChanges(pendingChanges), [pendingChanges]);
  const isEditableTable = Boolean(result?.table?.editable);
  const explainPlan = useMemo(() => detectExplainPlan(result), [result]);

  const columns = useMemo<ColumnDef<unknown[]>[]>(() => {
    if (!result) return [];
    return result.columns.map((col, colIndex) => {
      const meta = colMetaMap.get(col.name);
      return {
        id: `c_${colIndex}`,
        accessorFn: (row: unknown[]) => row[colIndex],
        size: estimateColWidth(col.name, col.dataType),
        minSize: 56,
        maxSize: 900,
        sortingFn: (rowA, rowB) =>
          compareGridValues(rowA.original[colIndex], rowB.original[colIndex], col.dataType),
        header: () => (
          <div
            className="col-hdr-content"
            title={`${col.name} (${col.dataType}, oid ${col.typeOid})${meta?.isPrimaryKey ? ' · PK' : ''}${col.editable ? ' · editable' : ''}`}
          >
            <div className="col-hdr-top">
              {renderColumnTypeIcon(col.dataType, Boolean(meta?.isPrimaryKey))}
              <span className="col-name">{col.name || '?column?'}</span>
            </div>
            <span className="col-type">{col.dataType}</span>
          </div>
        ),
        cell: (ctx) => renderCellContent(ctx.getValue(), col.dataType),
      };
    });
  }, [result, colMetaMap]);

  const data = useMemo(() => result?.rows ?? [], [result]);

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
        const text = formatCellPlainText(cells[i]).toLowerCase();
        if (text.includes(needle)) return true;
      }
      return false;
    },
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });

  const tableRows = table.getRowModel().rows;
  const flatHeaders = table.getHeaderGroups()[0]?.headers ?? [];

  const rowVirtualizer = useVirtualizer({
    count: tableRows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 25,
    overscan: 20,
  });

  const virtualRows = rowVirtualizer.getVirtualItems();
  const totalSize = rowVirtualizer.getTotalSize();
  const paddingTop = virtualRows.length > 0 ? virtualRows[0].start : 0;
  const paddingBottom =
    virtualRows.length > 0 ? totalSize - virtualRows[virtualRows.length - 1].end : 0;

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
    (target: SelectedCellTarget) => {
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
      if (isJSONDataType(info.col.dataType) || isArrayDataType(info.col.dataType) || rawText.includes('\n')) {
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
        touched: false,
        currentValue: info.value,
        hasCurrentValue: info.hasValue,
        draftText: rawText,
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
    let nextCol = ed.colIndex + dir;
    while (nextCol >= 0 && nextCol < result.columns.length) {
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
      nextCol += dir;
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

  const handleCellContextMenu = (e: React.MouseEvent, target: SelectedCellTarget) => {
    e.preventDefault();
    e.stopPropagation();
    setSelectedCell(target);
    const menuW = 248;
    const menuH = target.kind === 'existing' ? 290 : 230;
    const x = Math.min(Math.max(8, e.clientX), window.innerWidth - menuW - 8);
    const y = Math.min(Math.max(8, e.clientY), window.innerHeight - menuH - 8);
    setGridCtxMenu({ x, y, target });
  };

  const handleCurrentGridExport = (format: 'csv' | 'json' | 'sql') => {
    if (!result) return;
    setShowExportMenu(false);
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
    } else {
      triggerBlobDownload(
        new Blob([buildSQLInsertsFromGrid(result)], { type: 'text/sql;charset=utf-8' }),
        `${baseName}_inserts.sql`,
      );
    }
  };

  // Full Grid keyboard navigation (Arrow keys, Enter/F2 edit, Space bool toggle, Ctrl+C copy)
  const handleGridKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!result || editing) return;
    const tag = (e.target as HTMLElement).tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON') return;

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c' && selectedInfo) {
      const winSel = window.getSelection()?.toString() ?? '';
      if (!winSel) {
        e.preventDefault();
        const text =
          selectedCell?.kind === 'insert' && !selectedInfo.hasValue
            ? 'DEFAULT'
            : selectedInfo.value === null
              ? 'NULL'
              : formatCellPlainText(selectedInfo.value);
        void handleCopyText(text);
      }
      return;
    }

    if (!selectedCell) return;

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

    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      const delta = e.key === 'ArrowRight' ? 1 : -1;
      const nextCol = Math.min(Math.max(0, selectedCell.colIndex + delta), result.columns.length - 1);
      const col = result.columns[nextCol];
      setSelectedCell(
        selectedCell.kind === 'existing'
          ? {
              kind: 'existing',
              rowIndex: selectedCell.rowIndex,
              colIndex: nextCol,
              colName: col.name,
              dataType: col.dataType,
            }
          : {
              kind: 'insert',
              tempId: selectedCell.tempId,
              colIndex: nextCol,
              colName: col.name,
              dataType: col.dataType,
            },
      );
      return;
    }

    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const delta = e.key === 'ArrowDown' ? 1 : -1;
      const insertCount = pendingChanges.inserts.length;
      const totalVisual = insertCount + tableRows.length;
      if (totalVisual === 0) return;

      let curVisual = 0;
      if (selectedCell.kind === 'insert') {
        curVisual = pendingChanges.inserts.findIndex((r) => r.tempId === selectedCell.tempId);
      } else {
        const idxInTable = tableRows.findIndex((r) => r.index === selectedCell.rowIndex);
        curVisual = insertCount + Math.max(0, idxInTable);
      }

      const nextVisual = Math.min(Math.max(0, curVisual + delta), totalVisual - 1);
      const col = result.columns[selectedCell.colIndex];

      if (nextVisual < insertCount) {
        setSelectedCell({
          kind: 'insert',
          tempId: pendingChanges.inserts[nextVisual].tempId,
          colIndex: selectedCell.colIndex,
          colName: col.name,
          dataType: col.dataType,
        });
      } else {
        const tIdx = nextVisual - insertCount;
        const targetRow = tableRows[tIdx];
        if (!targetRow) return;
        setSelectedCell({
          kind: 'existing',
          rowIndex: targetRow.index, // ORIGINAL index!
          colIndex: selectedCell.colIndex,
          colName: col.name,
          dataType: col.dataType,
        });
        rowVirtualizer.scrollToIndex(tIdx, { align: 'auto' });
      }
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
  const selectedExistingDeleted =
    selectedCell?.kind === 'existing' ? Boolean(pendingChanges.deletes[selectedCell.rowIndex]) : false;
  const filterActive = quickFilter.trim().length > 0;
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
        <div className="grid-toolbar">
          <div className="grid-toolbar-left">
            {isEditableTable && result.table ? (
              <span
                className="edit-badge editable"
                title={`Editable base table ${result.table.schema}.${result.table.name}`}
              >
                <span className="status-dot ok" />
                <span>
                  {result.table.schema}.{result.table.name} · PK: {result.table.primaryKey.join(', ')}
                </span>
              </span>
            ) : (
              <span
                className="edit-badge readonly"
                title={result.table?.readOnlyReason ?? 'Read-only result'}
              >
                <LockIcon size={11} />
                <span>Read-only · {result.table?.readOnlyReason ?? 'Query result'}</span>
              </span>
            )}

            {isEditableTable && (
              <>
                <span className="toolbar-sep" />
                <button
                  type="button"
                  className="btn btn-icon"
                  style={{ height: 22, width: 24 }}
                  onClick={onAddRow}
                  disabled={applying}
                  title="Add Row (defaults preserved for unset columns)"
                  aria-label="Add Row"
                >
                  <PlusIcon size={12} />
                </button>
                <button
                  type="button"
                  className={`btn btn-icon${selectedCell && !selectedExistingDeleted ? ' btn-danger' : ''}`}
                  style={{ height: 22, width: 24 }}
                  disabled={applying || !selectedCell}
                  onClick={() => {
                    if (!selectedCell) return;
                    if (selectedCell.kind === 'insert') {
                      onRemoveInsertRow(selectedCell.tempId);
                      setSelectedCell(null);
                    } else {
                      onToggleDeleteRow(selectedCell.rowIndex);
                    }
                  }}
                  title={
                    !selectedCell
                      ? 'Select a row to delete'
                      : selectedCell.kind === 'insert'
                        ? 'Discard new row'
                        : selectedExistingDeleted
                          ? 'Restore row'
                          : 'Delete row'
                  }
                  aria-label="Delete or Restore Row"
                >
                  {selectedExistingDeleted ? <UndoIcon size={11} /> : <TrashIcon size={11} />}
                </button>
              </>
            )}

            {isEditableTable && pendingCounts.total > 0 && (
              <>
                <span className="toolbar-sep" />
                <span className="pending-badge">{formatPendingSummary(pendingCounts)}</span>
                <button
                  type="button"
                  className="btn btn-ghost"
                  style={{ height: 22, padding: '0 6px' }}
                  onClick={() => {
                    setEditing(null);
                    onRevertChanges();
                  }}
                  disabled={applying}
                  title="Revert all pending changes"
                >
                  <UndoIcon size={11} />
                  <span>Revert</span>
                </button>
                <button
                  type="button"
                  className="btn btn-execute"
                  style={{ height: 22, padding: '0 8px' }}
                  onClick={onApplyChanges}
                  disabled={applying}
                  title="Submit pending changes atomically (Ctrl+S / Cmd+S)"
                >
                  {applying ? (
                    <span className="spinner" style={{ borderTopColor: '#fff' }} />
                  ) : (
                    <CheckIcon size={11} />
                  )}
                  <span>{applying ? 'Submitting…' : 'Submit'}</span>
                </button>
                <button
                  type="button"
                  className="btn"
                  style={{ height: 22, padding: '0 7px' }}
                  onClick={() => setShowPreviewModal(true)}
                  disabled={applying}
                  title="Preview DML SQL transaction"
                >
                  <EyeIcon size={11} />
                  <span>DML</span>
                </button>
              </>
            )}
          </div>

          <div className="grid-toolbar-right">
            <div className="grid-filter-box">
              <FilterIcon size={11} />
              <input
                type="text"
                className="input grid-filter-input"
                placeholder="Filter rows…"
                value={quickFilter}
                onChange={(e) => setQuickFilter(e.target.value)}
              />
              {quickFilter && (
                <button
                  type="button"
                  className="grid-filter-clear"
                  onClick={() => setQuickFilter('')}
                  aria-label="Clear filter"
                >
                  <CloseIcon size={10} />
                </button>
              )}
            </div>

            <span className="toolbar-sep" />

            <button
              type="button"
              className={`btn${showValuePanel ? ' btn-primary' : ''}`}
              style={{ height: 22, padding: '0 7px' }}
              onClick={() => setShowValuePanel((v) => !v)}
              title="Toggle right Value Editor panel"
            >
              <SidebarRightIcon size={12} />
              <span>Value</span>
            </button>

            <div className="export-dropdown" ref={exportMenuRef}>
              <button
                type="button"
                className="btn"
                style={{ height: 22, padding: '0 7px' }}
                onClick={() => setShowExportMenu((v) => !v)}
                disabled={exporting}
                title="Export rows as CSV or JSON"
              >
                {exporting ? <span className="spinner" /> : <DownloadIcon size={11} />}
                <span>Export</span>
                <ChevronDownIcon size={10} />
              </button>
              {showExportMenu && (
                <div className="export-menu" role="menu">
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
            <table className="grid-table">
              <thead className="grid-thead">
                {table.getHeaderGroups().map((hg) => (
                  <tr key={hg.id}>
                    <th className="grid-th grid-th-rownum">#</th>
                    {hg.headers.map((header, hIdx) => {
                      const sortDir = header.column.getIsSorted();
                      const isActiveCol = selectedCell?.colIndex === hIdx;
                      return (
                        <th
                          key={header.id}
                          className={`grid-th sortable${isActiveCol ? ' active-col' : ''}`}
                          style={{
                            width: header.getSize(),
                            minWidth: header.getSize(),
                            maxWidth: header.getSize(),
                          }}
                          onClick={header.column.getToggleSortingHandler()}
                        >
                          <div className="col-hdr-row">
                            {header.isPlaceholder
                              ? null
                              : flexRender(header.column.columnDef.header, header.getContext())}
                            {sortDir && (
                              <span className="col-sort-icon">
                                {sortDir === 'asc' ? <SortAscIcon /> : <SortDescIcon />}
                              </span>
                            )}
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
                  const isActiveInsRow =
                    selectedCell?.kind === 'insert' && selectedCell.tempId === insRow.tempId;
                  return (
                    <tr
                      key={insRow.tempId}
                      className={`grid-row row-inserted${isActiveInsRow ? ' row-active' : ''}`}
                    >
                      <td className={`grid-td grid-td-rownum${isActiveInsRow ? ' active-row' : ''}`}>
                        <span className="new-row-badge">NEW</span>
                      </td>
                      {flatHeaders.map((header, cIdx) => {
                        const col = result.columns[cIdx];
                        if (!col) return null;
                        const meta = colMetaMap.get(col.name);
                        const hasVal = Object.prototype.hasOwnProperty.call(insRow.values, col.name);
                        const val = hasVal ? insRow.values[col.name] : undefined;
                        const isColActive = selectedCell?.colIndex === cIdx;
                        const isSelected = isActiveInsRow && isColActive;
                        const isEditingHere =
                          editing?.kind === 'insert' &&
                          editing.tempId === insRow.tempId &&
                          editing.colIndex === cIdx;
                        const width = header.getSize();
                        const numericAlign = isNumericDataType(col.dataType);

                        return (
                          <td
                            key={`${insRow.tempId}_${cIdx}`}
                            className={`grid-td${isColActive ? ' col-active' : ''}${isSelected ? ' selected' : ''}${isEditingHere ? ' editing' : ''}${col.editable ? ' editable-cell' : ''}${numericAlign ? ' cell-align-right' : ''}`}
                            style={{ width, minWidth: width, maxWidth: width }}
                            title={
                              !hasVal
                                ? meta?.hasDefault
                                  ? 'DEFAULT (double-click to override)'
                                  : 'NULL (double-click to edit)'
                                : formatCellPlainText(val)
                            }
                            onClick={() =>
                              setSelectedCell({
                                kind: 'insert',
                                tempId: insRow.tempId,
                                colIndex: cIdx,
                                colName: col.name,
                                dataType: col.dataType,
                              })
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
                            onContextMenu={(e) =>
                              handleCellContextMenu(e, {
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
                  const zebra = vRow.index % 2 === 0 ? 'grid-row-even' : 'grid-row-odd';
                  const rowUpdates = pendingChanges.updates[origRowIdx];
                  const isActiveRow =
                    selectedCell?.kind === 'existing' && selectedCell.rowIndex === origRowIdx;

                  return (
                    <tr
                      key={row.id}
                      className={`grid-row ${zebra}${isActiveRow ? ' row-active' : ''}${isDeleted ? ' row-deleted' : ''}`}
                      style={{ height: vRow.size }}
                    >
                      <td className={`grid-td grid-td-rownum${isActiveRow ? ' active-row' : ''}`}>
                        {origRowIdx + 1}
                      </td>
                      {row.getVisibleCells().map((cell, cIdx) => {
                        const colMeta = result.columns[cIdx];
                        const isDirty =
                          !isDeleted &&
                          rowUpdates !== undefined &&
                          Object.prototype.hasOwnProperty.call(rowUpdates, colMeta.name);
                        const val = isDirty ? rowUpdates[colMeta.name] : cell.getValue();
                        const isColActive = selectedCell?.colIndex === cIdx;
                        const isSelected = isActiveRow && isColActive;
                        const isEditingHere =
                          editing?.kind === 'existing' &&
                          editing.rowIndex === origRowIdx &&
                          editing.colIndex === cIdx;
                        const numericAlign = isNumericDataType(colMeta.dataType);
                        const width = cell.column.getSize();

                        return (
                          <td
                            key={cell.id}
                            className={`grid-td${isColActive ? ' col-active' : ''}${isSelected ? ' selected' : ''}${isDirty ? ' cell-dirty' : ''}${isEditingHere ? ' editing' : ''}${colMeta.editable && isEditableTable && !isDeleted ? ' editable-cell' : ''}${numericAlign ? ' cell-align-right' : ''}`}
                            style={{ width, minWidth: width, maxWidth: width }}
                            title={
                              val === null
                                ? 'SQL NULL'
                                : val === ''
                                  ? 'Empty string ""'
                                  : formatCellPlainText(val)
                            }
                            onClick={() =>
                              setSelectedCell({
                                kind: 'existing',
                                rowIndex: origRowIdx,
                                colIndex: cIdx,
                                colName: colMeta.name,
                                dataType: colMeta.dataType,
                              })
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
                            onContextMenu={(e) =>
                              handleCellContextMenu(e, {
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
          {copyToast && <span className="copy-toast">{copyToast}</span>}
        </div>
        <div className="status-group">
          {canPaginate && onChangePage && (
            <div className="pagination-controls">
              <button
                type="button"
                className="btn"
                style={{ height: 20, padding: '0 6px', fontSize: 10.5 }}
                disabled={running || page <= 0}
                onClick={() => onChangePage(Math.max(0, page - 1))}
              >
                ◀ Prev
              </button>
              <span className="status-mono" style={{ fontSize: 10.5 }}>
                Page {page + 1}
              </span>
              <button
                type="button"
                className="btn"
                style={{ height: 20, padding: '0 6px', fontSize: 10.5 }}
                disabled={running || result.rowCount < result.limit}
                onClick={() => onChangePage(page + 1)}
              >
                Next ▶
              </button>
            </div>
          )}
          {running && <span className="spinner" />}
          <span className="status-mono">{formatDuration(result.durationMs)}</span>
        </div>
      </div>

      {/* Grid Row / Cell Right-Click Context Menu */}
      {gridCtxMenu && (() => {
        const target = gridCtxMenu.target;
        const info = getCellMetaAndValue(target);
        const rowData = getRowDataForTarget(target);
        const isExisting = target.kind === 'existing';
        const isRowDeleted = isExisting ? Boolean(pendingChanges.deletes[target.rowIndex]) : false;
        const cellPlain = info
          ? target.kind === 'insert' && !info.hasValue
            ? 'DEFAULT'
            : info.value === null
              ? 'NULL'
              : formatCellPlainText(info.value)
          : '';
        const headerLabel =
          target.kind === 'insert'
            ? `NEW Row · ${target.colName}`
            : `Row #${target.rowIndex + 1} · ${target.colName}`;
        const insertTitle = result.table ? `INSERT ${result.table.name}` : 'SQL INSERT';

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
                void handleCopyText(cellPlain, false, 'Copied value');
                setGridCtxMenu(null);
              }}
            >
              <CopyIcon size={12} />
              <span>Copy Value</span>
            </button>
            {rowData && (
              <>
                <button
                  type="button"
                  className="context-menu-item"
                  onClick={() => {
                    const sql = buildRowInsertSQL(result, rowData.effectiveRow);
                    void handleCopyText(sql, false, 'Copied SQL INSERT');
                    setGridCtxMenu(null);
                  }}
                >
                  <ConsoleIcon size={12} />
                  <span>Copy Row as SQL INSERT</span>
                </button>
                {isExisting && (
                  <>
                    <button
                      type="button"
                      className="context-menu-item"
                      onClick={() => {
                        const sql = buildRowUpdateSQL(result, rowData.effectiveRow, rowData.originalRow);
                        void handleCopyText(sql, false, 'Copied SQL UPDATE');
                        setGridCtxMenu(null);
                      }}
                    >
                      <ConsoleIcon size={12} />
                      <span>Copy Row as SQL UPDATE</span>
                    </button>
                    <button
                      type="button"
                      className="context-menu-item"
                      onClick={() => {
                        const sql = buildRowDeleteSQL(result, rowData.originalRow ?? rowData.effectiveRow);
                        void handleCopyText(sql, false, 'Copied SQL DELETE');
                        setGridCtxMenu(null);
                      }}
                    >
                      <TrashIcon size={12} />
                      <span>Copy Row as SQL DELETE</span>
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="context-menu-item"
                  onClick={() => {
                    const json = buildRowJSON(result, rowData.effectiveRow);
                    void handleCopyText(json, false, 'Copied row JSON');
                    setGridCtxMenu(null);
                  }}
                >
                  <CopyIcon size={12} />
                  <span>Copy Row as JSON</span>
                </button>
              </>
            )}
            <div className="context-menu-divider" />
            {rowData && onOpenCustomSQL && (
              <button
                type="button"
                className="context-menu-item"
                onClick={() => {
                  const sql = buildRowInsertSQL(result, rowData.effectiveRow);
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
                {info?.editable && info.nullable && (
                  <button
                    type="button"
                    className="context-menu-item"
                    onClick={() => {
                      if (target.kind === 'existing') {
                        onUpdateCell(target.rowIndex, target.colName, target.colIndex, null);
                      } else {
                        onUpdateInsertCell(target.tempId, target.colName, null);
                      }
                      setGridCtxMenu(null);
                    }}
                  >
                    <CloseIcon size={11} />
                    <span>Set NULL</span>
                  </button>
                )}
                <button
                  type="button"
                  className="context-menu-item"
                  onClick={() => {
                    if (target.kind === 'insert') {
                      onRemoveInsertRow(target.tempId);
                      setSelectedCell(null);
                    } else {
                      onToggleDeleteRow(target.rowIndex);
                    }
                    setGridCtxMenu(null);
                  }}
                >
                  {isRowDeleted ? <UndoIcon size={12} /> : <TrashIcon size={12} />}
                  <span>
                    {target.kind === 'insert'
                      ? 'Discard NEW Row'
                      : isRowDeleted
                        ? 'Restore Row'
                        : 'Delete Row'}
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
