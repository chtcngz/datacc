import assert from 'node:assert/strict';
import test from 'node:test';
import { compareRows, dataScript, pageSql, planData, type DataPlan } from '../src/compareData.ts';
import { compareSchemas, compareTables, lockedTables } from '../src/compareStructure.ts';
import { ident } from '../src/tableSql.ts';
import type { ColumnInfo, IndexInfo, KeyInfo, SchemaInfo, TableInfo } from '../src/types.ts';

const column = (name: string, type = 'integer', over: Partial<ColumnInfo> = {}): ColumnInfo => ({
  name, type, nullable: true, default: null, isPrimaryKey: false, ...over,
});
const table = (name: string, columns: ColumnInfo[], over: Partial<TableInfo> = {}): TableInfo => ({
  name, kind: 'table', estimatedRows: null, primaryKey: ['id'], columns, indexes: [],
  keys: [{ name: `${name}_pkey`, type: 'primary', columns: ['id'], definition: 'PRIMARY KEY (id)' }], ...over,
});
const id = (schema: string, t: string) =>
  column('id', 'integer', { nullable: false, isPrimaryKey: true, default: `nextval('${ident(schema)}.${t}_id_seq'::regclass)` });
const foreign = (schema: string, name: string): KeyInfo => ({
  name, type: 'foreign', columns: ['a_id'], definition: `FOREIGN KEY (a_id) REFERENCES ${ident(schema)}.a(id) ON DELETE CASCADE`,
  references: { schema, table: 'a', columns: ['id'] },
});
const index = (schema: string, t: string, name: string, on = '(note)'): IndexInfo => ({
  name, primary: false, unique: false, method: 'btree', columns: ['note'],
  definition: `CREATE INDEX ${name} ON ${ident(schema)}.${t} USING btree ${on}`,
});
const schema = (name: string, tables: TableInfo[]): SchemaInfo => ({ name, isSystem: false, tables });
const b = (s: string) =>
  table('b', [id(s, 'b'), column('a_id'), column('kind', `${ident(s)}.kind`, { default: `'x'::${ident(s)}.kind` })], {
    keys: [...table('b', []).keys!, foreign(s, 'b_a_fk')],
    indexes: [index(s, 'b', 'b_note')],
  });

test('the same tables in two schemas have no differences', () => {
  for (const other of ['live', 'Live']) {
    const both = [schema('dev', [table('a', [id('dev', 'a')]), b('dev')]), schema(other, [table('a', [id(other, 'a')]), b(other)])];
    assert.deepEqual(compareSchemas(both[0], both[1]), { differences: [], script: '' });
    assert.deepEqual(compareSchemas(both[1], both[0]), { differences: [], script: '' });
  }
});

test('columns, keys and indexes that differ, and the script for them', () => {
  const left = table('t', [id('dev', 't'), column('note', 'text', { nullable: false }), column('n', 'bigint')], {
    keys: [...table('t', []).keys!, foreign('dev', 't_a_fk')], indexes: [index('dev', 't', 't_note')],
  });
  const right = table('t', [id('live', 't'), column('note', 'text'), column('old')], { indexes: [index('live', 't', 't_old', '(old)')] });
  const { differences, script } = compareTables({ schema: 'dev', table: left }, { schema: 'live', table: right });
  assert.deepEqual(differences.map((d) => [d.kind, d.name, d.left, d.right]), [
    ['column', 'note', 'text not null', 'text'],
    ['column', 'n', 'bigint', null],
    ['column', 'old', null, 'integer'],
    ['key', 't_a_fk', 'FOREIGN KEY (a_id) REFERENCES live.a(id) ON DELETE CASCADE', null],
    ['index', 't_note', 'using btree (note)', null],
    ['index', 't_old', null, 'using btree (old)'],
  ]);
  assert.equal(script, [
    'begin;',
    'drop index live.t_old;',
    'alter table live.t drop column old;',
    'alter table live.t alter column note set not null;',
    'alter table live.t add column n bigint;',
    'create index t_note on live.t using btree (note);',
    'alter table live.t add constraint t_a_fk FOREIGN KEY (a_id) REFERENCES live.a(id) ON DELETE CASCADE;',
    'commit;',
  ].join('\n'));
});

