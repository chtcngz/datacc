import assert from 'node:assert/strict';
import test from 'node:test';
import { groupNames, searchable, GROUP_LIMIT, type Named, type SearchKind } from '../src/searchGroups.ts';

const named = (...labels: string[]): Named[] => labels.map((label) => ({ id: label, label }));
const show = (groups: { kind: SearchKind; items: Named[] }[]) => groups.map((g) => `${g.kind}: ${g.items.map((i) => i.label).join(' ')}`);

test('the kind with the best name comes first, of equals the one in view, actions last', () => {
  const all = { postgres: named('orders', 'old_reader_s'), kafka: named('orders', 'payments'), nats: named('work_orders'), action: named('orders') };
  assert.deepEqual(show(groupNames(all, 'orders', 'postgres')), ['postgres: orders old_reader_s', 'kafka: orders', 'action: orders', 'nats: work_orders']);
  assert.equal(groupNames(all, 'orders', 'kafka')[0].kind, 'kafka');
  assert.equal(groupNames(all, 'work', 'kafka')[0].kind, 'nats');
  assert.deepEqual(groupNames(all, 'zzz', 'kafka'), []);
});

test('several kinds show their first names and how many there are, one kind shows more', () => {
  const many = named(...Array.from({ length: 100 }, (_, i) => `topic-${i}`));
  const both = groupNames({ kafka: many, nats: named('topic') }, 'topic', 'kafka');
  assert.deepEqual(both.map((g) => [g.kind, g.items.length, g.total]), [['nats', 1, 1], ['kafka', GROUP_LIMIT, 100]]);
  assert.deepEqual(groupNames({ kafka: many }, 'topic', 'kafka').map((g) => [g.items.length, g.total]), [[80, 100]]);
});

test("columns wait for a second letter, and Kafka's own topics stand behind the others", () => {
  const columns: Named[] = [{ id: 'c', label: 'offer', minChars: 2 }];
  assert.deepEqual(groupNames({ postgres: columns }, 'o', 'postgres'), []);
  assert.equal(groupNames({ postgres: columns }, 'of', 'postgres').length, 1);
  const topics: Named[] = [{ id: 'a', label: '__offsets', last: true }, { id: 'b', label: 'my-offsets-of-old' }];
  assert.deepEqual(show(groupNames({ kafka: topics }, 'offsets', 'kafka')), ['kafka: my-offsets-of-old __offsets']);
});

test('keys found with a * are taken as Redis found them', () => {
  assert.deepEqual(show(groupNames({ redis: named('user:9:cart', 'user:1:cart') }, 'user:*:cart', 'redis')), ['redis: user:9:cart user:1:cart']);
});

test('the search box names what can be found', () => {
  const none = { postgres: true, redis: false, kafka: false, nats: false };
  assert.equal(searchable(none), 'tables, tabs and actions');
  assert.equal(searchable({ ...none, redis: true, kafka: true, nats: true }), 'tables, keys, topics and streams');
  assert.equal(searchable({ ...none, postgres: false, nats: true }), 'streams and actions');
  assert.equal(searchable({ ...none, redis: true }, true), 'tables, keys and actions');
});
