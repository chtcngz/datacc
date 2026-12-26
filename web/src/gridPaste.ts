import { formatCellPlainText, validateTypedValue } from './cellValue.ts';
import { parseCsv } from './importFile.ts';
import type { CellValues } from './pendingEdits';

/** Rows of cells from the clipboard; undefined is a cell that is left as it is. */
export interface PasteBlock {
  rows: unknown[][];
  /** Copied from a grid of this window, so the values are known exactly, NULL included. */
  fromGrid: boolean;
}

const lines = (text: string) => text.replace(/\r\n?/g, '\n').replace(/\n$/, '');

let lastCopy: { text: string; rows: unknown[][] } | null = null;

/** Notes the values behind a copied text: pasted into a grid, INSERTs are the cells they were made of. */
export function rememberCopy(text: string, rows: unknown[][]): void {
  lastCopy = { text: lines(text), rows };
}

/** Reads the clipboard's text as cells. `wholeText`: it is one value, whatever lines it has. */
export function readPaste(text: string, wholeText: (text: string) => boolean = () => false): PasteBlock {
  const plain = lines(text);
  if (lastCopy?.text === plain) return { rows: lastCopy.rows, fromGrid: true };
  if (!/[\t\n]/.test(plain) || wholeText(plain)) return { rows: [[plain]], fromGrid: false };
  // Without a tab a line may be empty and still be a row of its column.
  const rows = plain.includes('\t') ? parseCsv(plain, '\t') : plain.split('\n').map((line) => [line === '' ? null : line]);
  return { rows, fromGrid: false };
}

export interface PasteColumn {
  name: string;
  dataType: string;
  nullable: boolean;
  /** The server numbers it. A NEW row does not take it over from another row. */
  generated: boolean;
}

export interface PasteTarget {
  columns: PasteColumn[];
  /** Shown rows and columns, in order, and the selected ones among them. */
  order: { rows: string[]; cols: number[] };
  selected: { rows: string[]; cols: number[] };
  rowRef: (key: string) => { kind: 'existing'; rowIndex: number } | { kind: 'insert'; tempId: string };
  editable: (row: string, col: number) => boolean;
  /** The value as it is in the database. */
  stored: (rowIndex: number, col: number) => unknown;
  canAddRows: boolean;
}

export interface PastePlan extends CellValues {
  /** Rows for which there was no place below. */
  added: Record<string, unknown>[];
  cells: number;
  /** Cells that cannot be edited, or for which there is no column or row. */
  skipped: number;
}

/** The selected places a block goes to: repeated over a selection it fits into, else from its corner on. */
function places<T>(selected: T[], all: T[], length: number): (T | null)[] {
  if (selected.length > length && selected.length % length === 0) return selected;
  const from = all.indexOf(selected[0]);
  return Array.from({ length }, (_, i) => all[from + i] ?? null);
}

/** Where the cells go. Nothing is changed if a value does not fit its column: the reason is thrown. */
export function planPaste(block: PasteBlock, target: PasteTarget): PastePlan {
  const plan: PastePlan = { existing: [], inserts: [], added: [], cells: 0, skipped: 0 };
  const { order, selected, columns } = target;
  const width = block.rows.reduce((max, r) => Math.max(max, r.length), 0);
  if (width === 0 || selected.rows.length === 0 || selected.cols.length === 0) return plan;

  // One value fills every selected cell. NEW rows stand above the stored ones: rows pasted into them
  // do not run on into those.
  const intoNew = target.rowRef(selected.rows[0]).kind === 'insert';
  const below = intoNew ? order.rows.filter((r) => target.rowRef(r).kind === 'insert') : order.rows;
  const rows = places(selected.rows, below, block.rows.length);
  const cols = places(selected.cols, order.cols, width);

  rows.forEach((row, r) => {
    const source = block.rows[r % block.rows.length];
    const ref = row === null ? null : target.rowRef(row);
    const fresh: Record<string, unknown> = {};
    cols.forEach((col, c) => {
      const raw = source[c % width];
      if (raw === undefined) return;
      if (col === null || (row === null ? !target.canAddRows : !target.editable(row, col))) {
        plan.skipped++;
        return;
      }
      const column = columns[col];
      if (ref?.kind !== 'existing' && block.fromGrid && column.generated) return;
      const was = ref?.kind === 'existing' ? target.stored(ref.rowIndex, col) : undefined;
      let value: unknown;
      if (raw === null && !column.nullable) {
        // A spreadsheet has no empty text of its own.
        if (block.fromGrid || !isText(column.dataType)) {
          throw new Error(`${column.name} cannot be NULL`);
        }
        value = '';
      } else if (raw === null) {
        value = null;
      } else {
        const text = formatCellPlainText(raw);
        if (was !== null && was !== undefined && formatCellPlainText(was) === text) {
          value = was;
        } else {
          const read = validateTypedValue(text, column.dataType);
          if (!read.ok) throw new Error(`${column.name}, "${text.slice(0, 30)}": ${read.error}`);
          value = read.value;
        }
      }
      plan.cells++;
      if (ref?.kind === 'existing') plan.existing.push({ rowIndex: ref.rowIndex, colIndex: col, value });
      else if (ref) plan.inserts.push({ tempId: ref.tempId, colName: column.name, value });
      else fresh[column.name] = value;
    });
    if (row === null && Object.keys(fresh).length > 0) plan.added.push(fresh);
  });
  return plan;
}

const isText = (dataType: string) => /^(text|varchar|bpchar|char|name|citext)/i.test(dataType);

/** What was pasted, for the status line. */
export function describePaste({ cells, added, skipped }: PastePlan): string {
  if (cells === 0) return 'Nothing pasted: these cells cannot be edited';
  const parts = [`Pasted ${cells} ${cells === 1 ? 'cell' : 'cells'}`];
  if (added.length > 0) parts.push(`${added.length} NEW ${added.length === 1 ? 'row' : 'rows'}`);
  if (skipped > 0) parts.push(`${skipped} left out`);
  return parts.join(' · ');
}
