import type { ExportOutcome } from './types';

const count = (n: number) => n.toLocaleString('en-US');

/** For an export that ended before its last row. The file is not saved. */
export function cutExportMessage(outcome: ExportOutcome | undefined): string {
  const why = outcome?.error ?? 'the connection was lost';
  const rows = outcome?.rows ? ` after ${count(outcome.rows)} rows` : '';
  return `The export was cut off${rows}, so no file was saved: ${why}`;
}

/** For one that has less than there is; null if it has everything. */
export function truncatedExportNotice(outcome: ExportOutcome | undefined): string | null {
  if (!outcome?.truncated) return null;
  return `The file has the first ${count(outcome.rows)} rows, the most an export takes. There are more: filter the table to export the rest.`;
}
