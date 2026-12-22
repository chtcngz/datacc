import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_LIMITS, LIMIT_FIELDS, parseLimit } from '../src/limits.ts';
import { queueLabel, queuePositionOf } from '../src/queueStatus.ts';

test('a limit is a whole number in its range', () => {
  const [time, , , connections] = LIMIT_FIELDS;
  assert.equal(parseLimit(time, '0'), 0);
  assert.equal(parseLimit(time, ' 90 '), 90);
  for (const bad of ['', '-1', '1.5', '5s', '99999999']) assert.equal(parseLimit(time, bad), null, bad);
  assert.equal(parseLimit(connections, '2'), null);
  assert.equal(parseLimit(connections, '3'), 3);
});

test('every limit has a field whose default is valid', () => {
  assert.deepEqual([...LIMIT_FIELDS.map((f) => f.key), 'live', 'readOnly', 'giveWay'].sort(), Object.keys(DEFAULT_LIMITS).sort());
  for (const f of LIMIT_FIELDS) assert.equal(parseLimit(f, String(DEFAULT_LIMITS[f.key])), DEFAULT_LIMITS[f.key]);
});

test('a queued query tells its place', () => {
  assert.equal(queueLabel(undefined), null);
  assert.equal(queueLabel(1), 'Waiting for a running query to end');
  assert.equal(queueLabel(3), 'Waiting, 2 before it');
  assert.equal(queuePositionOf({ state: 'queued', position: 2 }), 2);
  assert.equal(queuePositionOf({ state: 'running' }), undefined);
});
