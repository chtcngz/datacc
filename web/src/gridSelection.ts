/**
 * Selection of the data grid: any set of cells, made of rectangles, whole rows and whole columns.
 * Rows are named by a key that survives sorting and filtering, never by their place on the screen.
 */

export type HitKind = 'cell' | 'row' | 'column';

export interface GridPos {
  row: string;
  /** Index in result.columns. */
  col: number;
}

export interface GridHit extends GridPos {
  kind: HitKind;
}

/** What the grid shows now, in the order it shows it. */
export interface GridOrder {
  rows: string[];
  cols: number[];
}

type CellMap = ReadonlyMap<string, ReadonlySet<number>>;

export interface GridSelection {
  cells: CellMap;
  /** The active cell: it is edited, and shown in the Value Editor. */
  lead: GridPos | null;
  /** Where the current range starts. */
  anchor: GridHit | null;
  /** The cells that were selected before the current range. */
  base: CellMap;
  /** The current range takes cells away (Ctrl+click on a selected cell). */
  deselect: boolean;
}

export const EMPTY_SELECTION: GridSelection = {
  cells: new Map(),
  lead: null,
  anchor: null,
  base: new Map(),
  deselect: false,
};

export const existingRowKey = (rowIndex: number): string => `e${rowIndex}`;
export const insertRowKey = (tempId: string): string => `i${tempId}`;

export type RowRef = { kind: 'existing'; rowIndex: number } | { kind: 'insert'; tempId: string };

export function parseRowKey(key: string): RowRef {
  return key[0] === 'i'
    ? { kind: 'insert', tempId: key.slice(1) }
    : { kind: 'existing', rowIndex: Number(key.slice(1)) };
}

function between<T>(list: T[], a: T, b: T): T[] {
  const to = list.indexOf(b);
  if (to < 0) return [];
  const from = list.indexOf(a);
  // The start is hidden or filtered out: the range is its end alone.
  if (from < 0) return [b];
  return list.slice(Math.min(from, to), Math.max(from, to) + 1);
}

function applyRange(sel: GridSelection, order: GridOrder, anchor: GridHit, hit: GridPos): CellMap {
  const rows = anchor.kind === 'column' ? order.rows : between(order.rows, anchor.row, hit.row);
  const cols = new Set(anchor.kind === 'row' ? order.cols : between(order.cols, anchor.col, hit.col));
  const next = new Map(sel.base);
  if (cols.size === 0) return next;
  for (const row of rows) {
    const had = sel.base.get(row);
    if (sel.deselect) {
      if (!had) continue;
      const left = new Set([...had].filter((c) => !cols.has(c)));
      if (left.size > 0) next.set(row, left);
      else next.delete(row);
    } else {
      // Rows share one set, so selecting thousands of them stays cheap.
      next.set(row, had ? new Set([...had, ...cols]) : cols);
    }
  }
  return next;
}

function withRange(sel: GridSelection, order: GridOrder, anchor: GridHit, hit: GridPos): GridSelection {
  const cells = applyRange(sel, order, anchor, hit);
  let lead: GridPos | null = { row: hit.row, col: hit.col };
  if (!cells.get(hit.row)?.has(hit.col)) {
    // The clicked cell was taken away: the active cell is one that is still selected.
    const row = order.rows.find((r) => cells.has(r));
    const col = row === undefined ? undefined : order.cols.find((c) => cells.get(row)?.has(c));
    lead = row !== undefined && col !== undefined ? { row, col } : null;
  }
  return { ...sel, cells, anchor, lead };
}

/** A click. With additive (Ctrl/Cmd) it adds to the selection, or takes away what is selected already. */
export function startSelection(
  sel: GridSelection,
  order: GridOrder,
  hit: GridHit,
  additive: boolean,
): GridSelection {
  const next: GridSelection = {
    ...EMPTY_SELECTION,
    base: additive ? sel.cells : EMPTY_SELECTION.cells,
    deselect: additive && isHitSelected(sel, order, hit),
  };
  return withRange(next, order, hit, hit);
}

/** Shift+click, a drag or Shift+arrow: the range grows or shrinks from where it started. */
export function extendSelection(sel: GridSelection, order: GridOrder, hit: GridHit): GridSelection {
  if (!sel.anchor) return startSelection(sel, order, hit, false);
  return withRange(sel, order, { ...sel.anchor, kind: hit.kind }, hit);
}

