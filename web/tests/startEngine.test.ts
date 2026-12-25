import assert from 'node:assert/strict';
import test from 'node:test';
import { startEngine } from '../src/startEngine.ts';

test('with several connected, the preferred engine opens', () => {
  assert.equal(startEngine(['postgres', 'redis'], 'redis'), 'redis');
  assert.equal(startEngine(['postgres', 'redis'], 'postgres'), 'postgres');
  assert.equal(startEngine(['postgres', 'redis', 'kafka'], 'kafka'), 'kafka');
});

test('with no preference, PostgreSQL opens before Redis, and Redis before Kafka', () => {
  assert.equal(startEngine(['redis', 'postgres']), 'postgres');
  assert.equal(startEngine(['kafka', 'redis']), 'redis');
  assert.equal(startEngine(['kafka']), 'kafka');
  assert.equal(startEngine(['nats', 'kafka']), 'kafka');
});

test('a preferred engine that is not connected gives way to another', () => {
  assert.equal(startEngine(['postgres'], 'redis'), 'postgres');
  assert.equal(startEngine(['redis'], 'postgres'), 'redis');
});

test('with none connected, there is none to open', () => {
  assert.equal(startEngine([], 'redis'), null);
});
