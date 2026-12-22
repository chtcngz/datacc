import { extractActiveStatement } from './sqlStatement.ts';
import type { SchemaResponse, TableInfo } from './types';

/** A table or view, or one of its columns. */
export interface SqlObject {
  schemaName: string;
  table: TableInfo;
  column?: string;
}

/** The tables a statement names, with their aliases. */
export function parseTableRefs(sqlText: string): Array<{ schema?: string; table: string; alias?: string }> {
  const refs: Array<{ schema?: string; table: string; alias?: string }> = [];
  const re = /\b(?:from|join|update|into)\s+((?:"[^"]+"|[A-Za-z_][A-Za-z0-9_]*)(?:\.(?:"[^"]+"|[A-Za-z_][A-Za-z0-9_]*))?)(?:\s+(?:as\s+)?([A-Za-z_][A-Za-z0-9_]*))?/gi;
  const stopWords = new Set(['where', 'on', 'set', 'join', 'left', 'right', 'inner', 'outer', 'cross', 'full', 'group', 'order', 'limit', 'offset', 'having', 'union', 'values', 'select', 'returning']);
  let m: RegExpExecArray | null;
  while ((m = re.exec(sqlText)) !== null) {
    const rawTarget = m[1].replace(/"/g, '');
    const parts = rawTarget.split('.');
    const schema = parts.length === 2 ? parts[0] : undefined;
    const table = parts.length === 2 ? parts[1] : parts[0];
    const rawAlias = m[2];
    const alias = rawAlias && !stopWords.has(rawAlias.toLowerCase()) ? rawAlias : undefined;
    refs.push({ schema, table, alias });
  }
  return refs;
}

export function findTable(
  schema: SchemaResponse | null,
  tableName: string,
  schemaName?: string,
  activeSchema?: string,
): { schema: string; table: TableInfo } | null {
  if (!schema) return null;
  const tLower = tableName.toLowerCase();
  if (schemaName) {
    const sc = schema.schemas.find((s) => s.name.toLowerCase() === schemaName.toLowerCase());
    const t = sc?.tables.find((x) => x.name.toLowerCase() === tLower);
    return sc && t ? { schema: sc.name, table: t } : null;
  }
  const preferredOrder = [
    ...(activeSchema ? [activeSchema] : []),
    'public',
    ...schema.schemas.map((s) => s.name),
  ];
  for (const sName of preferredOrder) {
    const sc = schema.schemas.find((s) => s.name === sName);
    const t = sc?.tables.find((x) => x.name.toLowerCase() === tLower);
    if (sc && t) return { schema: sc.name, table: t };
  }
  return null;
}

const NAME = /"(?:[^"]|"")+"|[\p{L}_][\p{L}\p{N}_$]*/gu;

/** The table or column that the name at a place in the SQL stands for. */
export function objectAt(
  text: string,
  pos: number,
  schema: SchemaResponse | null,
  activeSchema?: string,
): SqlObject | null {
  const lineStart = text.lastIndexOf('\n', pos - 1) + 1;
  const line = text.slice(lineStart).split('\n', 1)[0];
  const names = [...line.matchAll(NAME)].map((m) => ({
    name: m[0].startsWith('"') ? m[0].slice(1, -1).replace(/""/g, '"') : m[0],
    from: lineStart + m.index,
    to: lineStart + m.index + m[0].length,
  }));
  const at = names.findIndex((n) => n.from <= pos && pos <= n.to);
  if (at < 0) return null;
  const { name, from } = names[at];
  const before = names[at - 1];
  const qualifier = before && text.slice(before.to, from).trim() === '.' ? before.name : undefined;

  const asTable = findTable(schema, name, qualifier, activeSchema);
  if (asTable) return { schemaName: asTable.schema, table: asTable.table };

  const statement = extractActiveStatement(text, pos, pos)?.sql ?? text;
  const refs = parseTableRefs(statement);
  const same = (a: string | undefined, b: string) => a?.toLowerCase() === b.toLowerCase();
  const alias = refs.find((r) => same(r.alias, name));
  if (!qualifier && alias) {
    const found = findTable(schema, alias.table, alias.schema, activeSchema);
    if (found) return { schemaName: found.schema, table: found.table };
  }
  const owners = qualifier ? refs.filter((r) => same(r.alias, qualifier) || same(r.table, qualifier)) : refs;
  for (const ref of owners) {
    const found = findTable(schema, ref.table, ref.schema, activeSchema);
    const column = found?.table.columns.find((c) => same(c.name, name));
    if (found && column) return { schemaName: found.schema, table: found.table, column: column.name };
  }
  return null;
}
