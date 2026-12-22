import assert from 'node:assert/strict';
import test from 'node:test';
import { DoubleShift, rank } from '../src/searchRank.ts';

test('exact, prefix and word matches come before scattered letters', () => {
  const names = ['reorders', 'order_items', 'work_orders', 'orders', 'old_reader'];
  assert.deepEqual(rank(names, 'orders', (n) => n, 10), ['orders', 'work_orders', 'reorders', 'order_items']);
  assert.deepEqual(rank(names, 'ordit', (n) => n, 10), ['order_items']);
  assert.deepEqual(rank(names, '', (n) => n, 2), ['reorders', 'order_items']);
});

test('only two quick taps of Shift alone count', () => {
  const s = new DoubleShift();
  const tap = (at: number) => {
    s.down('Shift', false);
    return s.up('Shift', at);
  };
  assert.equal(tap(1000), false);
  assert.equal(tap(1200), true);
  assert.equal(tap(1300), false);
  assert.equal(tap(2000), false);
  // Shift+A, then Shift.
  s.down('Shift', false);
  s.down('A', false);
  assert.equal(s.up('Shift', 2100), false);
  assert.equal(tap(2200), false);
  s.interrupt();
  assert.equal(tap(2300), false);
});
