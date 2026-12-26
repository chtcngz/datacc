import assert from 'node:assert/strict';
import test from 'node:test';
import { columnMetaOf, editableCells, withUniqueNames } from '../src/resultSource.ts';
import { buildDelimitedFromGrid, buildPreviewSQL, changesByTable } from '../src/sqlPreview.ts';
import type { QueryColumn, QueryResponse, ResultTableMeta } from '../src/types.ts';

const col = (name: string, table?: number, column = name, editable = table !== undefined): QueryColumn => ({
  name, dataType: 'text', typeOid: 25, editable, ...(table === undefined ? {} : { source: { table, column } }),
});
const table = (name: string, columns: string[], editable = true): ResultTableMeta => ({
  schema: 'public', name, editable, readOnlyReason: null, primaryKey: ['id'],
  columns: columns.map((c) => ({ name: c, type: 'text', nullable: true, isPrimaryKey: c === 'id', hasDefault: false }) as never),
  foreignKeys: [], referencedBy: [],
});
const response = (over: Partial<QueryResponse>): QueryResponse => ({
  queryId: 'q', limit: 500, durationMs: 1, notices: [], columns: [], table: null, rows: [], rowCount: 0,
  truncated: false, commandTag: '', affectedRows: null, ...over,
});
const none = { inserts: [], updates: {}, deletes: {} };

// Two orders of one customer, and a customer without orders.
const join = withUniqueNames(response({
  columns: [col('id', 0), col('note', 0), col('id', 1), col('who', 1, 'name'), col('two')],
  tables: [table('orders', ['id', 'note']), table('customers', ['id', 'name'])],
  rows: [['10', 'a', '1', 'Ada', 2], ['11', 'b', '1', 'Ada', 2], [null, null, '2', 'Bob', 2]],
}));

test('columns of the same name get names of their own', () => {
  assert.deepEqual(join.columns.map((c) => c.name), ['id', 'note', 'id_2', 'who', 'two']);
  assert.equal(join.columns[2].label, 'id');
  const taken = withUniqueNames(response({ columns: [col('a'), col('a'), col('a_2')] }));
  assert.deepEqual(taken.columns.map((c) => c.name), ['a', 'a_3', 'a_2']);
  assert.match(buildDelimitedFromGrid(join, ','), /^id,note,id,who,two\r\n/);
});

test('a column knows its table column, also under an alias', () => {
  assert.equal(columnMetaOf(join, join.columns[3])?.name, 'name');
  assert.equal(columnMetaOf(join, join.columns[4]), undefined);
});

test('cells without a row behind them cannot be edited', () => {
  const editable = editableCells(join);
  assert.deepEqual([0, 1, 2, 3, 4].map((c) => editable(0, c)), [true, true, true, true, false]);
  assert.deepEqual([0, 1, 2, 3, 4].map((c) => editable(2, c)), [false, false, true, true, false]);
  assert.equal(editable(9, 0), false);
});

test('edits of a join go to their tables, one update for each row', () => {
  const pending = { ...none, updates: { 0: { note: 'x', who: 'Eve' }, 1: { who: 'Eva' }, 2: { who: undefined } } };
  assert.deepEqual(changesByTable(join, pending), [
    { schema: 'public', table: 'orders', inserts: [], deletes: [], updates: [{ pk: { id: '10' }, changes: { note: 'x' } }] },
    { schema: 'public', table: 'customers', inserts: [], deletes: [], updates: [
      { pk: { id: '1' }, changes: { name: 'Eva' } },
      { pk: { id: '2' }, changes: {}, defaults: ['name'] },
    ] },
  ]);
  assert.equal(buildPreviewSQL(join, pending), [
    'BEGIN;',
    `UPDATE "public"."orders" SET "note" = 'x' WHERE "id" = '10';`,
    `UPDATE "public"."customers" SET "name" = 'Eva' WHERE "id" = '1';`,
    `UPDATE "public"."customers" SET "name" = DEFAULT WHERE "id" = '2';`,
    'COMMIT;',
  ].join('\n'));
});

test('one table: aliased columns are written under their real names', () => {
  const one = response({
    columns: [col('key', 0, 'id'), col('n', 0, 'note'), col('gone', 0, 'old')],
    table: table('orders', ['id', 'note', 'old']),
    rows: [['1', 'a', 'z'], ['2', 'b', 'z']],
  });
  assert.deepEqual(changesByTable(one, {
    inserts: [{ tempId: 't', values: { key: '3', n: null } }],
    updates: { 0: { n: 'x' }, 1: { n: 'lost' } },
    deletes: { 1: true },
  }), [{
    schema: 'public', table: 'orders',
    inserts: [{ values: { id: '3', note: null } }],
    updates: [{ pk: { id: '1' }, changes: { note: 'x' } }],
    deletes: [{ pk: { id: '2' } }],
  }]);
});
