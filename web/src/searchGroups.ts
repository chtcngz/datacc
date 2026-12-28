import { matchScore, rank } from './searchRank.ts';

/** What search everywhere looks through. The names in Redis, Kafka and NATS are asked for while one types. */
export type SearchKind = 'postgres' | 'redis' | 'kafka' | 'nats' | 'action';

/** Names what can be found, for the search box; `long` for the wider one of the search itself. */
export function searchable(ready: { postgres: boolean; redis: boolean; kafka: boolean; nats: boolean }, long = false): string {
  const names = [ready.redis && 'keys', ready.kafka && 'topics', ready.nats && 'streams'].filter(Boolean) as string[];
  if (names.length === 0) return long ? 'tabs, tables, columns and actions' : 'tables, tabs and actions';
  if (ready.postgres) names.unshift('tables');
  if (long || names.length === 1) names.push('actions');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

export interface Named {
  id: string;
  label: string;
  /** Offered only once this many characters are typed; columns are too many otherwise. */
  minChars?: number;
  /** After the others that fit as well, such as Kafka's own topics. */
  last?: boolean;
}

export interface SearchGroup<T extends Named> {
  kind: SearchKind;
  items: T[];
  /** All that fit; items are only the first of them. */
  total: number;
}

/** Shown at once in a list of one kind. */
export const LIST_LIMIT = 80;
/** Shown of each kind where several stand below each other. */
export const GROUP_LIMIT = 4;

export function rankNames<T extends Named>(items: T[], needle: string): T[] {
  const typed = needle.trim();
  // A * was the server's to compare: the keys are in the order they were found.
  if (typed.includes('*')) return items;
  return rank(
    items.filter((i) => typed.length >= (i.minChars ?? 0)),
    needle,
    (i) => i.label,
    Infinity,
    (i) => (i.minChars || i.last ? 1 : 0),
  );
}

/**
 * The names that fit, by kind: the kind with the best one first, of equals the one in view (`current`).
 * Actions are last, unless one is named better than everything else.
 */
export function groupNames<T extends Named>(
  byKind: Partial<Record<SearchKind, T[]>>,
  needle: string,
  current: SearchKind,
): SearchGroup<T>[] {
  const groups = (Object.keys(byKind) as SearchKind[])
    .map((kind) => ({ kind, found: rankNames(byKind[kind] ?? [], needle) }))
    .filter((g) => g.found.length > 0)
    .map((g, i) => ({ ...g, i, score: needle.includes('*') ? 0 : matchScore(needle, g.found[0].label) }));
  const place = (kind: SearchKind) => (kind === current ? 0 : kind === 'action' ? 2 : 1);
  groups.sort((a, b) => b.score - a.score || place(a.kind) - place(b.kind) || a.i - b.i);
  const limit = groups.length > 1 ? GROUP_LIMIT : LIST_LIMIT;
  return groups.map((g) => ({ kind: g.kind, total: g.found.length, items: g.found.slice(0, limit) }));
}
