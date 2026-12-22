import assert from 'node:assert/strict';
import test from 'node:test';
import { arrangeColumns, columnParts, moveColumn } from '../src/gridColumns.ts';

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

test('columns out of sight are drawn as one gap of their width', () => {
  assert.deepEqual(columnParts([10, 20, 30, 40, 50], [0, 3]), [
    { kind: 'column', at: 0 },
    { kind: 'gap', before: 3, width: 50 },
    { kind: 'column', at: 3 },
    { kind: 'gap', before: 5, width: 50 },
  ]);
  assert.deepEqual(columnParts([10, 20], [1, 0, 1, 7, -1]), [
    { kind: 'column', at: 0 },
    { kind: 'column', at: 1 },
  ]);
});

test('the parts are always as wide as all the columns', () => {
  const widths = Array.from({ length: 200 }, (_, i) => 60 + (i % 7) * 10);
  const total = widths.reduce((a, b) => a + b);
  for (const shown of [[], [0], [199], [0, 1, 50, 51, 52, 120], widths.map((_, i) => i)]) {
    const sum = columnParts(widths, shown).reduce((w, p) => w + (p.kind === 'gap' ? p.width : widths[p.at]), 0);
    assert.equal(sum, total);
  }
});
