import { maskSql, splitStatements } from './sqlStatement.ts';

export interface QueryParam {
  /** As written: `:name`, `$1` or `${name}`. */
  token: string;
  name: string;
}

/** How a value goes into the SQL: as a quoted text, as it is written, or as NULL. */
export type ParamMode = 'value' | 'sql' | 'null';

export interface ParamValue {
  mode: ParamMode;
  text: string;
}

// `:name` is no parameter after a colon (a cast) or after a name, number or bracket (a slice).
const TOKEN = /(?<![:\w\])]):([A-Za-z_]\w*)|\$(\d+)\b|\$\{([^{}\n]+)\}/g;

/** Statements whose own text may hold $1 or name:name as part of a definition. */
const DEFINES = /^\s*(prepare|do|create\s+(or\s+replace\s+)?(function|procedure))\b/i;

function tokensOf(sql: string): { token: string; name: string; from: number }[] {
  return splitStatements(sql).flatMap((s) => {
    const code = maskSql(s.sql);
    if (DEFINES.test(code)) return [];
    return [...code.matchAll(TOKEN)].map((m) => ({
      token: m[0],
      name: m[1] ?? m[2] ?? m[3],
      from: s.from + m.index,
    }));
  });
}

/** The parameters of the SQL in the order they appear, each once. */
export function findParams(sql: string): QueryParam[] {
  const seen = new Map<string, QueryParam>();
  for (const { token, name } of tokensOf(sql)) if (!seen.has(token)) seen.set(token, { token, name });
  return [...seen.values()];
}

function literal(value: ParamValue): string {
  if (value.mode === 'null') return 'NULL';
  return value.mode === 'sql' ? value.text : `'${value.text.replace(/'/g, "''")}'`;
}

/** The SQL with each parameter's value in its place. */
export function fillParams(sql: string, values: Record<string, ParamValue>): string {
  let out = '';
  let at = 0;
  for (const { token, from } of tokensOf(sql)) {
    if (!values[token]) continue;
    out += sql.slice(at, from) + literal(values[token]);
    at = from + token.length;
  }
  return out + sql.slice(at);
}
