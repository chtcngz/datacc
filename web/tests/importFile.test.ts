import assert from 'node:assert/strict';
import test from 'node:test';
import {
  copyCsv, decodeText, guessDelimiter, guessType, matchColumns, parseCsv, parseJsonRows, valueFor, withHeader,
} from '../src/importFile.ts';

test('CSV: quotes, line ends, empty and quoted empty fields', () => {
  assert.deepEqual(parseCsv('a,b,c\r\n1,"x ""y"",\nz",\n"",,3\n\n,\n"last"', ','), [
    ['a', 'b', 'c'],
    ['1', 'x "y",\nz', null],
    ['', null, '3'],
    [null, null],
    ['last'],
  ]);
  assert.deepEqual(parseCsv('a,', ','), [['a', null]]);
  assert.deepEqual(parseCsv('a,""', ','), [['a', '']]);
  assert.deepEqual(parseCsv('a,"open', ','), [['a', 'open']]);
  assert.deepEqual(parseCsv('', ','), []);
});

test('the delimiter is guessed', () => {
  assert.equal(guessDelimiter('id;name\n1;"a, b"\n2;c'), ';');
  assert.equal(guessDelimiter('id\tname, surname\n1\tx'), '\t');
  assert.equal(guessDelimiter('id\n1'), ',');
});

test('encodings', () => {
  assert.equal(decodeText(new TextEncoder().encode('\ufeffşu')).text, 'şu');
  assert.deepEqual(decodeText(Uint8Array.of(0xfe, 0x75)), { text: 'şu', encoding: 'windows-1254' });
  assert.equal(decodeText(Uint8Array.of(0xff, 0xfe, 0x5f, 0x01)).text, 'ş');
});

test('names are unique and never empty', () => {
  assert.deepEqual(withHeader([['a', null, 'a'], ['1', '2', '3']], true).header, ['a', 'c2', 'a_2']);
  assert.deepEqual(withHeader([['1', '2']], false), { header: ['c1', 'c2'], rows: [['1', '2']] });
});

test('JSON lists and lines', () => {
  const data = parseJsonRows('[{"a":1,"b":{"x":[1]}},{"c":null,"a":"q"}]');
  assert.deepEqual(data.header, ['a', 'b', 'c']);
  assert.deepEqual(data.rows, [['1', { x: [1] }, null], ['q', null, null]]);
  assert.deepEqual(parseJsonRows('{"a":true}\n{"a":false}\n').rows, [['true'], ['false']]);
  assert.throws(() => parseJsonRows('[1,2]'), /list of objects/);
});

test('types are guessed from all values', () => {
  const of = (...values: (string | null | object)[]) => guessType(values.map((v) => [v]), 0);
  assert.equal(of('1', null, '-20'), 'bigint');
  assert.equal(of('1', '2.5'), 'numeric');
  assert.equal(of('007', '12'), 'text');
  assert.equal(of('2026-12-22', '2026-01-01'), 'date');
  assert.equal(of('2026-12-22 08:08:51.43+00'), 'timestamp with time zone');
  assert.equal(of('true', 'F'), 'boolean');
  assert.equal(of({ a: 1 }, null), 'jsonb');
  assert.equal(of(null), 'text');
});

test('columns are matched however their names are written', () => {
  assert.deepEqual(matchColumns(['ID', 'Customer Id', 'x', 'id'], ['id', 'customer_id']), ['id', 'customer_id', null, null]);
});

test('values are written for their column', () => {
  assert.equal(valueFor('', 'integer'), null);
  assert.equal(valueFor('', 'text'), '');
  assert.equal(valueFor('["a","b\\"c",null]', 'text[]'), '{"a","b\\"c",NULL}');
  assert.equal(valueFor([[1], [2]], 'integer[]'), '{{"1"},{"2"}}');
  assert.equal(valueFor({ a: 1 }, 'jsonb'), '{"a":1}');
  assert.deepEqual(copyCsv([['1', 'a"b', null], ['2']], [{ index: 1, type: 'text' }, { index: 0, type: 'integer' }]), ['"a""b","1"\n,"2"\n']);
});
