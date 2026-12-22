import {
  buildCSVFromGrid,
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

export interface ExportRow {
  /** The row with its pending edits. */
  effectiveRow: unknown[];
  /** The row as it is in the database; a NEW row has none. */
  originalRow?: unknown[];
}

export const ROW_FORMATS: {
  id: RowFormat;
  label: string;
  suffix: string;
  mime: string;
  /** Names a row that is in the database, so NEW rows are left out. */
  existingOnly?: boolean;
}[] = [
  { id: 'insert', label: 'SQL INSERT', suffix: '_inserts.sql', mime: 'text/sql' },
  { id: 'multiInsert', label: 'SQL INSERT (multi-row)', suffix: '_inserts.sql', mime: 'text/sql' },
  { id: 'update', label: 'SQL UPDATE', suffix: '_updates.sql', mime: 'text/sql', existingOnly: true },
  { id: 'delete', label: 'SQL DELETE', suffix: '_deletes.sql', mime: 'text/sql', existingOnly: true },
  { id: 'csv', label: 'CSV', suffix: '.csv', mime: 'text/csv' },
  { id: 'tsv', label: 'TSV', suffix: '.tsv', mime: 'text/tab-separated-values' },
  { id: 'json', label: 'JSON', suffix: '.json', mime: 'application/json' },
  { id: 'md', label: 'Markdown', suffix: '.md', mime: 'text/markdown' },
];

export function buildRowsText(format: RowFormat, result: QueryResponse, rows: ExportRow[]): string {
  const grid: QueryResponse = { ...result, rows: rows.map((r) => r.effectiveRow) };
  const existing = rows.filter((r) => r.originalRow !== undefined);
  switch (format) {
    case 'insert':
      return buildSQLInsertsFromGrid(grid);
    case 'multiInsert':
      return buildMultiRowInsertSQL(grid);
    case 'update':
      return existing.map((r) => buildRowUpdateSQL(result, r.effectiveRow, r.originalRow) + '\n').join('');
    case 'delete':
      return existing.map((r) => buildRowDeleteSQL(result, r.originalRow!) + '\n').join('');
    case 'csv':
      return buildCSVFromGrid(grid);
    case 'tsv':
      return buildDelimitedFromGrid(grid, '\t');
    case 'json':
      return buildJSONFromGrid(grid);
    case 'md':
      return buildMarkdownFromGrid(grid);
  }
}
