import { valuesEqual } from './sqlPreview.ts';
import type { PendingChanges, QueryResponse } from './types';

/** Marks rows as deleted, or takes the mark away. */
export function setRowsDeleted(
  pending: PendingChanges,
  rowIndexes: number[],
  deleted: boolean,
): PendingChanges {
  const deletes = { ...pending.deletes };
  for (const idx of rowIndexes) {
    if (deleted) deletes[idx] = true;
    else delete deletes[idx];
  }
  return { ...pending, deletes };
}

export interface NullEdits {
  existing: { rowIndex: number; colIndex: number }[];
  inserts: { tempId: string; colName: string }[];
}

/** Stages SQL NULL in many cells at once. */
export function setCellsNull(
  pending: PendingChanges,
  result: Pick<QueryResponse, 'rows' | 'columns'>,
  edits: NullEdits,
): PendingChanges {
  const updates = { ...pending.updates };
  const copied = new Set<number>();
  for (const { rowIndex, colIndex } of edits.existing) {
    const name = result.columns[colIndex].name;
    if (!copied.has(rowIndex)) {
      updates[rowIndex] = { ...(updates[rowIndex] ?? {}) };
      copied.add(rowIndex);
    }
    if (valuesEqual(result.rows[rowIndex]?.[colIndex], null)) delete updates[rowIndex][name];
    else updates[rowIndex][name] = null;
  }
  for (const idx of copied) {
    if (Object.keys(updates[idx]).length === 0) delete updates[idx];
  }

  const byRow = new Map<string, Record<string, unknown>>();
  for (const { tempId, colName } of edits.inserts) {
    byRow.set(tempId, { ...(byRow.get(tempId) ?? {}), [colName]: null });
  }
  const inserts = pending.inserts.map((r) => {
    const nulls = byRow.get(r.tempId);
    return nulls ? { ...r, values: { ...r.values, ...nulls } } : r;
  });
  return { ...pending, updates, inserts };
}
