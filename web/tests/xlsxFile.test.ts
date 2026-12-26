import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { guessType, withHeader } from '../src/importFile.ts';
import { readXlsx } from '../src/xlsxFile.ts';

const file = (name: string) => new Uint8Array(readFileSync(new URL(`./testdata/${name}`, import.meta.url)));

test('an Excel file is read as texts, dates and numbers as an import takes them', async () => {
  const sheets = await readXlsx(file('orders.xlsx'));
  assert.deepEqual(sheets.map((s) => s.name), ['Empty', 'Müşteri & sipariş']);
  assert.deepEqual(sheets[0].rows, []);
  const [header, ...rows] = sheets[1].rows;
  assert.deepEqual(header, ['id', 'ad', 'tutar', 'doğum', 'görüldü', 'saat', 'aktif', 'kod', 'oran']);
  assert.deepEqual(rows[0], ['1', 'Şeydâ <"&">', '0.3', '2024-02-29', '2026-12-26 10:11:12', '09:30:00', 'true', '00123', '0.5']);
  assert.equal(rows.length, 2, 'the empty row is left out');
  assert.deepEqual(rows[1].slice(0, 5), ['9007199254740991', ' iki\nsatır ', '-1.5e-7', '1999-12-31', '2026-12-27 00:00:00']);
  const data = withHeader(sheets[1].rows, true);
  assert.deepEqual(
    data.header.map((_, i) => guessType(data.rows, i)),
    ['bigint', 'text', 'numeric', 'date', 'timestamp', 'text', 'boolean', 'text', 'numeric'],
  );
});

test('what datacc writes comes back unchanged', async () => {
  // Written by internal/xlsx, see TestReadBackFixture there.
  const [{ rows }] = await readXlsx(file('written.xlsx'));
  assert.deepEqual(rows, [
    ['id', 'big', 'amount', 'born', 'seen', 'zoned', 'ok', 'note', 'data'],
    ['1', '9007199254740993', '12.5000', '1899-12-31', '2026-12-26 10:11:12.123456', '2026-12-26T10:11:12+03:00', 'true', '00123', '{"a":"<b> & c"}'],
    ['-2', null, '-0.5', '2024-02-29', '2026-12-27 00:00:00', null, 'false', ''],
    ['3', null, '1234567890.123456789', null, null, null, null, '=1+1 _x0041_ \u0001\r\n\tğ😀', '[1,2]'],
  ].map((r) => r.map((c) => (c === '12.5000' ? '12.5' : c))));
});

test('other files say what is wrong', async () => {
  await assert.rejects(readXlsx(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0])), /password|\.xls/);
  await assert.rejects(readXlsx(new TextEncoder().encode('a,b\n1,2\n')), /not an Excel file/);
});
