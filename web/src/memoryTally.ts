import type { RedisKeyMemory } from './types';

export interface MemoryGroup {
  name: string;
  keys: number;
  bytes: number;
  /** Keys that never expire. */
  persistent: number;
  /** The largest key. */
  largest: number;
}

const MAX_GROUPS = 2000;
const TOP_KEYS = 100;

/** The kind of a key: the parts of its name that look like an ID become *. */
export function keyPattern(key: string): string {
  return key
    .split(':')
    .map((part) => (/^[0-9a-f]{8,}(-[0-9a-f]+)*$/i.test(part) && /\d/.test(part) ? '*' : part.replace(/\d+([._-]\d+)*/g, '*')))
    .join(':');
}

/** Adds up what keys take. It keeps sums and the largest keys, not all of them. */
export class MemoryTally {
  keys = 0;
  bytes = 0;
  scanned = 0;
  readonly patterns = new Map<string, MemoryGroup>();
  readonly types = new Map<string, MemoryGroup>();
  largest: RedisKeyMemory[] = [];

  add(page: RedisKeyMemory[], scanned: number): void {
    this.scanned += scanned;
    for (const k of page) {
      this.keys += 1;
      this.bytes += k.bytes;
      count(this.types, k.type, k);
      count(this.patterns, this.groupOf(k.key), k);
    }
    this.largest = [...this.largest, ...page].sort((a, b) => b.bytes - a.bytes).slice(0, TOP_KEYS);
  }

  private groupOf(key: string): string {
    const pattern = keyPattern(key);
    if (this.patterns.has(pattern) || this.patterns.size < MAX_GROUPS) return pattern;
    const first = `${key.split(':', 1)[0]}:…`; // names with too many kinds
    return key.includes(':') && (this.patterns.has(first) || this.patterns.size < 2 * MAX_GROUPS) ? first : '(others)';
  }
}

function count(groups: Map<string, MemoryGroup>, name: string, k: RedisKeyMemory): void {
  let g = groups.get(name);
  if (!g) groups.set(name, (g = { name, keys: 0, bytes: 0, persistent: 0, largest: 0 }));
  g.keys += 1;
  g.bytes += k.bytes;
  g.largest = Math.max(g.largest, k.bytes);
  if (k.ttl < 0) g.persistent += 1;
}

export function byBytes(groups: Map<string, MemoryGroup>): MemoryGroup[] {
  return [...groups.values()].sort((a, b) => b.bytes - a.bytes);
}

/** By what to multiply the sums to get those of the whole database. SCAN returns keys in no order, so
 * the ones that were seen stand for the rest. */
export function estimateFactor(tally: { keys: number }, dbSize: number, done: boolean): number {
  return done || tally.keys === 0 || dbSize <= tally.keys ? 1 : dbSize / tally.keys;
}

export function formatBytes(n: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i += 1;
  }
  return `${i === 0 ? Math.round(n) : n < 10 ? n.toFixed(2) : n < 100 ? n.toFixed(1) : n.toFixed(0)} ${units[i]}`;
}
