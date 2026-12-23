import assert from 'node:assert/strict';
import test from 'node:test';
import { commandLine, formatMicros, parseThreshold, slowLogRows } from '../src/slowLog.ts';

test('durations are short', () => {
  assert.deepEqual([0, 999, 1000, 12_340, 250_400, 1_500_000].map(formatMicros), ['0 µs', '999 µs', '1 ms', '12.3 ms', '250 ms', '1.5 s']);
});

test('a command can be typed again', () => {
  assert.equal(commandLine(['SET', 'a key', 'say "hi"\n', '']), 'SET "a key" "say \\"hi\\"\\n" ""');
});

test('entries are filtered and sorted', () => {
  const entries = [
    { id: 1, time: 1, durationUs: 50, args: ['KEYS', '*'], client: '10.0.0.1:5', clientName: 'worker' },
    { id: 2, time: 2, durationUs: 10, args: ['GET', 'a'] },
    { id: 3, time: 2, durationUs: 50, args: ['get', 'b'] },
  ];
  const ids = (text: string, sort: 'time' | 'duration') => slowLogRows(entries, text, sort).map((e) => e.id);
  assert.deepEqual(ids('', 'time'), [3, 2, 1]);
  assert.deepEqual(ids('', 'duration'), [3, 1, 2]);
  assert.deepEqual(ids(' get ', 'time'), [3, 2]);
  assert.deepEqual(ids('WORKER', 'time'), [1]);
});

test('a threshold is given in milliseconds', () => {
  assert.deepEqual(['10', '0.5', '0,5', '0', ''].map(parseThreshold), [10_000, 500, 500, 0, -1]);
  for (const bad of ['-1', 'abc', '1e9', '99999999']) assert.equal(parseThreshold(bad), null, bad);
});
