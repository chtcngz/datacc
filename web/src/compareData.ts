import { ident, qualified } from './tableSql.ts';
import { formatSQLLiteral } from './sqlPreview.ts';
import type { TableInfo } from './types';

/** A side is read in pages of this many rows, the most a query returns. */
export const PAGE = 10000;
/** More rows than this are not compared, since all of them are held in the page. */
export const MAX_ROWS = 200000;

export type TextRow = (string | null)[];

export interface DataPlan {
  /** The columns that name a row, first among `columns`. */
  key: string[];
  /** The columns that both tables have. */
  columns: string[];
  /** Their types on the right side, for the script. */
  types: string[];
}

export interface RowDifference {
  kind: 'left' | 'right' | 'changed';
  left: TextRow | null;
  right: TextRow | null;
}

export interface DataComparison {
  same: number;
  rows: RowDifference[];
}

/** What can be compared, or why nothing can. `skipped` are columns the user left out. */
export function planData(left: TableInfo, right: TableInfo, skipped: ReadonlySet<string>): DataPlan | string {
  const has = (t: TableInfo, name: string) => t.columns.some((c) => c.name === name);
  const usable = (key: string[]) => key.length > 0 && key.every((c) => has(left, c) && has(right, c));
  const key = [left.primaryKey, right.primaryKey].find(usable);
  if (!key) return 'Rows are matched by primary key, and these tables share none.';
  const common = left.columns.map((c) => c.name).filter((c) => has(right, c));
  const columns = [...key, ...common.filter((c) => !key.includes(c) && !skipped.has(c))];
  return { key, columns, types: columns.map((c) => right.columns.find((r) => r.name === c)!.type) };
}

/** The query for the rows after `last`, all values as text. */
export function pageSql(schema: string, table: string, plan: DataPlan, where: string, last: TextRow | null): string {
  // The alias matters: a bare name in ORDER BY is the text of the select list, which sorts 10 before 9.
  const keys = plan.key.map((k) => `t.${ident(k)}`).join(', ');
  const tests = [
    ...(where.trim() ? [`(${where.trim()}\n)`] : []),
    ...(last ? [`(${keys}) > (${plan.key.map((_, i) => formatSQLLiteral(last[i])).join(', ')})`] : []),
  ];
  return [
    `select ${plan.columns.map((c) => `t.${ident(c)}::text`).join(', ')}`,
    `from ${qualified(schema, table)} t`,
    ...(tests.length > 0 ? [`where ${tests.join(' and ')}`] : []),
    `order by ${keys}`,
  ].join('\n');
}

const keyOf = (row: TextRow, width: number): string => JSON.stringify(row.slice(0, width));

/** Matches rows by key. Rows of the left side come first, in their order. */
export function compareRows(plan: DataPlan, left: TextRow[], right: TextRow[]): DataComparison {
  const width = plan.key.length;
  const index = (rows: TextRow[], side: string) => {
    const map = new Map<string, TextRow>();
    for (const row of rows) {
      const key = keyOf(row, width);
      if (map.has(key)) throw new Error(`The ${side} table has several rows with the key ${row.slice(0, width).join(', ')}.`);
      map.set(key, row);
    }
    return map;
  };
  const others = index(right, 'right');
  const own = index(left, 'left');
  const rows: RowDifference[] = [];
  let same = 0;
  for (const [key, row] of own) {
    const other = others.get(key);
    if (!other) rows.push({ kind: 'left', left: row, right: null });
    else if (row.some((v, i) => v !== other[i])) rows.push({ kind: 'changed', left: row, right: other });
    else same++;
  }
  for (const [key, row] of others) if (!own.has(key)) rows.push({ kind: 'right', left: null, right: row });
  return { same, rows };
}

/** The statements that give the right table the rows of the left one. */
export function dataScript(schema: string, table: string, plan: DataPlan, rows: RowDifference[]): string {
  const target = qualified(schema, table);
  const names = plan.columns.map(ident);
  const value = (row: TextRow, i: number) => formatSQLLiteral(row[i], plan.types[i]);
  const where = (row: TextRow) => plan.key.map((_, i) => `${names[i]} = ${value(row, i)}`).join(' and ');
  const out: Record<RowDifference['kind'], string[]> = { right: [], changed: [], left: [] };
  for (const { kind, left, right } of rows) {
    if (kind === 'right') out.right.push(`delete from ${target} where ${where(right!)};`);
    else if (kind === 'left') {
      out.left.push(`insert into ${target} (${names.join(', ')}) values (${names.map((_, i) => value(left!, i)).join(', ')});`);
    } else {
      const sets = names.flatMap((n, i) => (left![i] !== right![i] ? [`${n} = ${value(left!, i)}`] : []));
      out.changed.push(`update ${target} set ${sets.join(', ')} where ${where(right!)};`);
    }
  }
  return ['begin;', ...out.right, ...out.changed, ...out.left, 'commit;'].join('\n');
}
