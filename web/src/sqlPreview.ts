import { quoteIdent } from './api.ts';
import { columnsIn, sourceTables } from './resultSource.ts';
import type {
  PendingChanges,
  QueryColumn,
  QueryResponse,
  ResultSet,
  ResultTableMeta,
  TableChanges,
  UpdateRow,
} from './types';

export function emptyPendingChanges(): PendingChanges {
  return { inserts: [], updates: {}, deletes: {} };
}

export function countPendingChanges(pending: PendingChanges): {
  inserts: number;
  updates: number;
  deletes: number;
  total: number;
} {
  const inserts = pending.inserts.length;
  const deletes = Object.keys(pending.deletes).filter((k) => pending.deletes[Number(k)]).length;
  let updates = 0;
  for (const key of Object.keys(pending.updates)) {
    const idx = Number(key);
    if (pending.deletes[idx]) continue;
    if (Object.keys(pending.updates[idx] ?? {}).length > 0) {
      updates++;
    }
  }
  return { inserts, updates, deletes, total: inserts + updates + deletes };
}

/** Checks whether an edited value matches the original grid cell value losslessly. */
export function valuesEqual(original: unknown, next: unknown): boolean {
  if (original === next) return true;
  if (original === null || next === null) return false;
  if (original === undefined || next === undefined) return false;
  if (typeof original === 'object' || typeof next === 'object') {
    try {
      return JSON.stringify(original) === JSON.stringify(next);
    } catch {
      return false;
    }
  }
  if (typeof original === 'number' && typeof next === 'string') {
    return String(original) === next;
  }
  if (typeof original === 'boolean' && typeof next === 'boolean') {
    return original === next;
  }
  return false;
}

/** The original primary key of a row, never the edited one. `columns` have their names in the table. */
function extractOriginalPK(table: ResultTableMeta, columns: QueryColumn[], row: unknown[]): Record<string, unknown> {
  const pk: Record<string, unknown> = {};
  for (const name of table.primaryKey) {
    const at = columns.findIndex((c) => c.name === name);
    if (at >= 0) pk[name] = row[at];
  }
  return pk;
}

/** Splits the changes of a row into those of its table's columns, under their names in the table. */
function splitChanges(changes: Record<string, unknown>, result: ResultSet, own: QueryColumn[]) {
  const set: Record<string, unknown> = {};
  const defaults: string[] = [];
  result.columns.forEach((c, i) => {
    if (!own[i].name || !(c.name in changes)) return;
    if (changes[c.name] === undefined) defaults.push(own[i].name);
    else set[own[i].name] = changes[c.name];
  });
  return { set, defaults };
}

/** The pending changes of one of the result's tables. */
function tableChanges(result: ResultSet, table: ResultTableMeta, at: number, pending: PendingChanges): TableChanges {
  const own = columnsIn(result.columns, at);
  const deletes = Object.keys(pending.deletes)
    .map(Number)
    .filter((idx) => pending.deletes[idx] && result.rows[idx] !== undefined)
    .sort((a, b) => a - b)
    .map((idx) => ({ pk: extractOriginalPK(table, own, result.rows[idx]) }));

  // A join repeats a row of one table; all edits of it make one update.
  const byKey = new Map<string, UpdateRow & { defaults: string[] }>();
  const edited = Object.keys(pending.updates)
    .map(Number)
    .filter((idx) => !pending.deletes[idx] && result.rows[idx] !== undefined)
    .sort((a, b) => a - b);
  for (const idx of edited) {
    const { set, defaults } = splitChanges(pending.updates[idx] ?? {}, result, own);
    if (Object.keys(set).length + defaults.length === 0) continue;
    const pk = extractOriginalPK(table, own, result.rows[idx]);
    const update = byKey.get(JSON.stringify(pk)) ?? { pk, changes: {}, defaults: [] };
    // The last edit of a column wins, whichever kind it is.
    update.defaults = [...new Set([...update.defaults.filter((n) => !(n in set)), ...defaults])];
    update.changes = { ...update.changes, ...set };
    for (const n of defaults) delete update.changes[n];
    byKey.set(JSON.stringify(pk), update);
  }
  const updates = [...byKey.values()].map(({ defaults, ...u }) => (defaults.length > 0 ? { ...u, defaults } : u));

  const inserts = pending.inserts.map((row) => ({ values: splitChanges(row.values, result, own).set }));
  return { schema: table.schema, table: table.name, inserts, updates, deletes };
}

