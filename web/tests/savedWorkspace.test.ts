import assert from 'node:assert/strict';
import test from 'node:test';
import { lastConsoleNumber, readWorkspace, saveWorkspace } from '../src/savedWorkspace.ts';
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

test('new consoles are numbered after the restored ones', () => {
  assert.equal(lastConsoleNumber([{ title: 'console_2' }, { title: 'orders' }, { title: 'console_7' }]), 7);
  assert.equal(lastConsoleNumber([]), 0);
});
