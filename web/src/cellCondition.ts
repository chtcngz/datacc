import { ident } from './tableSql.ts';
import { formatSQLLiteral } from './sqlPreview.ts';
import type { QueryColumn, TableRelation } from './types';

/** A choice of the "Filter by" menu: what it is called and the WHERE condition it adds. */
export interface CellCondition {
  label: string;
  sql: string;
}

/** The rows of another table that a row is tied to by a foreign key. */
export interface RelatedRows {
  schema: string;
  table: string;
  where: string;
  /** The condition in short, for a title. */
  summary: string;
}

const MAX_LABEL = 40;
const MAX_VALUES = 200;

const ORDERED = /^(int|float|numeric|decimal|money|oid|date|time|interval|serial|bigint|smallint|real|double)/;
const TEXT = /^(text|varchar|bpchar|char|name|citext|character)/;
/** Types without an = operator, or whose shown value is not one to compare with. */
const NOT_COMPARABLE = /^(json$|xml|bytea|point|line|lseg|box|path|polygon|circle|_|unknown)|\[\]$/;

function literal(value: unknown, dataType: string): string {
  // A bare 0.1 is numeric, and no float4 equals it.
  if (dataType.startsWith('float')) return `'${String(value)}'`;
  return formatSQLLiteral(value, dataType);
}

const short = (text: string): string => {
  const line = text.replace(/\s+/g, ' ');
  return line.length > MAX_LABEL ? `${line.slice(0, MAX_LABEL - 1)}…` : line;
};

/** The conditions offered for the selected values of one column; `values` holds no unset ones. */
export function conditionsFor(column: QueryColumn, values: unknown[]): CellCondition[] {
  const name = ident(column.name);
  const type = column.dataType.toLowerCase();
  const literals = [
    ...new Set(values.filter((v) => v !== null && v !== undefined).map((v) => literal(v, type))),
  ].slice(0, MAX_VALUES);
  const conditions: CellCondition[] = [];
  const add = (test: string) => conditions.push({ label: short(`${column.name} ${test}`), sql: `${name} ${test}` });

  if (!NOT_COMPARABLE.test(type)) {
    if (literals.length === 1) {
      const [value] = literals;
      add(`= ${value}`);
      add(`<> ${value}`);
      if (ORDERED.test(type)) {
        add(`> ${value}`);
        add(`< ${value}`);
      }
      const text = values.find((v) => typeof v === 'string');
      if (TEXT.test(type) && typeof text === 'string' && text !== '') {
        const pattern = formatSQLLiteral(`%${text.replace(/[\\%_]/g, '\\$&')}%`);
        add(`LIKE ${pattern}`);
        add(`NOT LIKE ${pattern}`);
      }
    } else if (literals.length > 1) {
      add(`IN (${literals.join(', ')})`);
      add(`NOT IN (${literals.join(', ')})`);
    }
  }
  add('IS NULL');
  add('IS NOT NULL');
  return conditions;
}

/** Adds a condition to what the WHERE box holds. */
export function addCondition(where: string, condition: string): string {
  const current = where.trim();
  if (!current) return condition;
  if (current === condition || current.endsWith(` AND ${condition}`)) return current;
  return `${/\bor\b/i.test(current) ? `(${current})` : current} AND ${condition}`;
}

/** Where a foreign key leads from a row; null if one of its columns is missing or empty. */
export function relatedRows(
  relation: TableRelation,
  columns: QueryColumn[],
  row: unknown[],
): RelatedRows | null {
  const tests: string[] = [];
  const parts: string[] = [];
  for (const [i, own] of relation.columns.entries()) {
    const at = columns.findIndex((c) => c.name === own);
    const value = at < 0 ? undefined : row[at];
    if (value === null || value === undefined) return null;
    const test = `= ${literal(value, columns[at].dataType.toLowerCase())}`;
    tests.push(`${ident(relation.otherColumns[i])} ${test}`);
    parts.push(`${relation.otherColumns[i]} ${test}`);
  }
  return {
    schema: relation.schema,
    table: relation.table,
    where: tests.join(' AND '),
    summary: short(parts.join(', ')),
  };
}

/** A condition on the table's own columns, to show how a filter is written. */
export function filterExample(columns: { name: string; dataType: string }[] | undefined): string {
  const pick = (type: RegExp) => columns?.find((c) => type.test(c.dataType));
  const text = columns?.find((c) => /^(status|state|name|type|email|title)$/i.test(c.name));
  if (text) return `${ident(text.name)} = '...'`;
  const number = pick(/int|numeric|float|double|real/i);
  if (number) return `${ident(number.name)} > 100`;
  return `${ident(columns?.[0]?.name ?? 'id')} IS NOT NULL`;
}
