import assert from 'node:assert/strict';
import test from 'node:test';
import { PostgreSQL } from '@codemirror/lang-sql';
import { sqlNames } from '../src/sqlNames.ts';
import { ident } from '../src/tableSql.ts';

const names = (sql: string) =>
  sqlNames(PostgreSQL.language.parser.parse(sql), (a, b) => sql.slice(a, b), 0, sql.length).map((n) => sql.slice(n.from, n.to)).join(' ');

test('columns named like keywords and types are names', () => {
  assert.equal(names("INSERT INTO public.users (id, name, type, date) VALUES (1, 'a', DEFAULT, null);"), 'id name type date');
  assert.equal(names("UPDATE t SET name = 'a', value = 2 WHERE id = 3 AND key >= 1;"), 'name value id key');
  assert.equal(names('select id, type, date from u where name is null order by name desc'), 'id type date name name');
  assert.equal(names('create table t (id int, name text)'), 'id name');
});

test('only names that need them get double quotes', () => {
  assert.deepEqual(['id', 'name', 'a_1'].map(ident), ['id', 'name', 'a_1']);
  assert.deepEqual(['Name', 'order', 'my col', '1a', 'a"b', 'ş', 'system_user'].map(ident), [
    '"Name"',
    '"order"',
    '"my col"',
    '"1a"',
    '"a""b"',
    '"ş"',
    '"system_user"',
  ]);
});

test('keywords, types and functions stay what they are', () => {
  for (const sql of [
    'select 1::text, cast(x as date) from t',
    "select date '2026-01-01', count(*), coalesce(a, 1)",
    'create table t (a integer primary key, b text not null default null)',
    'alter table t add column b varchar(10); begin; commit;',
    "select case when a then b else c end from t left join u on true limit 5",
    'delete from t where a in (select b from c) and exists (select 1)',
  ]) {
    assert.equal(names(sql), '', sql);
  }
});
