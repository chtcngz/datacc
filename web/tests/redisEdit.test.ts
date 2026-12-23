import assert from 'node:assert/strict';
import test from 'node:test';
import { draftAfterRead, insistOn, valuePreview } from '../src/redisEdit.ts';
import type { RedisConflict, RedisMutateKeyPayload } from '../src/types.ts';

test('text that was not edited follows the key', () => {
  assert.deepEqual(draftAfterRead({ key: 'a', base: '1', text: '1' }, 'a', '2'), { key: 'a', base: '2', text: '2' });
});

test('unsaved text stays, and still knows the value it started from', () => {
  const draft = { key: 'a', base: '1', text: 'mine' };
  assert.deepEqual(draftAfterRead(draft, 'a', '2'), draft);
});

test('saved text and another key start anew', () => {
  assert.deepEqual(draftAfterRead({ key: 'a', base: '1', text: 'mine' }, 'a', 'mine'), { key: 'a', base: 'mine', text: 'mine' });
  assert.deepEqual(draftAfterRead({ key: 'a', base: '1', text: 'mine' }, 'b', '1'), { key: 'b', base: '1', text: '1' });
  assert.deepEqual(draftAfterRead({ key: 'a', base: '1', text: 'mine' }, null, ''), { key: null, base: '', text: '' });
});

const insist = (payload: Omit<RedisMutateKeyPayload, 'key'>, conflict: RedisConflict) => {
  const again = insistOn({ payload: { key: 'k', ...payload }, conflict, message: '' });
  return again && [again.label, again.payload.expected];
};

test('insisting expects the value that the user was shown', () => {
  const edit = { op: 'hset', field: 'f', value: 'mine', expected: { type: 'hash', value: 'old' } } as const;
  assert.deepEqual(insist(edit, { reason: 'changed', current: '' }), ['Overwrite', { type: 'hash', value: '' }]);
  assert.deepEqual(insist({ ...edit, expected: { type: 'hash', absent: true } }, { reason: 'element_exists', current: 'x' }), [
    'Overwrite',
    { type: 'hash', value: 'x' },
  ]);
  assert.deepEqual(insist({ op: 'lrem_index', index: 0, expected: { type: 'list', value: 'a' } }, { reason: 'changed', current: 'b' }), [
    'Delete anyway',
    { type: 'list', value: 'b' },
  ]);
  assert.equal(insist(edit, { reason: 'changed' }), null, 'a value that cannot be shown is not overwritten');
});

test('what is gone comes back only when asked for', () => {
  assert.deepEqual(insist({ op: 'set', type: 'string', value: 'v', expected: { type: 'string', value: 'o' } }, { reason: 'key_gone' }), [
    'Create it again (no expiry)',
    { type: 'none' },
  ]);
  assert.deepEqual(insist({ op: 'hset', field: 'f', expected: { type: 'hash', value: 'o' } }, { reason: 'element_gone' }), [
    'Add it again',
    { type: 'hash', absent: true },
  ]);
  for (const op of ['set_ttl', 'rename', 'lset', 'hdel', 'xdel'] as const) {
    assert.equal(insist({ op, expected: { type: 'x' } }, { reason: 'key_gone' }), null, op);
  }
  assert.equal(insist({ op: 'lset', index: 3, expected: { type: 'list', value: 'o' } }, { reason: 'element_gone' }), null);
  assert.equal(insist({ op: 'set', expected: { type: 'string', value: 'o' } }, { reason: 'type' }), null);
});

test('a preview is one line', () => {
  assert.equal(valuePreview('{\n  "a": 1\n}'), '{ "a": 1 }');
  assert.equal(valuePreview(''), '(empty)');
  assert.equal(valuePreview('abcdef', 3), 'abc…');
});
