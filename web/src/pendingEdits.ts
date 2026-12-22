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

export interface CellEdits {
  existing: { rowIndex: number; colIndex: number }[];
  inserts: { tempId: string; colName: string }[];
}

/** Stages SQL NULL, or DEFAULT if `value` is undefined, in many cells at once. */
export function setCellsTo(
  pending: PendingChanges,
  result: Pick<QueryResponse, 'rows' | 'columns'>,
  edits: CellEdits,
  value: null | undefined,
): PendingChanges {
  const updates = { ...pending.updates };
  const copied = new Set<number>();
  for (const { rowIndex, colIndex } of edits.existing) {
    const name = result.columns[colIndex].name;
    if (!copied.has(rowIndex)) {
      updates[rowIndex] = { ...(updates[rowIndex] ?? {}) };
      copied.add(rowIndex);
    }
    if (value === null && valuesEqual(result.rows[rowIndex]?.[colIndex], null)) delete updates[rowIndex][name];
    else updates[rowIndex][name] = value;
  }
  for (const idx of copied) {
    if (Object.keys(updates[idx]).length === 0) delete updates[idx];
  }

  const byRow = new Map<string, string[]>();
  for (const { tempId, colName } of edits.inserts) {
    byRow.set(tempId, [...(byRow.get(tempId) ?? []), colName]);
  }
  const inserts = pending.inserts.map((r) => {
    const names = byRow.get(r.tempId);
    if (!names) return r;
    const values = { ...r.values };
    for (const name of names) {
      // A new row's column without a value gets its DEFAULT.
      if (value === undefined) delete values[name];
      else values[name] = value;
    }
    return { ...r, values };
  });
  return { ...pending, updates, inserts };
}
