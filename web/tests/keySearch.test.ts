import assert from 'node:assert/strict';
import test from 'node:test';
import { KeySearch, type KeySearchState } from '../src/keySearch.ts';
import type { RedisKeysResponse } from '../src/types.ts';

const settled = () => new Promise((done) => setTimeout(done, 10));

/** A Redis with these keys, of which each request looks at `page`. */
function redis(names: string[], page = names.length) {
  const asked: string[] = [];
  let state = {} as KeySearchState;
  let fail = false;
  const search = new KeySearch(
    async (text, cursor, signal): Promise<RedisKeysResponse> => {
      asked.push(`${text}@${cursor}`);
      await new Promise((done) => setTimeout(done));
      if (signal.aborted) throw new DOMException('gone', 'AbortError');
      if (fail) throw new Error('LOADING');
      const at = Number(cursor);
      const next = at + page;
      const keys = names.slice(at, next).filter((n) => n.toLowerCase().includes(text.toLowerCase())).map((key) => ({ key, type: 'string' as const, ttl: -1 }));
      const hasMore = next < names.length;
      return { cursor: hasMore ? String(next) : '0', hasMore, db: 0, dbSize: names.length, scanned: page, keys };
    },
    (next) => { state = next; },
  );
  return { search, asked, now: () => state, keys: () => state.keys.map((k) => k.key), failing: (on: boolean) => { fail = on; } };
}

test('one letter asks nothing, and typing on filters what is known already', async () => {
  const r = redis(['user:1', 'User:2', 'used', 'cart']);
  r.search.search('u');
  await settled();
  assert.deepEqual(r.asked, []);
  r.search.search('us');
  await settled();
  assert.deepEqual(r.keys(), ['user:1', 'User:2', 'used']);
  r.search.search('user');
  assert.deepEqual(r.keys(), ['user:1', 'User:2']);
  r.search.search('user ');
  assert.deepEqual(r.asked, ['us@0'], 'asked again for a part of what is known');
  r.search.search('us*2');
  await settled();
  r.search.search('car');
  await settled();
  assert.deepEqual(r.asked, ['us@0', 'us*2@0', 'car@0']);
});

test('the search goes on through the keys, stops after a while and goes further when asked', async () => {
  const names = Array.from({ length: 25 }, (_, i) => `k:${i}`);
  names[24] = 'needle';
  const r = redis(names, 1);
  r.search.search('needle');
  await new Promise((done) => setTimeout(done, 60));
  assert.equal(r.asked.length, 10);
  assert.deepEqual([r.now().searching, r.now().more, r.now().scanned, r.keys().length], [false, true, 10, 0]);
  r.search.further();
  await new Promise((done) => setTimeout(done, 60));
  assert.equal(r.asked[10], 'needle@10');
  r.search.further();
  await new Promise((done) => setTimeout(done, 60));
  assert.deepEqual([r.keys(), r.now().more, r.asked.length], [['needle'], false, 25]);
  r.search.further();
  assert.equal(r.asked.length, 25);
});

test('it stops at enough keys', async () => {
  const r = redis(Array.from({ length: 300 }, (_, i) => `k:${i}`), 30);
  r.search.search('k:');
  await new Promise((done) => setTimeout(done, 40));
  assert.deepEqual([r.keys().length, r.now().more, r.asked.length], [60, true, 2]);
});

test('an answer to what was typed before is not shown, and an error can be tried again', async () => {
  const r = redis(['alpha', 'beta']);
  r.search.search('alpha');
  r.search.search('beta');
  await settled();
  assert.deepEqual([r.now().needle, r.keys()], ['beta', ['beta']]);
  r.failing(true);
  r.search.search('gamma');
  await settled();
  assert.deepEqual([r.now().error, r.now().searching], ['LOADING', false]);
  r.failing(false);
  r.search.further();
  await settled();
  assert.deepEqual([r.now().error, r.now().more], [null, false]);
});
