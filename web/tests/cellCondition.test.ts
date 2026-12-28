import assert from 'node:assert/strict';
import test from 'node:test';
import { addCondition, conditionsFor, filterExample, relatedRows } from '../src/cellCondition.ts';

const col = (name: string, dataType: string) => ({ name, dataType, typeOid: 0, editable: true });
const sqlOf = (type: string, values: unknown[]) => conditionsFor(col('c', type), values).map((c) => c.sql);
const nulls = ['c IS NULL', 'c IS NOT NULL'];

test('the conditions fit the type of the column', () => {
  assert.deepEqual(sqlOf('int4', [5]), ['c = 5', 'c <> 5', 'c > 5', 'c < 5', ...nulls]);
  assert.deepEqual(sqlOf('bool', [true]), ['c = true', 'c <> true', ...nulls]);
  assert.deepEqual(sqlOf('float4', [0.1]).slice(0, 1), [`c = '0.1'`]);
  assert.deepEqual(sqlOf('json', [{ a: 1 }]), nulls);
  assert.deepEqual(sqlOf('_int4', [[1]]), nulls);
  assert.deepEqual(sqlOf('int4', [null]), nulls);
});

test('quotes and LIKE wildcards in a value stay part of it', () => {
  assert.deepEqual(sqlOf('text', ["50%_o'k"]), [
    `c = '50%_o''k'`,
    `c <> '50%_o''k'`,
    `c LIKE '%50\\%\\_o''k%'`,
    `c NOT LIKE '%50\\%\\_o''k%'`,
    ...nulls,
  ]);
  assert.equal(conditionsFor(col('a"b', 'int4'), [1])[0].sql, '"a""b" = 1');
});

test('several values become a list without repeats', () => {
  assert.deepEqual(sqlOf('int4', [1, 2, 1, null]), ['c IN (1, 2)', 'c NOT IN (1, 2)', ...nulls]);
});

test('a condition is added to the one there', () => {
  assert.equal(addCondition(' ', 'a = 1'), 'a = 1');
  assert.equal(addCondition('a = 1', 'b = 2'), 'a = 1 AND b = 2');
  assert.equal(addCondition('a = 1 or x', 'b = 2'), '(a = 1 or x) AND b = 2');
  assert.equal(addCondition('a = 1 AND b = 2', 'b = 2'), 'a = 1 AND b = 2');
});

test('a foreign key leads to the rows with the same values', () => {
  const relation = { name: 'fk', columns: ['org', 'user'], schema: 's', table: 'users', otherColumns: ['org_id', 'id'] };
  const columns = [col('user', 'text'), col('org', 'int4')];
  assert.deepEqual(relatedRows(relation, columns, ['ab', 7]), {
    schema: 's',
    table: 'users',
    where: `org_id = 7 AND id = 'ab'`,
    summary: `org_id = 7, id = 'ab'`,
  });
  assert.equal(relatedRows(relation, columns, [null, 7]), null);
  assert.equal(relatedRows(relation, columns.slice(0, 1), ['ab']), null);
});

test('the example filter is about a column the table has', () => {
  assert.equal(filterExample([col('id', 'int8'), col('status', 'order_status')]), "status = '...'");
  assert.equal(filterExample([col('at', 'timestamptz'), col('Total', 'numeric')]), '"Total" > 100');
  assert.equal(filterExample([col('at', 'timestamptz')]), 'at IS NOT NULL');
  assert.equal(filterExample(undefined), 'id IS NOT NULL');
});
