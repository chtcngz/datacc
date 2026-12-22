import assert from 'node:assert/strict';
import test from 'node:test';
import { pinTab, tabAfterClosing, tabsToClose } from '../src/tabList.ts';

const tabs = [{ id: 'a', pinned: true }, { id: 'b' }, { id: 'c' }, { id: 'd' }];

test('pinned tabs survive closing many', () => {
  assert.deepEqual(tabsToClose(tabs, 'c', 'others'), ['b', 'd']);
  assert.deepEqual(tabsToClose(tabs, 'b', 'right'), ['c', 'd']);
  assert.deepEqual(tabsToClose(tabs, 'b', 'all'), ['b', 'c', 'd']);
});

test('pinning moves a tab behind the pinned ones, unpinning before the rest', () => {
  const pinned = pinTab(tabs, 'd', true);
  assert.deepEqual(pinned.map((t) => t.id), ['a', 'd', 'b', 'c']);
  assert.deepEqual(pinTab(pinned, 'a', false).map((t) => t.id), ['d', 'a', 'b', 'c']);
});

test('the nearest open tab is shown after closing', () => {
  assert.equal(tabAfterClosing(tabs, 'c', new Set(['b', 'c'])), 'a');
  assert.equal(tabAfterClosing(tabs, 'a', new Set(['a'])), 'b');
  assert.equal(tabAfterClosing(tabs, 'b', new Set(['c'])), 'b');
  assert.equal(tabAfterClosing(tabs, 'b', new Set(['a', 'b', 'c', 'd'])), null);
});
