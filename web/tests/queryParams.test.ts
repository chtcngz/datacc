import assert from 'node:assert/strict';
import test from 'node:test';
import { fillParams, findParams } from '../src/queryParams.ts';

const names = (sql: string) => findParams(sql).map((p) => p.token);

test('parameters are found once each, in order', () => {
  assert.deepEqual(names('select * from t where a = :a and b > $1 and :a <> ${c d}'), [':a', '$1', '${c d}']);
});

test('casts, slices, texts, comments and definitions are not parameters', () => {
  for (const sql of [
    'select a::int, b [1:n], c[lo:hi], d[1:2]',
    "select ':a', \":b\", $$ :c $1 $$ -- :d",
    'prepare p as select $1',
    'create or replace function f(int) returns int return $1',
    'select now()::time',
  ]) {
    assert.deepEqual(names(sql), [], sql);
  }
});

test('values are quoted, written as they are or NULL', () => {
  assert.equal(
    fillParams("select :a::int, ':a' from ${t} where x = :a or y is $1; select :a", {
      ':a': { mode: 'value', text: "it's $1" },
      '${t}': { mode: 'sql', text: 'orders' },
      $1: { mode: 'null', text: 'x' },
    }),
    "select 'it''s $1'::int, ':a' from orders where x = 'it''s $1' or y is NULL; select 'it''s $1'",
  );
});
