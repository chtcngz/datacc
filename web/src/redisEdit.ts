import type { RedisConflict, RedisMutateKeyPayload } from './types';

/** The text of a string key in the editor: which key it is of, what it started from, and what it is now. */
export interface StringDraft {
  key: string | null;
  base: string;
  text: string;
}

/** The draft after the key was read again. Unsaved text stays, and so does the value it started from, so
 * that saving it notices a change by someone else. */
export function draftAfterRead(prev: StringDraft, key: string | null, value: string): StringDraft {
  const unsaved = prev.key === key && prev.text !== prev.base && prev.text !== value;
  return unsaved ? prev : { key, base: value, text: value };
}

/** A change that was refused, and why. */
export interface RefusedChange {
  payload: RedisMutateKeyPayload;
  conflict: RedisConflict;
  message: string;
}

const DELETES = new Set<RedisMutateKeyPayload['op']>(['hdel', 'lrem_index', 'srem', 'zrem', 'xdel']);
const CREATES = new Set<RedisMutateKeyPayload['op']>(['set', 'hset', 'rpush', 'lpush', 'sadd', 'zadd', 'xadd']);

/** The same change for when the user wants it although the key is not as it was. It expects what the
 * user was told, so yet another change is noticed too. Null if there is no such change. */
export function insistOn({ payload, conflict }: RefusedChange): { label: string; payload: RedisMutateKeyPayload } | null {
  const type = payload.expected?.type ?? '';
  const { reason, current } = conflict;
  switch (reason) {
    case 'changed':
    case 'element_exists':
      if (current === undefined) return null;
      return {
        label: DELETES.has(payload.op) ? 'Delete anyway' : 'Overwrite',
        payload: { ...payload, expected: { type, value: current } },
      };
    case 'element_gone':
      if (payload.op !== 'hset') return null;
      return { label: 'Add it again', payload: { ...payload, expected: { type, absent: true } } };
    case 'key_gone':
      if (!CREATES.has(payload.op)) return null;
      return { label: 'Create it again (no expiry)', payload: { ...payload, expected: { type: 'none' } } };
    case 'busy':
      return { label: 'Try again', payload };
    default:
      return null;
  }
}

/** The start of a value, for showing it in one line. */
export function valuePreview(value: string, max = 200): string {
  const line = value.replace(/\s+/g, ' ').trim();
  if (line === '') return '(empty)';
  return line.length > max ? `${line.slice(0, max)}…` : line;
}
