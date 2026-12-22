import assert from 'node:assert/strict';
import test from 'node:test';
import { alterTableSql, createTableSql, draftOf, draftProblem, dropSql, renameSql } from '../src/tableSql.ts';
import type { TableInfo } from '../src/types.ts';

const col = (name: string, type = 'text', over = {}) => ({ name, type, nullable: true, default: null, isPrimaryKey: false, ...over });
const table = {
  name: 'orders',
  kind: 'table',
  estimatedRows: null,
  primaryKey: ['id'],
  columns: [col('id', 'integer', { nullable: false, isPrimaryKey: true }), col('a'), col('b', 'text', { default: "'1'::text" })],
  keys: [{ name: 'orders_pkey', type: 'primary', columns: ['id'], definition: '' }],
  indexes: [],
} as TableInfo;
const draft = () => draftOf('public', table);

test('a new table', () => {
  assert.equal(
    createTableSql({
      schema: 'public',
      name: 'My Table',
      columns: [
        { name: 'id', type: 'bigint', notNull: true, default: '', primaryKey: true },
        { name: 'user', type: 'text', notNull: true, default: "'x'", primaryKey: false },
      ],
    }),
    'create table public."My Table" (\n    id bigint,\n    "user" text default \'x\' not null,\n    primary key (id)\n);',
  );
});

test('an unchanged table needs nothing', () => assert.equal(alterTableSql(table, draft()), ''));

test('each change is a statement, the table is renamed last', () => {
  const d = draft();
  d.name = 'orders2';
  d.columns[1] = { ...d.columns[1], notNull: true };
  d.columns[2] = { ...d.columns[2], type: 'integer' };
  d.columns.push({ name: 'c', type: 'date', notNull: false, default: 'now()', primaryKey: false });
  assert.deepEqual(alterTableSql(table, d).split('\n'), [
    'alter table public.orders alter column a set not null;',
    'alter table public.orders alter column b drop default;',
    'alter table public.orders alter column b type integer using b::integer;',
    "alter table public.orders alter column b set default '1'::text;",
    'alter table public.orders add column c date default now();',
    'alter table public.orders rename to orders2;',
  ]);
});

test('names can be swapped, and a renamed key column stays the key', () => {
  const d = draft();
  d.columns[0].name = 'key';
  d.columns[1].name = 'b';
  d.columns[2].name = 'a';
  assert.deepEqual(alterTableSql(table, d).split('\n'), [
    'alter table public.orders rename column a to a__old;',
    'alter table public.orders rename column b to b__old;',
    'alter table public.orders rename column id to key;',
    'alter table public.orders rename column a__old to b;',
    'alter table public.orders rename column b__old to a;',
  ]);
});

test('a dropped key column makes way for the new key', () => {
  const d = draft();
  d.columns.shift();
  d.columns[0].primaryKey = true;
  assert.deepEqual(alterTableSql(table, d).split('\n'), [
    'alter table public.orders drop constraint orders_pkey;',
    'alter table public.orders drop column id;',
    'alter table public.orders add primary key (a);',
  ]);
});

test('what is missing is named', () => {
  assert.equal(draftProblem(draft()), null);
  const d = draft();
  d.columns[1].name = 'b';
  assert.match(draftProblem(d)!, /twice/);
});

test('renaming and dropping', () => {
  const fn = { kind: 'function', schema: 'public', name: 'twice', arguments: 'n integer' } as const;
  assert.equal(renameSql(fn, 'Double'), 'alter function public.twice(n integer) rename to "Double";');
  assert.equal(dropSql(fn, true), 'drop function public.twice(n integer) cascade;');
  const column = { kind: 'column', schema: 's', table: 't', name: 'a' } as const;
  assert.equal(renameSql(column, 'b'), 'alter table s.t rename column a to b;');
  assert.equal(dropSql(column, false), 'alter table s.t drop column a;');
  assert.equal(dropSql({ kind: 'trigger', schema: 's', table: 't', name: 'x' }, false), 'drop trigger x on s.t;');
  assert.equal(dropSql({ kind: 'schema', schema: 's', name: 's' }, true), 'drop schema s cascade;');
});
