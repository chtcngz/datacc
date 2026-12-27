import assert from 'node:assert/strict';
import test from 'node:test';
import { explorerSize } from '../src/explorerSize.ts';

test('the tree keeps a readable width in a narrow window and its share in a wide one', () => {
  assert.deepEqual(explorerSize(1920, 21, 14), { defaultSize: 21, minSize: 14, maxSize: 45 });
  const narrow = explorerSize(700, 21, 14);
  assert.ok((narrow.defaultSize / 100) * 700 >= 230 && narrow.minSize === narrow.defaultSize);
  // The rows need room as well.
  assert.equal(explorerSize(300, 21, 14).defaultSize, 40);
});
