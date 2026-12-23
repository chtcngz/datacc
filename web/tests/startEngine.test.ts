import assert from 'node:assert/strict';
import test from 'node:test';
import { startEngine } from '../src/startEngine.ts';

test('with both connected, the preferred engine opens', () => {
  assert.equal(startEngine(true, true, 'redis'), 'redis');
  assert.equal(startEngine(true, true, 'postgres'), 'postgres');
});

test('with no preference, PostgreSQL opens before Redis', () => {
  assert.equal(startEngine(true, true), 'postgres');
  assert.equal(startEngine(false, true), 'redis');
});

test('a preferred engine that is not connected gives way to the other', () => {
  assert.equal(startEngine(true, false, 'redis'), 'postgres');
  assert.equal(startEngine(false, true, 'postgres'), 'redis');
});

test('with neither connected, there is none to open', () => {
  assert.equal(startEngine(false, false, 'redis'), null);
});
