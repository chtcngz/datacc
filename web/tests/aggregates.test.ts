import assert from 'node:assert/strict';
import test from 'node:test';
import { aggregate } from '../src/aggregates.ts';

test('decimals are added exactly', () => {
  assert.deepEqual(aggregate(['0.1', '0.2', null, 3], true), {
    count: 3,
    distinct: 3,
    numbers: { sum: '3.3', avg: '1.1', min: '0.1', max: '3' },
  });
  assert.equal(aggregate(['9007199254740993', '1'], true).numbers?.sum, '9007199254740994');
  assert.equal(aggregate(['-0.05', '-0.05'], true).numbers?.sum, '-0.1');
  assert.equal(aggregate([1, 1, 2], true).numbers?.avg, '1.333333');
});

test('floats in exponent form still add up, NaN does not', () => {
  assert.equal(aggregate([1e21, 1e21], true).numbers?.sum, '2e+21');
  assert.equal(aggregate(['NaN', '1'], true).numbers, null);
});

test('text is only counted', () => {
  assert.deepEqual(aggregate(['a', 'a', '1', null], false), { count: 3, distinct: 2, numbers: null });
});
