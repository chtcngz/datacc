import assert from 'node:assert/strict';
import test from 'node:test';
import { describeLoss, lossOf } from '../src/tabLoss.ts';

const clean = { inserts: [], updates: {}, deletes: {} };
const edited = { inserts: [], updates: { 3: { name: 'x' } }, deletes: { 5: true as const } };

test('a tab with nothing staged loses nothing', () => {
  const tab = { pendingChanges: clean, txStatus: 'idle' as const };
  for (const action of ['reload', 'close', 'disconnect'] as const) assert.equal(lossOf(tab, action), null);
  assert.equal(lossOf(undefined, 'close'), null);
});

test('sorting, filtering and closing lose the staged edits', () => {
  const tab = { pendingChanges: edited, txStatus: 'idle' as const };
  assert.deepEqual(lossOf(tab, 'reload'), { pending: 2, tx: null });
  assert.deepEqual(lossOf(tab, 'close'), { pending: 2, tx: null });
  assert.equal(lossOf(tab, 'disconnect'), null);
});

test('an open transaction survives another run, not the end of its connection', () => {
  const tab = { pendingChanges: clean, txStatus: 'active' as const };
  assert.equal(lossOf(tab, 'reload'), null);
  assert.deepEqual(lossOf(tab, 'close'), { pending: 0, tx: 'active' });
  assert.deepEqual(lossOf(tab, 'disconnect'), { pending: 0, tx: 'active' });
});

test('the question names what is lost', () => {
  assert.deepEqual(describeLoss({ pending: 1, tx: null }, 'orders'), ['1 change in orders is not submitted.']);
  assert.deepEqual(describeLoss({ pending: 2, tx: 'active' }, 'console_1'), [
    '2 changes in console_1 are not submitted.',
    'The open transaction of console_1 will be rolled back.',
  ]);
});
