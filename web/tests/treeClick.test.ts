import assert from 'node:assert/strict';
import test from 'node:test';
import { isToggleClick } from '../src/treeClick.ts';

// The number of times a row is toggled by the clicks the browser reports.
const toggles = (details: number[]) => details.filter((detail) => isToggleClick({ detail })).length;

test('one click toggles a row', () => {
  assert.equal(toggles([1]), 1);
});

test('two separate clicks open and close it', () => {
  assert.equal(toggles([1, 1]), 2);
});

test('a double or triple click toggles once', () => {
  assert.equal(toggles([1, 2]), 1);
  assert.equal(toggles([1, 2, 3]), 1);
});

test('a click from the keyboard or a script (detail 0) toggles', () => {
  assert.equal(toggles([0]), 1);
});
