import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { keyHint } from '../src/keyHint.ts';

test('shortcuts are named with the keys of a Mac there, and stay as they are elsewhere', () => {
  const cases: Record<string, string> = {
    'Save (Ctrl+S)': 'Save (⌘S)',
    'Ctrl+↵': '⌘↵',
    'Ctrl+Alt+E': '⌘⌥E',
    'Submit changes (Ctrl+Enter / Ctrl+S)': 'Submit changes (⌘Enter / ⌘S)',
    'Record view (Ctrl+Shift+Enter)': 'Record view (⌘⇧Enter)',
    'Right-click for Properties, Ctrl+C/V to duplicate': 'Right-click for Properties, ⌘C/V to duplicate',
    'Ctrl+Q': '⌃Q',
    'Press Ctrl+. to choose, Ctrl+Space to open': 'Press ⌃. to choose, ⌃Space to open',
    'Delete 3 rows (Delete / Ctrl+Y)': 'Delete 3 rows (Delete / ⌘Y)',
    'No shortcut here': 'No shortcut here',
  };
  for (const [text, want] of Object.entries(cases)) {
    assert.equal(keyHint(text, true), want);
    assert.equal(keyHint(text, false), text);
  }
});

test('no screen names Ctrl without keyHint', () => {
  const src = new URL('../src/', import.meta.url);
  const bare: string[] = [];
  for (const file of ['App.tsx', ...readdirSync(new URL('components/', src)).filter((f) => f.endsWith('.tsx')).map((f) => `components/${f}`)]) {
    readFileSync(new URL(file, src), 'utf8').split('\n').forEach((line, i) => {
      if (/Ctrl\+/.test(line) && !/keyHint\(/.test(line) && !/^\s*(\/\/|\/\*|\*)/.test(line) && !/^  ('|\.\.\.\(MAC)/.test(line)) bare.push(`${file}:${i + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(bare, []);
});
