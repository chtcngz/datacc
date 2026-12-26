import { valuesEqual } from './sqlPreview.ts';
import type { PendingChanges, PendingInsertRow, QueryResponse } from './types';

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

/** Cells with the values to stage in them; undefined is DEFAULT. */
export interface CellValues {
  existing: { rowIndex: number; colIndex: number; value: unknown }[];
  inserts: { tempId: string; colName: string; value: unknown }[];
}

/** Stages SQL NULL, or DEFAULT if `value` is undefined, in many cells at once. */
export function setCellsTo(
  pending: PendingChanges,
  result: Pick<QueryResponse, 'rows' | 'columns'>,
  edits: CellEdits,
  value: null | undefined,
): PendingChanges {
  return setCellValues(pending, result, {
    existing: edits.existing.map((e) => ({ ...e, value })),
    inserts: edits.inserts.map((e) => ({ ...e, value })),
  });
}

/** Stages many values at once, and rows to add below the NEW ones. */
export function setCellValues(
  pending: PendingChanges,
  result: Pick<QueryResponse, 'rows' | 'columns'>,
  edits: CellValues,
  added: PendingInsertRow[] = [],
): PendingChanges {
  const updates = { ...pending.updates };
  const copied = new Set<number>();
  for (const { rowIndex, colIndex, value } of edits.existing) {
    const name = result.columns[colIndex].name;
    if (!copied.has(rowIndex)) {
      updates[rowIndex] = { ...(updates[rowIndex] ?? {}) };
      copied.add(rowIndex);
    }
    if (value !== undefined && valuesEqual(result.rows[rowIndex]?.[colIndex], value)) delete updates[rowIndex][name];
    else updates[rowIndex][name] = value;
  }
  for (const idx of copied) {
    if (Object.keys(updates[idx]).length === 0) delete updates[idx];
  }

  const byRow = new Map<string, Record<string, unknown>>();
  for (const { tempId, colName, value } of edits.inserts) {
    byRow.set(tempId, Object.assign(byRow.get(tempId) ?? {}, { [colName]: value }));
  }
  const inserts = pending.inserts.map((r) => {
    const set = byRow.get(r.tempId);
    if (!set) return r;
    const values = { ...r.values };
    for (const [name, value] of Object.entries(set)) {
      // A new row's column without a value gets its DEFAULT.
      if (value === undefined) delete values[name];
      else values[name] = value;
    }
    return { ...r, values };
  });
  return { ...pending, updates, inserts: [...inserts, ...added] };
}
