import {
  buildDelimitedFromGrid,
  buildJSONFromGrid,
  buildMarkdownFromGrid,
  buildMultiRowInsertSQL,
  buildRowDeleteSQL,
  buildRowUpdateSQL,
  buildSQLInsertsFromGrid,
} from './sqlPreview.ts';
import type { QueryResponse } from './types';

export type RowFormat = 'insert' | 'multiInsert' | 'update' | 'delete' | 'csv' | 'tsv' | 'json' | 'md';
/** Excel is a file only: it cannot be copied as text. */
export type FileFormat = RowFormat | 'xlsx';

export interface ExportRow {
  /** The row with its pending edits. */
  effectiveRow: unknown[];
  /** The row as it is in the database; a NEW row has none. */
  originalRow?: unknown[];
  /** The columns of this row that are wanted, by index in result.columns; all if absent. */
  picked?: ReadonlySet<number>;
}

export interface RowFormatInfo {
  id: RowFormat;
  label: string;
  /** On the toolbar's button. */
  short: string;
  suffix: string;
  mime: string;
  /** Names a row that is in the database, so NEW rows are left out. */
  existingOnly?: boolean;
}

export const ROW_FORMATS: RowFormatInfo[] = [
  { id: 'insert', label: 'SQL INSERT', short: 'INSERT', suffix: '_inserts.sql', mime: 'text/sql' },
  { id: 'multiInsert', label: 'SQL INSERT (one statement)', short: 'INSERT (one)', suffix: '_inserts.sql', mime: 'text/sql' },
  { id: 'update', label: 'SQL UPDATE', short: 'UPDATE', suffix: '_updates.sql', mime: 'text/sql', existingOnly: true },
  { id: 'delete', label: 'SQL DELETE', short: 'DELETE', suffix: '_deletes.sql', mime: 'text/sql', existingOnly: true },
  { id: 'csv', label: 'CSV', short: 'CSV', suffix: '.csv', mime: 'text/csv' },
  { id: 'tsv', label: 'TSV (tab-separated)', short: 'TSV', suffix: '.tsv', mime: 'text/tab-separated-values' },
  { id: 'json', label: 'JSON', short: 'JSON', suffix: '.json', mime: 'application/json' },
  { id: 'md', label: 'Markdown', short: 'Markdown', suffix: '.md', mime: 'text/markdown' },
];

export const isRowFormat = (v: unknown): v is RowFormat => ROW_FORMATS.some((f) => f.id === v);
export const formatInfo = (id: RowFormat): RowFormatInfo => ROW_FORMATS.find((f) => f.id === id)!;

/** The given columns of a result, with other rows. */
function narrowed(result: QueryResponse, cols: number[], rows: unknown[][]): QueryResponse {
  return { ...result, columns: cols.map((c) => result.columns[c]), rows };
}

/** `cols` are the columns in the order to write them; `header` puts their names above CSV and TSV. */
export function buildRowsText(
  format: RowFormat,
  result: QueryResponse,
  rows: ExportRow[],
  { cols = result.columns.map((_, i) => i), header = true }: { cols?: number[]; header?: boolean } = {},
): string {
  const colsOf = (r: ExportRow) => (r.picked ? cols.filter((c) => r.picked!.has(c)) : cols);
  const grid = () =>
    narrowed(result, cols, rows.map((r) => cols.map((c) => (!r.picked || r.picked.has(c) ? r.effectiveRow[c] : undefined))));
  switch (format) {
    case 'insert':
    case 'multiInsert': {
      // Rows of which the same columns are wanted, one after another, go together.
      const groups: { cols: number[]; rows: unknown[][] }[] = [];
      for (const r of rows) {
        const own = colsOf(r);
        let last = groups[groups.length - 1];
        if (last?.cols.join() !== own.join()) groups.push((last = { cols: own, rows: [] }));
        last.rows.push(own.map((c) => r.effectiveRow[c]));
      }
      const build = format === 'insert' ? buildSQLInsertsFromGrid : buildMultiRowInsertSQL;
      return groups.map((g) => build(narrowed(result, g.cols, g.rows))).join('');
    }
    case 'update':
      return rows
        .filter((r) => r.originalRow)
        .map((r) => buildRowUpdateSQL(result, r.effectiveRow, r.originalRow, colsOf(r)) + '\n')
        .join('');
    case 'delete':
      return rows
        .filter((r) => r.originalRow)
        .map((r) => buildRowDeleteSQL(result, r.originalRow!) + '\n')
        .join('');
    case 'csv':
      return buildDelimitedFromGrid(grid(), ',', header);
    case 'tsv':
      return buildDelimitedFromGrid(grid(), '\t', header);
    case 'json':
      return buildJSONFromGrid(grid());
    case 'md':
      return buildMarkdownFromGrid(grid());
  }
}