test('tables of different names keep their own names for keys and indexes', () => {
  const { script } = compareTables(
    { schema: 'public', table: table('t', [id('public', 't')], { indexes: [index('public', 't', 't_note')] }) },
    { schema: 'public', table: table('t2', [id('public', 't2')]) },
  );
  assert.equal(script, 'begin;\ncreate index on public.t2 using btree (note);\ncommit;');
});

test('tables that only one schema has', () => {
  const { differences, script } = compareSchemas(schema('dev', [b('dev')]), schema('live', [table('gone', [id('live', 'gone')])]));
  assert.deepEqual(differences.map((d) => [d.name, d.left, d.right]), [['b', '3 columns', null], ['gone', null, '1 column']]);
  assert.equal(script, [
    'begin;',
    'drop table live.gone;',
    "create table live.b (\n    id serial,\n    a_id integer,\n    kind live.kind default 'x'::live.kind,\n    primary key (id)\n);",
    'create index b_note on live.b using btree (note);',
    'alter table live.b add constraint b_a_fk FOREIGN KEY (a_id) REFERENCES live.a(id) ON DELETE CASCADE;',
    'commit;',
  ].join('\n'));
});

test('the order of the primary key counts', () => {
  const columns = [column('x', 'integer', { isPrimaryKey: true }), column('y', 'integer', { isPrimaryKey: true })];
  const keys = (order: string[]) => [{ name: 't_pkey', type: 'primary' as const, columns: order, definition: '' }];
  const side = (order: string[]) => ({ schema: 'public', table: table('t', columns, { primaryKey: order, keys: keys(order) }) });
  const { differences, script } = compareTables(side(['y', 'x']), side(['x', 'y']));
  assert.deepEqual(differences.map((d) => [d.left, d.right]), [['y, x', 'x, y']]);
  assert.match(script, /drop constraint t_pkey;[^]*add primary key \(y, x\);/);
});

const plan: DataPlan = { key: ['id'], columns: ['id', 'note', 'n'], types: ['integer', 'text', 'numeric'] };

test('what is compared', () => {
  const left = table('l', [column('id'), column('note', 'text'), column('only')]);
  const right = table('r', [column('note', 'varchar(9)'), column('id', 'bigint')], { primaryKey: [] });
  assert.deepEqual(planData(left, right, new Set()), { key: ['id'], columns: ['id', 'note'], types: ['bigint', 'varchar(9)'] });
  assert.deepEqual((planData(left, right, new Set(['note', 'id'])) as DataPlan).columns, ['id']);
  assert.equal(typeof planData({ ...left, primaryKey: [] }, right, new Set()), 'string');
});

test('pages go on after the last key', () => {
  assert.equal(pageSql('public', 't', plan, '', null), 'select t.id::text, t.note::text, t.n::text\nfrom public.t t\norder by t.id');
  assert.match(pageSql('public', 't', plan, 'n > 1 or n < 0 -- x', ['7', 'a', '1']), /where \(n > 1 or n < 0 -- x\n\) and \(t\.id\) > \('7'\)/);
});

test('rows are matched by key', () => {
  const left = [['1', 'same', null], ['2', "it's", '1.50'], ['3', null, '3']];
  const right = [['4', 'x', '4'], ['2', 'its', '1.50'], ['1', 'same', null]];
  const result = compareRows(plan, left, right);
  assert.equal(result.same, 1);
  assert.deepEqual(result.rows.map((r) => r.kind), ['changed', 'left', 'right']);
  assert.equal(dataScript('public', 't', plan, result.rows), [
    'begin;',
    "delete from public.t where id = 4;",
    "update public.t set note = 'it''s' where id = 2;",
    'insert into public.t (id, note, n) values (3, NULL, 3);',
    'commit;',
  ].join('\n'));
  assert.throws(() => compareRows(plan, [], [right[0], right[0]]), /several rows with the key 4/);
});

test('locked tables are named, so that no script is made from what could not be read', () => {
  const held = table('held', [column('id')], { locked: true });
  const view = table('v', [column('id')], { kind: 'view', locked: true });
  const free = table('free', [column('id')]);
  assert.deepEqual(lockedTables({ schema: 'dev', tables: [held, view, free] }, { schema: 'dev', tables: [held] }), ['dev.held']);
  assert.deepEqual(lockedTables({ schema: 'dev', tables: [free] }), []);
});
