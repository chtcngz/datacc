import assert from 'node:assert/strict';
import test from 'node:test';
import { nextOrderBy, parseOrderBy } from '../src/sortClause.ts';

test('plain columns are read, expressions are not', () => {
  assert.deepEqual(parseOrderBy(' "a,b" DESC, Name '), [
    { column: 'a,b', desc: true },
    { column: 'name', desc: false },
  ]);
  assert.deepEqual(parseOrderBy(''), []);
  for (const text of ['lower(name)', 'a nulls first', 'a,', 'a b']) assert.equal(parseOrderBy(text), null);
});

test('clicks go ascending, descending, off', () => {
  assert.equal(nextOrderBy('', 'a"b', false), '"a""b" asc');
  assert.equal(nextOrderBy('"a" asc', 'a', false), '"a" desc');
  assert.equal(nextOrderBy('"a" desc', 'a', false), '');
  assert.equal(nextOrderBy('"a" asc, "b" asc', 'c', false), '"c" asc');
});

test('Alt+click keeps the other columns', () => {
  assert.equal(nextOrderBy('"a" asc', 'b', true), '"a" asc, "b" asc');
  assert.equal(nextOrderBy('"a" asc, "b" asc', 'a', true), '"a" desc, "b" asc');
  assert.equal(nextOrderBy('"a" desc, "b" asc', 'a', true), '"b" asc');
  assert.equal(nextOrderBy('lower(x)', 'b', true), 'lower(x), "b" asc');
});
