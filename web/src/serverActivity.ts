import type { PgActivity, PgBackend, PgIndexSize, PgSizes, PgTableSize } from './types';

/** How long something takes, as short as it can be read. */
export function formatSpan(ms: number): string {
  const s = Math.max(0, ms) / 1000;
  if (s < 10) return `${s.toFixed(1)} s`;
  if (s < 60) return `${Math.floor(s)} s`;
  const two = (n: number) => String(Math.floor(n)).padStart(2, '0');
  if (s < 3600) return `${Math.floor(s / 60)}m ${two(s % 60)}s`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ${two((s % 3600) / 60)}m`;
  return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`;
}

export type BackendState = 'waiting' | 'running' | 'open' | 'idle' | 'hidden';

export function stateOf(b: PgBackend): BackendState {
  if (b.blockedBy?.length) return 'waiting';
  if (b.hidden) return 'hidden';
  if (b.state.startsWith('idle in transaction')) return 'open';
  return b.state === 'active' || b.state === 'fastpath function call' ? 'running' : 'idle';
}

/** For how long it has been doing what it does; an open transaction counts from its beginning. */
export function timeOf(b: PgBackend): number | null {
  const state = stateOf(b);
  return state === 'open' ? b.txMs : state === 'idle' ? b.stateMs : b.queryMs;
}

export interface ActivityRow {
  backend: PgBackend;
  /** How deep it stands under what it waits for. */
  depth: number;
  /** How many wait for it, also through others. */
  blocks: number;
}

const ORDER: BackendState[] = ['waiting', 'running', 'open', 'hidden', 'idle'];

/**
 * The connections in the order to look at them: what holds others up with those under it, what runs, what
 * was left open. Within each the longest first, so that rows keep their places while time goes on.
 */
export function activityRows(backends: PgBackend[], all: boolean, text: string): ActivityRow[] {
  const byPid = new Map(backends.map((b) => [b.pid, b]));
  const under = new Map<number, PgBackend[]>();
  const longest = (a: PgBackend, b: PgBackend) => (timeOf(b) ?? 0) - (timeOf(a) ?? 0) || a.pid - b.pid;
  const parentOf = (b: PgBackend) => b.blockedBy?.find((pid) => pid !== b.pid && byPid.has(pid));
  for (const b of backends) {
    const parent = parentOf(b);
    if (parent !== undefined) under.set(parent, [...(under.get(parent) ?? []), b]);
  }

  const placed = new Set<number>();
  const chain = (b: PgBackend, depth: number): ActivityRow[] => {
    placed.add(b.pid);
    const below = (under.get(b.pid) ?? [])
      .sort(longest)
      .flatMap((w) => (placed.has(w.pid) ? [] : chain(w, depth + 1)));
    return [{ backend: b, depth, blocks: below.length }, ...below];
  };
  const waitOf = (rows: ActivityRow[]) => Math.max(...rows.map((r) => (r.backend.blockedBy?.length ? (r.backend.queryMs ?? 0) : 0)));
  const roots = backends.filter((b) => (under.has(b.pid) || b.blockedBy?.length) && parentOf(b) === undefined);
  const chains = roots.map((b) => chain(b, 0));
  // Those that wait for each other in a circle have no first one.
  for (const b of backends) if (b.blockedBy?.length && !placed.has(b.pid)) chains.push(chain(b, 0));
  chains.sort((a, b) => waitOf(b) - waitOf(a) || a[0].backend.pid - b[0].backend.pid);

  const rest = backends
    .filter((b) => !placed.has(b.pid) && (all || !['idle', 'hidden'].includes(stateOf(b))))
    .sort((a, b) => ORDER.indexOf(stateOf(a)) - ORDER.indexOf(stateOf(b)) || longest(a, b))
    .map((backend) => ({ backend, depth: 0, blocks: 0 }));

  const needle = text.trim().toLowerCase();
  const matches = ({ backend: b }: ActivityRow) =>
    `${b.pid} ${b.user} ${b.database} ${b.app} ${b.client} ${b.query}`.toLowerCase().includes(needle);
  // A chain is shown whole: a part of it does not tell who holds up whom.
  return [...chains.filter((c) => c.some(matches)).flat(), ...rest.filter(matches)];
}

