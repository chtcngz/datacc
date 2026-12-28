import assert from 'node:assert/strict';
import test from 'node:test';
import { activityCounts, activityRows, countedText, formatSpan, indexColumns, indexRows, isUnused, stateOf, stopKind, tableRows, timeOf, waitText } from '../src/serverActivity.ts';
import { dropIndexSql } from '../src/tableSql.ts';
import type { PgBackend, PgIndexSize, PgSizes, PgTableSize } from '../src/types.ts';

const backend = (pid: number, more: Partial<PgBackend> = {}): PgBackend => ({
  pid, started: pid, queryStarted: pid, user: 'app', database: 'shop', app: '', client: '', kind: 'client', state: 'active',
  query: `select ${pid}`, queryMs: 1000, txMs: 1000, stateMs: 1000, mayStop: true, ...more,
});
const seen = (list: PgBackend[], all = false, text = '') => activityRows(list, all, text).map((r) => `${'>'.repeat(r.depth)}${r.backend.pid}`);

test('a time is short to read', () => {
  const cases: [number, string][] = [[-5, '0.0 s'], [1400, '1.4 s'], [12_900, '12 s'], [65_000, '1m 05s'], [7_500_000, '2h 05m'], [200_000_000, '2d 7h']];
  for (const [ms, want] of cases) assert.equal(formatSpan(ms), want);
});

test('what holds others up comes first, with those that wait under it', () => {
  const list = [
    backend(1, { queryMs: 90_000 }),
    backend(2, { state: 'idle in transaction', txMs: 5000 }),
    backend(3, { blockedBy: [2], queryMs: 4000 }),
    backend(4, { blockedBy: [3, 2], queryMs: 3000 }),
    backend(5, { blockedBy: [2], queryMs: 6000 }),
    backend(6, { state: 'idle' }),
    backend(7, { state: '', hidden: true, query: '' }),
    backend(8, { state: 'idle in transaction (aborted)', txMs: 1 }),
  ];
  assert.deepEqual(seen(list), ['2', '>5', '>3', '>>4', '1', '8']);
  assert.deepEqual(seen(list, true), ['2', '>5', '>3', '>>4', '1', '8', '7', '6']);
  assert.equal(activityRows(list, false, '')[0].blocks, 3);
  // A chain stays whole when one of it is searched for.
  assert.deepEqual(seen(list, false, 'SELECT 4'), ['2', '>5', '>3', '>>4']);
  const counts = activityCounts({ user: 'u', hidden: 1, connections: 8, maxConnections: 100, prepared: 0, backends: list });
  assert.deepEqual(counts, { waiting: 3, running: 1, open: 2, idle: 1, hidden: 1, longestMs: 90_000 });
});

test('a circle, a blocker that is gone and a prepared transaction lose no row', () => {
  assert.deepEqual(seen([backend(1, { blockedBy: [2] }), backend(2, { blockedBy: [1] })]), ['1', '>2']);
  assert.deepEqual(seen([backend(1, { blockedBy: [99] })]), ['1']);
  const b = backend(3, { blockedBy: [0], lockOn: 'orders', lockRow: true });
  assert.deepEqual(seen([b]), ['3']);
  assert.equal(waitText(b), 'Waits for a row of orders, held by a prepared transaction');
  // An idle or hidden connection that holds others up is shown.
  assert.deepEqual(seen([backend(1, { hidden: true, state: '' }), backend(2, { blockedBy: [1] })]), ['1', '>2']);
});

test('the time and the way to stop fit the state', () => {
  const open = backend(1, { state: 'idle in transaction', txMs: 7, queryMs: 3, stateMs: 2 });
  assert.deepEqual([stateOf(open), timeOf(open), stopKind(open)], ['open', 7, 'terminate']);
  assert.equal(timeOf(backend(1, { state: 'idle', stateMs: 2 })), 2);
  assert.equal(stopKind(backend(1)), 'cancel');
  assert.equal(stopKind(backend(1, { state: 'idle' })), 'terminate');
  assert.equal(waitText(backend(1, { waitType: 'IO', wait: 'DataFileRead' })), 'Reads or writes the disk');
  assert.equal(waitText(open), '');
});

const index = (name: string, more: Partial<PgIndexSize> = {}): PgIndexSize => ({
  schema: 'public', table: 'orders', name, definition: `CREATE INDEX ${name} ON public.orders USING btree (a)`, bytes: 10, scans: 0, ...more,
});
const table = (name: string, more: Partial<PgTableSize> = {}): PgTableSize => ({
  schema: 'public', name, kind: 'table', rows: 1, deadRows: 0, totalBytes: 1, tableBytes: 1, toastBytes: 0, indexBytes: 0, seqScans: 0, indexScans: 0, vacuumed: null, ...more,
});
const sizes = (more: Partial<PgSizes>): PgSizes => ({ database: 'shop', bytes: 1, countedSince: null, replica: false, tables: [], indexes: [], ...more });

test('an index is unused only if nothing needs it', () => {
  assert.ok(isUnused(index('a')));
  assert.ok(!isUnused(index('a', { scans: 1 })));
  for (const needed of ['primary', 'unique', 'constraint', 'replica', 'partition'] as const) assert.ok(!isUnused(index('a', { needed })), needed);
  const s = sizes({ indexes: [index('b', { bytes: 5 }), index('a', { bytes: 9, scans: 3 }), index('c', { bytes: 7 })] });
  assert.deepEqual(indexRows(s, '', true, 'bytes', false).map((i) => i.name), ['c', 'b']);
  assert.deepEqual(indexRows(s, 'orders', false, 'name', true).map((i) => i.name), ['a', 'b', 'c']);
});

test('tables are sorted and found', () => {
  const s = sizes({ tables: [table('big', { totalBytes: 9 }), table('p1', { partitionOf: 'events', totalBytes: 3 }), table('small', { schema: 'x', totalBytes: 2 })] });
  assert.deepEqual(tableRows(s, '', 'totalBytes', false).map((t) => t.name), ['big', 'p1', 'small']);
  assert.deepEqual(tableRows(s, 'EVENTS', 'name', true).map((t) => t.name), ['p1']);
  assert.deepEqual(tableRows(s, 'x.', 'name', true).map((t) => t.name), ['small']);
});

test('a short time of counting is said', () => {
  const now = Date.parse('2026-06-10T12:00:00Z');
  assert.ok(countedText(sizes({ countedSince: '2026-06-09T12:00:00Z' }), now).short);
  assert.ok(!countedText(sizes({ countedSince: '2026-05-01T12:00:00Z' }), now).short);
  assert.ok(!countedText(sizes({}), now).short);
});

test('the script that drops an index says how to have it back', () => {
  assert.equal(indexColumns('CREATE INDEX i ON t USING gin (a, b) WHERE (c > 1)'), 'gin (a, b) WHERE (c > 1)');
  assert.equal(
    dropIndexSql({ schema: 'public', name: 'Odd', definition: 'CREATE INDEX "Odd" ON public.t USING btree (a)' }),
    '-- To have it back: CREATE INDEX "Odd" ON public.t USING btree (a);\ndrop index concurrently public."Odd";',
  );
  assert.equal(dropIndexSql({ schema: 'public', name: 'i', definition: '' }), 'drop index concurrently public.i;');
});
