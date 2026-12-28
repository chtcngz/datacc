import assert from 'node:assert/strict';
import test from 'node:test';
import { afterKeyChange, buildKeyTree, compareNames, formatTTL, matchesGlob, withKeys, type KeyTreeNode } from '../src/redisKeys.ts';
import type { RedisKeySummary } from '../src/types.ts';

const key = (name: string, ttl = -1): RedisKeySummary => ({ key: name, type: 'string', ttl });
const names = (list: RedisKeySummary[]) => list.map((k) => k.key);

test('names are in natural order, and never equal when they differ', () => {
  assert.deepEqual(['u:10', 'u:2', 'u:1', 'a'].sort(compareNames), ['a', 'u:1', 'u:2', 'u:10']);
  assert.notEqual(compareNames('u:01', 'u:1'), 0);
  assert.notEqual(compareNames('e\u0301', '\u00e9'), 0);
});

test('keys found later join the list once, with what is known last', () => {
  const list = withKeys([key('k:2'), key('k:10')], [key('k:3'), key('k:2', 60)]);
  assert.deepEqual(names(list), ['k:2', 'k:3', 'k:10']);
  assert.equal(list[0].ttl, 60);
});

test('patterns fit names as in Redis', () => {
  const cases: [string, string, boolean][] = [
    ['*', '', true], ['user:*', 'user:1', true], ['user:*', 'users', false], ['*:1', 'a:b:1', true], ['a**b', 'axxb', true],
    ['h?llo', 'hello', true], ['h?llo', 'hllo', false], ['h[ae]llo', 'hallo', true], ['h[ae]llo', 'hillo', false],
    ['h[^e]llo', 'hello', false], ['h[^e]llo', 'hallo', true], ['h[a-c]llo', 'hbllo', true], ['h[c-a]llo', 'hbllo', true],
    ['a\\*b', 'a*b', true], ['a\\*b', 'axb', false], ['a.b', 'axb', false], ['(x|y)', 'x', false], ['a*', 'a\nb', true],
    ['[a\\]]', ']', true], ['x[', 'x', false],
  ];
  for (const [pattern, name, want] of cases) assert.equal(matchesGlob(pattern, name), want, `${pattern} and ${name}`);
});

test('a change of one key leaves the others listed', () => {
  const list = [key('t:1'), key('t:2'), key('t:3')];
  assert.deepEqual(names(afterKeyChange(list, 't:2', key('t:2', 9), '*')), ['t:1', 't:2', 't:3']);
  assert.deepEqual(names(afterKeyChange(list, 't:2', null, '*')), ['t:1', 't:3']);
  assert.deepEqual(names(afterKeyChange(list, 't:2', key('t:20'), 't:*')), ['t:1', 't:3', 't:20']);
  assert.deepEqual(names(afterKeyChange(list, 't:2', key('other'), 't:*')), ['t:1', 't:3']);
  assert.deepEqual(names(afterKeyChange(list, 't:4', key('t:4'), '')), ['t:1', 't:2', 't:3', 't:4']);
});

test('the time left is told in its two largest units', () => {
  const said = { '-1': '', 0: '0s', 45: '45s', 60: '1m', 90: '1m 30s', 3600: '1h', 12069: '3h 21m', 86400: '1d', 90061: '1d 1h', 86460: '1d' };
  for (const [seconds, text] of Object.entries(said)) assert.equal(formatTTL(Number(seconds)), text, seconds);
});

test('a folder with a single thing in it is written together with it', () => {
  const show = (node: KeyTreeNode): unknown[] =>
    [...node.children.values()].map((n) => (n.leaf ? n.label : { [n.label]: show(n), path: n.path, count: n.count }));
  const tree = buildKeyTree(['customer:1:profile', 'customer:2:profile', 'app:eu:s:1', 'app:eu:s:2', 'queue:mail', 'x', 'x:y:1', 'x:y:2'].map((k) => key(k)));
  assert.deepEqual(show(tree), [
    'x',
    { customer: ['1:profile', '2:profile'], path: 'customer', count: 2 },
    { 'app:eu:s': ['1', '2'], path: 'app:eu:s', count: 2 },
    'queue:mail',
    { 'x:y': ['1', '2'], path: 'x:y', count: 2 },
  ].sort((a, b) => order(a) - order(b)));
  function order(entry: unknown): number {
    const label = typeof entry === 'string' ? entry : Object.keys(entry as object)[0];
    return [...tree.children.values()].findIndex((n) => n.label === label);
  }
  // Every key is still there, once, under its own name.
  const leaves = (node: KeyTreeNode): string[] => (node.leaf ? [node.leaf.key] : [...node.children.values()].flatMap(leaves));
  assert.equal(new Set(leaves(tree)).size, 8);
});
