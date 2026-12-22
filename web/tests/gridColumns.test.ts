import assert from 'node:assert/strict';
import test from 'node:test';
import { arrangeColumns, moveColumn } from '../src/gridColumns.ts';

test('pinned columns come first and both groups keep their order', () => {
  assert.deepEqual(arrangeColumns(4, null, new Set()), [0, 1, 2, 3]);
  assert.deepEqual(arrangeColumns(4, [3, 2, 1, 0], new Set([0, 2])), [2, 0, 3, 1]);
});

test('an order of other columns is ignored', () => {
  assert.deepEqual(arrangeColumns(3, [1, 0], new Set()), [0, 1, 2]);
  assert.deepEqual(arrangeColumns(2, [1, 1], new Set()), [0, 1]);
});

test('a column is dropped before or after another', () => {
  assert.deepEqual(moveColumn([0, 1, 2, 3], 0, 2, true), [1, 2, 0, 3]);
  assert.deepEqual(moveColumn([0, 1, 2, 3], 3, 0, false), [3, 0, 1, 2]);
  assert.deepEqual(moveColumn([0, 1], 1, 1, true), [0, 1]);
});