/** The pending changes by table: one for a table, for a join those that have any. */
export function changesByTable(result: ResultSet, pending: PendingChanges): TableChanges[] {
  if (result.table) return [tableChanges(result, result.table, 0, pending)];
  return sourceTables(result)
    .map((t, i) => tableChanges(result, t, i, { ...emptyPendingChanges(), updates: pending.updates }))
    .filter((c) => c.updates.length > 0);
}

function isPGArrayType(pgType?: string): boolean {
  if (!pgType) return false;
  const t = pgType.toLowerCase();
  return t.startsWith('_') || t.endsWith('[]') || t.includes('array');
}

function isPGNumericType(pgType?: string): boolean {
  if (!pgType) return false;
  const t = pgType.toLowerCase();
  return (
    t === 'int2' ||
    t === 'int4' ||
    t === 'int8' ||
    t === 'oid' ||
    t === 'numeric' ||
    t === 'decimal' ||
    t === 'float4' ||
    t === 'float8' ||
    t.startsWith('int') ||
    t.startsWith('numeric') ||
    t.startsWith('float')
  );
}

function formatPGArrayElement(el: unknown): string {
  if (el === null || el === undefined) return 'NULL';
  if (typeof el === 'boolean') return el ? 'true' : 'false';
  if (typeof el === 'number') return String(el);
  if (Array.isArray(el)) {
    return `{${el.map(formatPGArrayElement).join(',')}}`;
  }
  const str = typeof el === 'object' ? JSON.stringify(el) : String(el);
  const escaped = str.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return `"${escaped}"`;
}

