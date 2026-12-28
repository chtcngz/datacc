import type { RedisKeySummary } from './types';

const natural = new Intl.Collator('en', { numeric: true });

/** Orders names the way people count: user:2 comes before user:10. */
export function compareNames(a: string, b: string): number {
  return natural.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
}

export function sortKeys(keys: RedisKeySummary[]): RedisKeySummary[] {
  return [...keys].sort((a, b) => compareNames(a.key, b.key));
}

/** Adds keys to a list; one that is in it already is replaced. */
export function withKeys(list: RedisKeySummary[], more: RedisKeySummary[]): RedisKeySummary[] {
  if (more.length === 0) return list;
  const all = new Map(list.map((k) => [k.key, k]));
  for (const k of more) all.set(k.key, k);
  return sortKeys([...all.values()]);
}

/** Whether a name fits a pattern, by the rules of Redis' own MATCH: * ? [abc] [^a] [a-z] and \ before a sign. */
export function matchesGlob(pattern: string, name: string): boolean {
  let source = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '*') {
      if (pattern[i - 1] !== '*' || pattern[i - 2] === '\\') source += '.*';
    } else if (c === '?') source += '.';
    else if (c === '[') {
      const not = pattern[i + 1] === '^';
      let set = '';
      for (i += not ? 2 : 1; i < pattern.length && pattern[i] !== ']'; i++) {
        if (pattern[i] === '\\' && i + 1 < pattern.length) set += literal(pattern[++i]);
        else if (pattern[i + 1] === '-' && i + 2 < pattern.length) {
          const [from, to] = [pattern[i], pattern[i + 2]].sort();
          set += `${literal(from)}-${literal(to)}`;
          i += 2;
        } else set += literal(pattern[i]);
      }
      source += set ? `[${not ? '^' : ''}${set}]` : not ? '.' : '(?!)';
    } else source += literal(c === '\\' && i + 1 < pattern.length ? pattern[++i] : c);
  }
  return new RegExp(`^${source}$`, 's').test(name);
}

const literal = (c: string) => c.replace(/[\\^$.*+?()[\]{}|/-]/, '\\$&');

/** The list after a change of one key: `was` is the name it had, `now` what it is, null when it is gone. */
export function afterKeyChange(
  list: RedisKeySummary[],
  was: string,
  now: RedisKeySummary | null,
  pattern: string,
): RedisKeySummary[] {
  const rest = list.filter((k) => k.key !== was);
  return now && matchesGlob(pattern.trim() || '*', now.key) ? withKeys(rest, [now]) : rest;
}

/** The time a key has left, in its two largest units: "3h 21m". Empty for one that stays. */
export function formatTTL(seconds: number): string {
  if (seconds < 0) return '';
  const units: [string, number][] = [
    ['d', 86400],
    ['h', 3600],
    ['m', 60],
    ['s', 1],
  ];
  const first = units.findIndex(([, size]) => seconds >= size);
  if (first < 0) return '0s';
  return units
    .slice(first, first + 2)
    .map(([unit, size], i) => [unit, Math.floor((i === 0 ? seconds : seconds % units[first][1]) / size)] as const)
    .filter(([, n]) => n > 0)
    .map(([unit, n]) => `${n}${unit}`)
    .join(' ');
}

export interface KeyTreeNode {
  path: string;
  label: string;
  children: Map<string, KeyTreeNode>;
  leaf?: RedisKeySummary;
  count: number;
}

/** The keys as folders, by the colons in their names. A folder with a single thing in it is written together with it. */
export function buildKeyTree(keys: RedisKeySummary[]): KeyTreeNode {
  const root: KeyTreeNode = { path: '', label: '', children: new Map(), count: keys.length };
  for (const item of keys) {
    const parts = item.key.split(':');
    let cur = root;
    for (let i = 0; i < parts.length; i++) {
      const seg = parts[i] || '(empty)';
      const isLast = i === parts.length - 1;
      const nodeKey = isLast ? `leaf:${item.key}` : `dir:${seg}`;
      let next = cur.children.get(nodeKey);
      if (!next) {
        next = {
          path: isLast ? item.key : parts.slice(0, i + 1).join(':'),
          label: seg,
          children: new Map(),
          count: 0,
        };
        cur.children.set(nodeKey, next);
      }
      next.count += 1;
      if (isLast) next.leaf = item;
      cur = next;
    }
  }
  joinSingle(root);
  return root;
}

function joinSingle(node: KeyTreeNode): void {
  for (const [key, first] of [...node.children]) {
    let child = first;
    while (child.children.size === 1) {
      const [only] = child.children.values();
      child = { ...only, label: `${child.label}:${only.label}` };
    }
    joinSingle(child);
    if (child === first) continue;
    node.children.delete(key);
    node.children.set(child.leaf ? `leaf:${child.leaf.key}` : `dir:${child.label}`, child);
  }
}
