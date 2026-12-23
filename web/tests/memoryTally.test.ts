import assert from 'node:assert/strict';
import test from 'node:test';
import { byBytes, estimateFactor, formatBytes, keyPattern, MemoryTally } from '../src/memoryTally.ts';

const key = (name: string, bytes: number, ttl = -1, type = 'string') => ({ key: name, bytes, ttl, type }) as never;

test('IDs in a key become *', () => {
  const cases = {
    'user:42:profile': 'user:*:profile',
    'session:9f1c2b3a4d5e6f70': 'session:*',
    'job:123e4567-e89b-12d3-a456-426614174000:log': 'job:*:log',
    'stats:2026-12-23': 'stats:*',
    'shard7:feedback': 'shard*:feedback',
    'config:deadbeef': 'config:deadbeef',
    plain: 'plain',
  };
  for (const [name, want] of Object.entries(cases)) assert.equal(keyPattern(name), want, name);
});

test('keys are added up by pattern and type', () => {
  const t = new MemoryTally();
  t.add([key('user:1', 10, 5), key('user:2', 30), key('cart:1', 100, -1, 'hash')], 200);
  t.add([key('user:3', 20)], 200);
  assert.deepEqual([t.keys, t.bytes, t.scanned], [4, 160, 400]);
  assert.deepEqual(byBytes(t.patterns), [
    { name: 'cart:*', keys: 1, bytes: 100, persistent: 1, largest: 100 },
    { name: 'user:*', keys: 3, bytes: 60, persistent: 2, largest: 30 },
  ]);
  assert.deepEqual(byBytes(t.types).map((g) => [g.name, g.keys]), [['hash', 1], ['string', 3]]);
  assert.deepEqual(t.largest.map((k) => k.key), ['cart:1', 'user:2', 'user:3', 'user:1']);
});

test('names of too many kinds do not fill the memory, and none is lost', () => {
  const t = new MemoryTally();
  const word = (i: number) => [...String(i)].map((d) => 'abcdefghij'[Number(d)]).join('');
  for (let p = 0; p < 50; p++) t.add(Array.from({ length: 200 }, (_, i) => key(i % 2 ? `mail:${word(p * 200 + i)}` : word(p * 200 + i), 1)), 200);
  assert.ok(t.patterns.size <= 2002, String(t.patterns.size));
  assert.equal(t.largest.length, 100);
  assert.equal(byBytes(t.patterns).reduce((n, g) => n + g.bytes, 0), 10000);
});

test('a part stands for the whole', () => {
  assert.equal(estimateFactor({ keys: 100 }, 1000, false), 10);
  assert.equal(estimateFactor({ keys: 100 }, 1000, true), 1);
  assert.equal(estimateFactor({ keys: 0 }, 1000, false), 1);
});

test('sizes are short', () => {
  assert.deepEqual([0, 1023, 1536, 12.3 * 1024 ** 2, 200 * 1024 ** 3].map(formatBytes), ['0 B', '1023 B', '1.50 KB', '12.3 MB', '200 GB']);
});
