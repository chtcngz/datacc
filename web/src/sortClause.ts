import { quoteIdent } from './api.ts';

export interface SortKey {
  column: string;
  desc: boolean;
}

/** Reads an ORDER BY of plain columns; null if it holds anything else, such as an expression. */
export function parseOrderBy(text: string): SortKey[] | null {
  const keys: SortKey[] = [];
  let rest = text.trim();
  while (rest) {
    const m = /^("(?:[^"]|"")+"|[a-z_][\w$]*)(?:\s+(asc|desc))?\s*(,\s*(?=\S)|$)/i.exec(rest);
    if (!m) return null;
    const name = m[1].startsWith('"') ? m[1].slice(1, -1).replace(/""/g, '"') : m[1].toLowerCase();
    keys.push({ column: name, desc: m[2]?.toLowerCase() === 'desc' });
    rest = rest.slice(m[0].length);
  }
  return keys;
}

/** A click on a sort arrow: ascending, then descending, then not sorted. With `add` the other columns stay. */
export function nextSort(keys: SortKey[], column: string, add: boolean): SortKey[] {
  const now = keys.find((k) => k.column === column);
  const next = !now ? { column, desc: false } : now.desc ? null : { column, desc: true };
  if (!add) return next ? [next] : [];
  if (!now) return [...keys, { column, desc: false }];
  return keys.flatMap((k) => (k !== now ? [k] : next ? [next] : []));
}

export function nextOrderBy(orderBy: string, column: string, add: boolean): string {
  const keys = parseOrderBy(orderBy);
  const write = (list: SortKey[]) => list.map((k) => `${quoteIdent(k.column)} ${k.desc ? 'desc' : 'asc'}`).join(', ');
  // An ORDER BY typed by hand is kept as it is when a column is added to it.
  if (!keys && add) return `${orderBy.trim()}, ${write([{ column, desc: false }])}`;
  return write(nextSort(keys ?? [], column, add));
}

/**
 * The ORDER BY to read pages with. Rows that sort alike, or are not sorted at all, may come in another
 * order for each page, and then some are shown twice and others never. The primary key settles that.
 */
export function pagedOrderBy(orderBy: string, primaryKey: string[]): string {
  const given = orderBy.trim();
  const named = new Set((parseOrderBy(given) ?? []).map((k) => k.column));
  return [...(given ? [given] : []), ...primaryKey.filter((c) => !named.has(c)).map(quoteIdent)].join(', ');
}
