import type { ExportOutcome } from './types';

const count = (n: number) => n.toLocaleString('en-US');

/** For an export that ended before its last row. The file is not saved. */
export function cutExportMessage(outcome: ExportOutcome | undefined): string {
  const why = outcome?.error ?? 'the connection was lost';
  const rows = outcome?.rows ? ` after ${count(outcome.rows)} rows` : '';
  return `The export was cut off${rows}, so no file was saved: ${why}`;
}

/** Excel has no room for longer texts in a cell. */
export const cutCellsNotice = (cells: number): string =>
  `${count(cells)} ${cells === 1 ? 'text was' : 'texts were'} cut to 32,767 characters, the most a cell of Excel holds. CSV and JSON keep them whole.`;

/** For one that has less than there is; null if it has everything. */
export function truncatedExportNotice(outcome: ExportOutcome | undefined): string | null {
  const notices: string[] = [];
  if (outcome?.truncated) {
    notices.push(`The file has the first ${count(outcome.rows)} rows, the most an export takes. There are more: filter the table to export the rest.`);
  }
  if (outcome?.cutCells) notices.push(cutCellsNotice(outcome.cutCells));
  return notices.join(' ') || null;
}
