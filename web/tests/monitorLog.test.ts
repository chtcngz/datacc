import assert from 'node:assert/strict';
import test from 'node:test';
import { addCommands, clockTime, EMPTY_COMMANDS, matches, MAX_COMMANDS, topCommands } from '../src/monitorLog.ts';

const cmd = (name: string, args = '', db = 0) => ({ time: 0, db, client: '10.0.0.7:5000', name, args });

test('a filter looks at everything a row shows', () => {
  const c = cmd('HGET', 'User:1 name', 2);
  for (const text of ['', ' hget ', 'user:1', '10.0.0.7', 'db2', 'hget user:1']) assert.equal(matches(c, text), true, text);
  for (const text of ['db0', 'set']) assert.equal(matches(c, text), false, text);
});

test('the log counts all commands and keeps the newest', () => {
  let log = addCommands(EMPTY_COMMANDS, { commands: [cmd('SET', 'a')], dropped: 3 }, '');
  assert.equal(addCommands(log, { commands: [] }, ''), log);
  log = addCommands(log, { commands: Array.from({ length: MAX_COMMANDS }, (_, i) => cmd('GET', String(i))) }, '');
  assert.deepEqual([log.seen, log.dropped, log.shown.length, log.shown[0].args], [MAX_COMMANDS + 4, 3, MAX_COMMANDS, '0']);
  assert.equal(new Set(log.shown.map((c) => c.id)).size, MAX_COMMANDS);
  assert.deepEqual(topCommands(log.counts, 1), [['GET', MAX_COMMANDS]]);
});

test('a rare command that is filtered for stays among many others', () => {
  let log = addCommands(EMPTY_COMMANDS, { commands: [cmd('DEL', 'cart:7')] }, 'cart:');
  for (let i = 0; i < 3; i++) log = addCommands(log, { commands: Array.from({ length: MAX_COMMANDS }, () => cmd('GET', 'x')) }, 'cart:');
  assert.deepEqual(log.shown.map((c) => c.name), ['DEL']);
  assert.equal(log.seen, 3 * MAX_COMMANDS + 1);
  assert.deepEqual(topCommands(log.counts, 5), [['GET', 3 * MAX_COMMANDS], ['DEL', 1]]);
});

test('times show milliseconds', () => {
  assert.equal(clockTime(new Date(2026, 0, 2, 3, 4, 5, 6).getTime()), '03:04:05.006');
});
