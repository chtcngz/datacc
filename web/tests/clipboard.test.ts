import assert from 'node:assert/strict';
import test from 'node:test';
import { writeClipboard } from '../src/clipboard.ts';

/** A page that has the copy command, but not navigator.clipboard, as in a frame of another site. */
function framed(t: { after: (fn: () => void) => void }, allowed: boolean, clipboard?: object) {
  const seen = { copied: null as string | null, removed: false };
  const area = { value: '', style: {}, select() {}, remove: () => (seen.removed = true) };
  const page = {
    activeElement: null,
    createElement: () => area,
    body: { append() {} },
    execCommand: () => {
      if (allowed) seen.copied = area.value;
      return allowed;
    },
  };
  const set = (name: string, value: unknown) => {
    const had = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => (had ? Object.defineProperty(globalThis, name, had) : delete (globalThis as Record<string, unknown>)[name]));
  };
  set('navigator', { clipboard });
  set('document', page);
  set('HTMLElement', class {});
  return seen;
}

test('where the clipboard is refused, the copy command is used', async (t) => {
  const refused = { writeText: () => Promise.reject(new Error('blocked by the permissions policy')) };
  const seen = framed(t, true, refused);
  await writeClipboard('INSERT …;');
  assert.deepEqual(seen, { copied: 'INSERT …;', removed: true });
});

test('there is no navigator.clipboard on a plain http address', async (t) => {
  const seen = framed(t, true);
  await writeClipboard('x');
  assert.equal(seen.copied, 'x');
});

test('a copy that fails is told', async (t) => {
  const seen = framed(t, false);
  await assert.rejects(writeClipboard('x'));
  assert.equal(seen.removed, true);
});