export function selectCell(pos: GridPos): GridSelection {
  return {
    ...EMPTY_SELECTION,
    cells: new Map([[pos.row, new Set([pos.col])]]),
    lead: pos,
    anchor: { ...pos, kind: 'cell' },
  };
}

export function selectAll(sel: GridSelection, order: GridOrder): GridSelection {
  if (order.rows.length === 0 || order.cols.length === 0) return EMPTY_SELECTION;
  const cols = new Set(order.cols);
  const first: GridPos = { row: order.rows[0], col: order.cols[0] };
  return {
    ...EMPTY_SELECTION,
    cells: new Map(order.rows.map((r) => [r, cols])),
    lead: sel.lead ?? first,
    anchor: { ...first, kind: 'cell' },
  };
}

/** Moves the active cell by rows and columns; Infinity goes to the edge. */
export function moveSelection(
  sel: GridSelection,
  order: GridOrder,
  dRow: number,
  dCol: number,
  extend: boolean,
): GridSelection {
  if (!sel.lead || order.rows.length === 0 || order.cols.length === 0) return sel;
  const step = (len: number, at: number, by: number) => Math.min(Math.max(0, Math.max(0, at) + by), len - 1);
  const pos: GridPos = {
    row: order.rows[step(order.rows.length, order.rows.indexOf(sel.lead.row), dRow)],
    col: order.cols[step(order.cols.length, order.cols.indexOf(sel.lead.col), dCol)],
  };
  return extend
    ? extendSelection(sel, order, { ...pos, kind: sel.anchor?.kind ?? 'cell' })
    : selectCell(pos);
}

/** The next cell in reading order, or null at the end of the grid. */
export function tabSelection(sel: GridSelection, order: GridOrder, dir: 1 | -1): GridSelection | null {
  if (!sel.lead) return null;
  const width = order.cols.length;
  const at = order.rows.indexOf(sel.lead.row) * width + order.cols.indexOf(sel.lead.col) + dir;
  if (at < 0 || at >= order.rows.length * width) return null;
  return selectCell({ row: order.rows[Math.floor(at / width)], col: order.cols[at % width] });
}

export function isCellSelected(sel: GridSelection, row: string, col: number): boolean {
  return sel.cells.get(row)?.has(col) ?? false;
}

export function isRowSelected(sel: GridSelection, order: GridOrder, row: string): boolean {
  const cols = sel.cells.get(row);
  return cols !== undefined && order.cols.length > 0 && order.cols.every((c) => cols.has(c));
}

export function isHitSelected(sel: GridSelection, order: GridOrder, hit: GridHit): boolean {
  if (hit.kind === 'cell') return isCellSelected(sel, hit.row, hit.col);
  if (hit.kind === 'row') return isRowSelected(sel, order, hit.row);
  return order.rows.length > 0 && order.rows.every((r) => isCellSelected(sel, r, hit.col));
}

export interface SelectionSummary {
  /** Shown rows with a selected cell, top to bottom. */
  rows: string[];
  /** Shown columns with a selected cell, left to right. */
  cols: number[];
  cellCount: number;
}

/** What is selected among the shown cells. Filtered rows and hidden columns are left out. */
export function summarizeSelection(sel: GridSelection, order: GridOrder): SelectionSummary {
  const counts = new Map<ReadonlySet<number>, number>();
  const used = new Set<number>();
  const rows: string[] = [];
  let cellCount = 0;
  if (sel.cells.size > 0) {
    for (const row of order.rows) {
      const cols = sel.cells.get(row);
      if (!cols) continue;
      let count = counts.get(cols);
      if (count === undefined) {
        const shown = order.cols.filter((c) => cols.has(c));
        shown.forEach((c) => used.add(c));
        count = shown.length;
        counts.set(cols, count);
      }
      if (count === 0) continue;
      rows.push(row);
      cellCount += count;
    }
  }
  return { rows, cols: order.cols.filter((c) => used.has(c)), cellCount };
}

/** The selected cells as tab-separated text, the form spreadsheets paste. */
export function selectionToTSV(
  sel: GridSelection,
  summary: SelectionSummary,
  cellText: (row: string, col: number) => string,
): string {
  const quote = (s: string) => (/[\t\r\n]|^"/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  return summary.rows
    .map((row) =>
      summary.cols
        .map((col) => (isCellSelected(sel, row, col) ? quote(cellText(row, col)) : ''))
        .join('\t'),
    )
    .join('\n');
}
