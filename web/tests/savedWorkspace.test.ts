import assert from 'node:assert/strict';
import test from 'node:test';
import { nextConsoleTitle, readWorkspace, saveWorkspace } from '../src/savedWorkspace.ts';
import { readCopySettings } from '../src/copyFormat.ts';
import type { ConsoleTab } from '../src/types.ts';

const tab = (over: Partial<ConsoleTab>) =>
  ({ id: 'a', kind: 'console', title: 'console_1', database: '', sql: '', limit: 500, sourceTablePreview: null, result: { rows: [['secret']] }, ...over }) as ConsoleTab;

test('tabs come back with their text, filters and place, without results', () => {
  const saved = saveWorkspace(
    [tab({ sql: 'select 1', manualTx: true, pinned: true }), tab({ id: 'b', kind: 'table', title: 'orders', sql: 'SELECT …', database: 'shop', sourceTablePreview: { schema: 'public', table: 'orders' }, whereClause: 'id = 1' })],
    'b',
  );
  const json = JSON.stringify(saved);
  assert.ok(!json.includes('secret'));
  const read = readWorkspace(JSON.parse(json))!;
  assert.equal(read.active, 1);
  assert.equal(read.tabs[0].sql, 'select 1');
  assert.equal(read.tabs[0].manualTx, true);
  assert.equal(read.tabs[0].pinned, true);
  assert.equal(read.tabs[1].pinned, false);
  assert.deepEqual(read.tabs[1].source, { schema: 'public', table: 'orders' });
  assert.equal(read.tabs[1].whereClause, 'id = 1');
});

test('anything else is ignored', () => {
  for (const raw of [null, 'x', {}, { version: 2, tabs: [] }, { version: 1, tabs: [] }, { version: 1, tabs: [{ kind: 'table', title: 't', sql: '', database: '' }] }]) {
    assert.equal(readWorkspace(raw), null);
  }
});

test('a new console takes the lowest free number', () => {
  const next = (...titles: string[]) => nextConsoleTitle(titles.map((title) => ({ title })));
  assert.equal(next('console_1', 'orders', 'console_2'), 'console_3');
  assert.equal(next('console_1', 'console_3'), 'console_2');
  assert.equal(next('orders', 'console_x'), 'console_1');
});

test('closing and opening consoles does not make the number grow', () => {
  let tabs = [{ title: 'console_1' }];
  for (let i = 0; i < 5; i += 1) {
    tabs = [...tabs, { title: nextConsoleTitle(tabs) }];
    assert.equal(tabs[1].title, 'console_2');
    tabs = tabs.slice(0, 1);
  }
  // The last tab closed: the console put in its place starts over.
  assert.equal(nextConsoleTitle([]), 'console_1');
});

test('the format that Ctrl+C copies in is kept, and an unknown one left out', () => {
  const copy = { format: 'insert', header: true, file: 'xlsx' } as const;
  const read = readWorkspace(JSON.parse(JSON.stringify(saveWorkspace([tab({})], 'a', copy))))!;
  assert.deepEqual(readCopySettings(read.copy), copy);
  assert.deepEqual(readCopySettings({ format: 'xlsx', header: 1, file: 'csv' }), { file: 'csv' });
  assert.deepEqual(readCopySettings(undefined), {});
});
