import assert from 'node:assert/strict';
import test from 'node:test';
import { DoubleShift, rank } from '../src/searchRank.ts';

test('exact, prefix and word matches come before scattered letters', () => {
  const names = ['reorders', 'order_items', 'work_orders', 'orders', 'old_reader'];
  assert.deepEqual(rank(names, 'orders', (n) => n, 10), ['orders', 'work_orders', 'reorders', 'order_items']);
  assert.deepEqual(rank(names, 'ordit', (n) => n, 10), ['order_items']);
  assert.deepEqual(rank(names, '', (n) => n, 2), ['reorders', 'order_items']);
});

test('of names that fit alike, tables come before columns', () => {
  const items = [
    { name: 'payload', column: 1 },
    { name: 'payments', column: 0 },
    { name: 'pay', column: 1 },
  ];
  const found = rank(items, 'pay', (i) => i.name, 10, (i) => i.column);
  assert.deepEqual(found.map((i) => i.name), ['pay', 'payments', 'payload']);
});

test('only two quick taps of Shift alone count', () => {
  const s = new DoubleShift();
  const tap = (at: number) => {
    s.down('Shift', false, at - 50);
    return s.up('Shift', at);
  };
  assert.equal(tap(1000), false);
  assert.equal(tap(1200), true);
  assert.equal(tap(1300), false);
  assert.equal(tap(2000), false);
  // Shift+A, then Shift.
  s.down('Shift', false, 2050);
  s.down('A', false, 2060);
  assert.equal(s.up('Shift', 2100), false);
  assert.equal(tap(2200), false);
  s.interrupt();
  assert.equal(tap(2300), false);
});

test('the press of the second tap is known before it ends, for the page around to leave it alone', () => {
  const s = new DoubleShift();
  assert.equal(s.down('Shift', false, 5100), false); // the page just opened: no tap before it
  s.up('Shift', 5150);
  assert.equal(s.down('Shift', false, 5300), true);
  assert.equal(s.down('Shift', true, 5330), false); // held
  s.up('Shift', 5350);
  assert.equal(s.down('Shift', false, 6000), false);
  s.up('Shift', 6050);
  assert.equal(s.down('Shift', false, 6500), false); // too late
  s.up('Shift', 6550);
  s.down('A', false, 6600);
  assert.equal(s.down('Shift', false, 6700), false);
});
