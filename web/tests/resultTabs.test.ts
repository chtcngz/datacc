import assert from 'node:assert/strict';
import test from 'node:test';
import { afterRun, countSql, firstShown, isPageable, resultTabsOf, withAppliedChanges, type ResultTab } from '../src/resultTabs.ts';
import type { QueryResponse, ResultSet } from '../src/types.ts';

const set = (over: Partial<ResultSet>): ResultSet => ({
  columns: [], table: null, rows: [], rowCount: 0, truncated: false, commandTag: '', affectedRows: null, ...over,
});
const col = (name: string) => ({ name, dataType: 'text', typeOid: 25, editable: true });
const response = (sets: ResultSet[]): QueryResponse => ({
  queryId: 'q', limit: 500, durationMs: 1, notices: [], ...sets[0], moreResults: sets.slice(1),
});

test('each statement has its result, named by its comment, table or command', () => {
  const table = { name: 'orders' } as ResultSet['table'];
  const tabs = resultTabsOf('update t set a = 1; select * from orders; -- totals\nselect 1; select 2', response([
    set({ commandTag: 'UPDATE 3' }),
    set({ columns: [col('id')], table }),
    set({ columns: [col('x')] }),
    set({ columns: [col('y')] }),
  ]));
  assert.deepEqual(tabs.map((t) => t.title), ['UPDATE 3', 'orders', 'totals', 'Result 4']);
  assert.equal(tabs[1].sql, 'select * from orders');
  assert.equal(tabs[1].result.queryId, 'q');
  assert.equal(tabs[1].result.moreResults, undefined);
  assert.equal(firstShown(tabs), 1);
});

test('results that do not match the statements keep the whole run', () => {
  const tabs = resultTabsOf('select 1; select 2', response([set({ columns: [col('a')] })]));
  assert.deepEqual(tabs.map((t) => t.sql), ['select 1; select 2']);
});

test('without rows the last result is shown', () => {
  const tabs = resultTabsOf('begin; commit', response([set({ commandTag: 'BEGIN' }), set({ commandTag: 'COMMIT' })]));
  assert.equal(firstShown(tabs), 1);
});

test('written edits show without a new run', () => {
  const result = response([set({ columns: [col('id'), col('name')], rows: [['1', 'a'], ['2', 'b'], ['3', 'c']], rowCount: 3 })]);
  const after = withAppliedChanges(result, { inserts: [], updates: { 0: { name: null } }, deletes: { 1: true } });
  assert.deepEqual(after.rows, [['1', null], ['3', 'c']]);
  assert.equal(after.rowCount, 2);
});

test('pinned results stay before those of the next run', () => {
  const tab = (title: string, columns: number, pinned = false) =>
    ({ title, sql: '', pinned, result: { columns: Array(columns).fill({}), rows: [] } }) as unknown as ResultTab;
  const { results, activeResult } = afterRun([tab('a', 1, true), tab('b', 1)], [tab('UPDATE 1', 0), tab('c', 1)]);
  assert.deepEqual(results.map((r) => r.title), ['a', 'UPDATE 1', 'c']);
  assert.equal(activeResult, 2);
});

test('only a single query that reads has pages', () => {
  const tab = (sql: string, columns = [col('id')]) => ({ title: '', sql, result: response([set({ columns })]) });
  for (const sql of ['select * from t', 'with a as (select 1) select * from a;', 'table t', "values ('a;b')", '-- all\nselect 1']) {
    assert.ok(isPageable(tab(sql)), sql);
  }
  for (const sql of [
    'insert into t values (1) returning id', 'with a as (delete from t returning *) select * from a',
    'select 1; select 2', 'show all', '-- note\nshow all', 'explain select 1', 'update t set a = 1 returning a',
  ]) {
    assert.ok(!isPageable(tab(sql)), sql);
  }
  assert.ok(!isPageable(tab('select', [])));
  assert.ok(!isPageable(undefined));
});

test('a query is counted whatever it ends with', () => {
  assert.equal(countSql('select 1 -- one\n;'), 'SELECT count(*) FROM (select 1 -- one\n) AS counted;');
});