export function formatSQLLiteral(value: unknown, pgType?: string): string {
  if (value === null) return 'NULL';
  if (value === undefined) return 'DEFAULT';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : `'${String(value)}'`;
  }
  if (Array.isArray(value) && isPGArrayType(pgType)) {
    const arrLiteral = `{${value.map(formatPGArrayElement).join(',')}}`;
    return `'${arrLiteral.replace(/'/g, "''")}'`;
  }
  if (typeof value === 'object') {
    const jsonText = JSON.stringify(value);
    const escaped = jsonText.replace(/'/g, "''");
    if (pgType && (pgType === 'json' || pgType === 'jsonb')) {
      return `'${escaped}'::${pgType}`;
    }
    return `'${escaped}'`;
  }
  const str = String(value);
  if (isPGNumericType(pgType) && /^-?\d+(\.\d+)?$/.test(str.trim())) {
    return str.trim();
  }
  const escaped = str.replace(/'/g, "''");
  if (pgType === 'jsonb' || pgType === 'json') {
    return `'${escaped}'::${pgType}`;
  }
  return `'${escaped}'`;
}

function getQualifiedTableName(result: QueryResponse): string {
  if (result.table) {
    return `${quoteIdent(result.table.schema)}.${quoteIdent(result.table.name)}`;
  }
  return '"table_name"';
}

function buildWhereClauseFromRow(result: QueryResponse, originalRow: unknown[]): string {
  const columnTest = (idx: number): string => {
    const { name, dataType } = result.columns[idx];
    const val = originalRow[idx];
    return val === null || val === undefined
      ? `${quoteIdent(name)} IS NULL`
      : `${quoteIdent(name)} = ${formatSQLLiteral(val, dataType)}`;
  };
  const pkIdx = (result.table?.primaryKey ?? []).map((pk) =>
    result.columns.findIndex((c) => c.name === pk),
  );
  if (pkIdx.length > 0 && pkIdx.every((idx) => idx >= 0)) {
    return pkIdx.map(columnTest).join(' AND ');
  }
  // Without the whole primary key, one column could match other rows too, so every column is tested.
  // json has no equality operator in PostgreSQL.
  const parts = result.columns
    .map((c, idx) => (c.dataType === 'json' && originalRow[idx] != null ? '' : columnTest(idx)))
    .filter(Boolean);
  return parts.length > 0 ? parts.join(' AND ') : '1 = 0';
}

export function buildRowInsertSQL(result: QueryResponse, effectiveRow: unknown[]): string {
  const qualified = getQualifiedTableName(result);
  const cols = result.columns.map((c) => quoteIdent(c.name || 'column')).join(', ');
  const vals = result.columns
    .map((c, i) => formatSQLLiteral(effectiveRow[i], c.dataType))
    .join(', ');
  return `INSERT INTO ${qualified} (${cols}) VALUES (${vals});`;
}

export function buildRowUpdateSQL(
  result: QueryResponse,
  effectiveRow: unknown[],
  originalRow?: unknown[],
): string {
  const qualified = getQualifiedTableName(result);
  const pkSet = new Set(result.table?.primaryKey ?? []);
  const setParts: string[] = [];
  for (let i = 0; i < result.columns.length; i++) {
    const c = result.columns[i];
    if (pkSet.has(c.name)) continue;
    setParts.push(`${quoteIdent(c.name || 'column')} = ${formatSQLLiteral(effectiveRow[i], c.dataType)}`);
  }
  if (setParts.length === 0) {
    for (let i = 0; i < result.columns.length; i++) {
      const c = result.columns[i];
      setParts.push(`${quoteIdent(c.name || 'column')} = ${formatSQLLiteral(effectiveRow[i], c.dataType)}`);
    }
  }
  const where = buildWhereClauseFromRow(result, originalRow ?? effectiveRow);
  return `UPDATE ${qualified} SET ${setParts.join(', ')} WHERE ${where};`;
}

export function buildRowDeleteSQL(result: QueryResponse, originalRow: unknown[]): string {
  const qualified = getQualifiedTableName(result);
  const where = buildWhereClauseFromRow(result, originalRow);
  return `DELETE FROM ${qualified} WHERE ${where};`;
}

export function buildSQLInsertsFromGrid(
  result: QueryResponse,
  rowsToExport?: unknown[][],
): string {
  const rows = rowsToExport ?? result.rows;
  if (rows.length === 0) {
    return `-- No rows to export for ${getQualifiedTableName(result)}\n`;
  }
  return rows.map((row) => buildRowInsertSQL(result, row)).join('\n') + '\n';
}

/** One INSERT statement that holds every row. */
export function buildMultiRowInsertSQL(result: QueryResponse): string {
  if (result.rows.length === 0) return buildSQLInsertsFromGrid(result);
  const cols = result.columns.map((c) => quoteIdent(c.name || 'column')).join(', ');
  const tuples = result.rows.map(
    (row) => `  (${result.columns.map((c, i) => formatSQLLiteral(row[i], c.dataType)).join(', ')})`,
  );
  return `INSERT INTO ${getQualifiedTableName(result)} (${cols}) VALUES\n${tuples.join(',\n')};\n`;
}

/** Builds a human-readable BEGIN ... COMMIT SQL preview matching mutateData execution order. */
export function buildPreviewSQL(result: ResultSet, pending: PendingChanges): string {
  const lines: string[] = ['BEGIN;'];
  for (const change of changesByTable(result, pending)) {
    const table = sourceTables(result).find((t) => t.schema === change.schema && t.name === change.table);
    lines.push(...changeStatements(change, new Map(table?.columns.map((c) => [c.name, c.type]))));
  }
  lines.push('COMMIT;');
  return lines.join('\n');
}

function changeStatements(payload: TableChanges, colTypeMap: Map<string, string>): string[] {
  const qualified = `${quoteIdent(payload.schema)}.${quoteIdent(payload.table)}`;
  const lines: string[] = [];

  for (const del of payload.deletes) {
    const where = Object.entries(del.pk)
      .map(([k, v]) => `${quoteIdent(k)} = ${formatSQLLiteral(v, colTypeMap.get(k))}`)
      .join(' AND ');
    lines.push(`DELETE FROM ${qualified} WHERE ${where};`);
  }

  for (const upd of payload.updates) {
    const sets = [...Object.entries(upd.changes), ...(upd.defaults ?? []).map((n): [string, unknown] => [n, undefined])]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${quoteIdent(k)} = ${formatSQLLiteral(v, colTypeMap.get(k))}`)
      .join(', ');
    const where = Object.entries(upd.pk)
      .map(([k, v]) => `${quoteIdent(k)} = ${formatSQLLiteral(v, colTypeMap.get(k))}`)
      .join(' AND ');
    lines.push(`UPDATE ${qualified} SET ${sets} WHERE ${where};`);
  }

  for (const ins of payload.inserts) {
    const entries = Object.entries(ins.values).sort(([a], [b]) => a.localeCompare(b));
    if (entries.length === 0) {
      lines.push(`INSERT INTO ${qualified} DEFAULT VALUES;`);
    } else {
      const cols = entries.map(([k]) => quoteIdent(k)).join(', ');
      const vals = entries.map(([k, v]) => formatSQLLiteral(v, colTypeMap.get(k))).join(', ');
      lines.push(`INSERT INTO ${qualified} (${cols}) VALUES (${vals});`);
    }
  }

  return lines;
}

function escapeCSVField(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function cellToCSVString(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'boolean' || typeof value === 'number') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function buildCSVFromGrid(result: QueryResponse): string {
  const header = result.columns.map((c) => escapeCSVField(c.label ?? c.name)).join(',');
  const lines = [header];
  for (const row of result.rows) {
    const fields = result.columns.map((_, i) => escapeCSVField(cellToCSVString(row[i])));
    lines.push(fields.join(','));
  }
  return lines.join('\r\n') + '\r\n';
}

export function buildDelimitedFromGrid(result: QueryResponse, delim: string): string {
  const lines = [result.columns.map((c) => c.label ?? c.name).join(delim)];
  for (const row of result.rows) {
    lines.push(row.map((v) => cellToCSVString(v).replace(/\r?\n|\t/g, ' ')).join(delim));
  }
  return lines.join('\n');
}

export function buildMarkdownFromGrid(result: QueryResponse): string {
  const esc = (v: unknown) =>
    v === null || v === undefined
      ? 'NULL'
      : cellToCSVString(v).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
  const lines = [
    `| ${result.columns.map((c) => c.label ?? c.name).join(' | ')} |`,
    `| ${result.columns.map(() => '---').join(' | ')} |`,
  ];
  for (const row of result.rows) {
    lines.push(`| ${row.map(esc).join(' | ')} |`);
  }
  return lines.join('\n');
}

export function deduplicateColumnNames(cols: string[]): string[] {
  const used = new Set<string>();
  return cols.map((raw) => {
    const base = raw || 'column';
    if (!used.has(base)) {
      used.add(base);
      return base;
    }
    let n = 2;
    while (used.has(`${base}_${n}`)) n++;
    const unique = `${base}_${n}`;
    used.add(unique);
    return unique;
  });
}

export function buildJSONFromGrid(result: QueryResponse): string {
  const keys = deduplicateColumnNames(result.columns.map((c) => c.name));
  const records = result.rows.map((row) => {
    const obj: Record<string, unknown> = {};
    for (let i = 0; i < keys.length; i++) {
      obj[keys[i]] = row[i] === undefined ? null : row[i];
    }
    return obj;
  });
  return JSON.stringify(records, null, 2) + '\n';
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