export function activityCounts(a: PgActivity): Record<BackendState, number> & { longestMs: number | null } {
  const counts = { waiting: 0, running: 0, open: 0, idle: 0, hidden: 0, longestMs: null as number | null };
  for (const b of a.backends) {
    const state = stateOf(b);
    counts[state]++;
    if ((state === 'running' || state === 'waiting') && b.kind === 'client' && b.queryMs !== null) {
      counts.longestMs = Math.max(counts.longestMs ?? 0, b.queryMs);
    }
  }
  return counts;
}

/** What it waits to lock. */
export function lockText(b: PgBackend): string {
  return b.lockOn ? `${b.lockRow ? 'a row of ' : ''}${b.lockOn}` : b.lockRow ? 'a row' : 'a lock';
}

/** What a running or waiting connection is held up by, in words. */
export function waitText(b: PgBackend): string {
  if (b.blockedBy?.length) {
    const what = lockText(b);
    const who = b.blockedBy.map((pid) => (pid === 0 ? 'a prepared transaction' : String(pid))).join(', ');
    return `Waits for ${what}, held by ${who}`;
  }
  if (stateOf(b) !== 'running' || !b.waitType) return '';
  if (b.waitType === 'Client') return b.wait === 'ClientWrite' ? 'Waits for its program to take the rows' : 'Waits for its program';
  if (b.waitType === 'IO') return 'Reads or writes the disk';
  return `Waits: ${b.waitType} ${b.wait}`;
}

/** What there is to stop: a query that runs, else the connection. */
export function stopKind(b: PgBackend): 'cancel' | 'terminate' {
  return b.state === 'active' || b.kind === 'autovacuum' ? 'cancel' : 'terminate';
}

export type TableSort = 'name' | 'totalBytes' | 'rows' | 'tableBytes' | 'toastBytes' | 'indexBytes' | 'deadRows' | 'seqScans' | 'indexScans';
export type IndexSort = 'name' | 'table' | 'bytes' | 'scans';

const named = (o: { schema: string; name: string }) => `${o.schema}.${o.name}`.toLowerCase();

function sorted<T extends { schema: string; name: string }>(list: T[], key: keyof T, up: boolean): T[] {
  const by = (a: T, b: T) =>
    key === 'name' ? named(a).localeCompare(named(b)) : typeof a[key] === 'string' ? String(a[key]).localeCompare(String(b[key])) : Number(a[key]) - Number(b[key]);
  return [...list].sort((a, b) => (up ? by(a, b) : by(b, a)) || named(a).localeCompare(named(b)));
}

export function tableRows(sizes: PgSizes, text: string, sort: TableSort, up: boolean): PgTableSize[] {
  const needle = text.trim().toLowerCase();
  return sorted(sizes.tables.filter((t) => `${named(t)} ${t.partitionOf ?? ''}`.toLowerCase().includes(needle)), sort, up);
}

/** An index that no query read, and that nothing else needs either. */
export function isUnused(i: PgIndexSize): boolean {
  return i.scans === 0 && !i.needed;
}

export function indexRows(sizes: PgSizes, text: string, unusedOnly: boolean, sort: IndexSort, up: boolean): PgIndexSize[] {
  const needle = text.trim().toLowerCase();
  return sorted(
    sizes.indexes.filter((i) => (!unusedOnly || isUnused(i)) && `${named(i)} ${i.table} ${i.definition}`.toLowerCase().includes(needle)),
    sort,
    up,
  );
}

/** The part of CREATE INDEX that says what is indexed: "btree (customer_id)". */
export function indexColumns(definition: string): string {
  return /\sUSING\s+(.*)$/is.exec(definition)?.[1] ?? definition;
}

/** Counting for less than this says little: some queries run once a week. */
const ENOUGH_DAYS = 7;

export function countedText(sizes: PgSizes, now: number): { text: string; short: boolean } {
  if (!sizes.countedSince) return { text: 'Scans are counted since the database was created or last upgraded', short: false };
  const since = Date.parse(sizes.countedSince);
  return {
    text: `Scans are counted since ${new Date(since).toLocaleString()}`,
    short: now - since < ENOUGH_DAYS * 86_400_000,
  };
}
