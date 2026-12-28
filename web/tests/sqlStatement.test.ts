import assert from 'node:assert/strict';
import test from 'node:test';
import {
  errorPlace,
  errorRange,
  extractActiveStatement,
  isReadOnlySql,
  maskSql,
  splitStatements,
  heavyStatements,
  unboundedStatements,
} from '../src/sqlStatement.ts';

const split = (sql: string) => splitStatements(sql).map((s) => s.sql);
const unbounded = (sql: string) => unboundedStatements(sql).map((s) => s.verb);

test('semicolons in strings, names, comments and dollar quotes do not split', () => {
  assert.deepEqual(split(`select ';' ; select ";" -- ;\n; /* ; /* ; */ ; */ select $a$;$$;$a$; select E'\\';'`), [
    `select ';'`,
    `select ";" -- ;`,
    `/* ; /* ; */ ; */ select $a$;$$;$a$`,
    `select E'\\';'`,
  ]);
});

test('a comment belongs to the statement after it; alone it is none', () => {
  assert.deepEqual(split('-- users\nselect 1;\n-- the end'), ['-- users\nselect 1']);
  assert.deepEqual(split(' ;; '), []);
});

test('the mask keeps every offset', () => {
  const sql = `select 'a;b', "x" -- c\nfrom t`;
  const masked = maskSql(sql);
  assert.equal(masked.length, sql.length);
  assert.equal(masked.indexOf('from'), sql.indexOf('from'));
  assert.ok(!masked.includes(';'));
});

test('the text to run comes with its place in the document', () => {
  const doc = 'select 1;\n  select 2 ;';
  for (const [from, to] of [[14, 14], [9, 20]]) {
    const span = extractActiveStatement(doc, from, to);
    assert.equal(span?.sql, 'select 2');
    assert.equal(doc.slice(span!.from, span!.to), 'select 2');
  }
  assert.equal(extractActiveStatement(doc, 9, 11), null);
});

test('UPDATE and DELETE without a WHERE of their own are found', () => {
  assert.deepEqual(unbounded('update t set a = 1'), ['UPDATE']);
  assert.deepEqual(unbounded('DELETE FROM t'), ['DELETE']);
  assert.deepEqual(unbounded('update t set a = (select b from u where u.id = 1)'), ['UPDATE']);
  assert.deepEqual(unbounded("delete from t -- where id = 1"), ['DELETE']);
  assert.deepEqual(unbounded("update t set a = ' where '"), ['UPDATE']);
  assert.deepEqual(unbounded('with x as (select 1) delete from t using x'), ['DELETE']);
  assert.deepEqual(unbounded('select 1; delete from t; update t set a = 1 where id = 2'), ['DELETE']);
});

test('statements that are bounded, or are neither, are not', () => {
  for (const sql of [
    'update t set a = 1 where id = 1',
    'delete from t\nWHERE id in (select 1)',
    'select * from t for update',
    'insert into t values (1) on conflict (id) do update set a = 1',
    'with x as (update t set a = 1 where b returning *) select * from x',
    'create trigger x after update on t execute function f()',
  ]) {
    assert.deepEqual(unbounded(sql), [], sql);
  }
});

test('SQL that writes is not run again', () => {
  for (const sql of ['select 1', '-- a\nselect * from t', 'with x as (select 1) select * from x', 'table t', "select 'insert into'", 'select * from t for update', 'select updated, "delete" from t']) {
    assert.equal(isReadOnlySql(sql), true, sql);
  }
  for (const sql of ['insert into t values (1) returning *', 'update t set a = 1', 'select 1; delete from t', 'select * into u from t', 'with x as (update t set a = 1 returning *) select * from x', 'with x as (delete from t returning *) select * from x', '']) {
    assert.equal(isReadOnlySql(sql), false, sql);
  }
});

test('an error position marks the word it points at', () => {
  const at = (sql: string, position: number) => {
    const r = errorRange(sql, position);
    return r && sql.slice(r.from, r.to);
  };
  assert.equal(at('select * from custmers', 15), 'custmers');
  assert.equal(at('select "a b" from t', 8), '"a b"');
  assert.equal(at('select )', 8), ')');
  assert.equal(at("select '😀', çöp", 13), 'çöp'); // characters, not UTF-16 units
  assert.equal(at('select * from', 14), 'from'); // an unexpected end
  assert.equal(at('select 1', 0), null);
});

test('what a live server can suffer from', () => {
  const heavy = (sql: string) => heavyStatements(sql).length;
  for (const sql of [
    'ALTER TABLE t ADD c int', 'drop table t', '/* x */ truncate t', 'CREATE INDEX i ON t (a)', 'VACUUM (FULL) t', 'vacuum full t',
    'refresh materialized view v', 'SELECT count(*) FROM t;', "select sum(a) from t -- where",
  ]) assert.equal(heavy(sql), 1, sql);
  for (const sql of [
    'SELECT * FROM t', 'select count(*) from t where a = 1', 'create index concurrently i on t (a)', 'VACUUM t', "select 'alter table'",
    'select count(*)', 'create table t (a int)', 'update t set a = 1 where b = 2',
  ]) assert.equal(heavy(sql), 0, sql);
  assert.equal(heavy('select 1; alter table t add c int; select count(*) from t'), 2);
});

test('an error is told by its line and column in the whole text', () => {
  const doc = 'select 1;\n\nselect *\nfrom missing';
  const run = { sql: 'select *\nfrom missing', from: 11 };
  assert.deepEqual(errorPlace(doc, run, 15), { line: 4, col: 6 });
  assert.deepEqual(errorPlace(doc, { sql: 'select 1', from: 0 }, 1), { line: 1, col: 1 });
  // Edited since: the place would be wrong.
  assert.equal(errorPlace(doc.replace('1', '22'), run, 15), null);
});
