import assert from 'node:assert/strict';
import test from 'node:test';
import { setCellsTo, setRowsDeleted } from '../src/pendingEdits.ts';
import { buildPreviewSQL, changesByTable } from '../src/sqlPreview.ts';
import { buildRowsText, type ExportRow } from '../src/rowExport.ts';
import { emptyPendingChanges } from '../src/sqlPreview.ts';
import { parseCsv } from '../src/importFile.ts';
import type { QueryResponse } from '../src/types.ts';

const col = (name: string, dataType: string) => ({ name, dataType, typeOid: 0, editable: true, source: { table: 0, column: name } });
const result = {
  columns: [col('id', 'int4'), col('name', 'text'), col('meta', 'json')],
  table: { schema: 'public', name: 'users', primaryKey: ['id'], columns: [], editable: true },
  rows: [
    [1, "O'Neil", { a: 1 }],
    [2, null, null],
    [3, 'c|d', null],
  ],
} as unknown as QueryResponse;
const stored = (i: number, edited?: unknown[]): ExportRow => ({
  effectiveRow: edited ?? result.rows[i],
  originalRow: result.rows[i],
});
const added: ExportRow = { effectiveRow: [undefined, 'new', null] };

test('only the given rows become INSERTs', () => {
  assert.equal(
    buildRowsText('insert', result, [stored(0), stored(1)]),
    `INSERT INTO "public"."users" ("id", "name", "meta") VALUES (1, 'O''Neil', '{"a":1}'::json);\n` +
      `INSERT INTO "public"."users" ("id", "name", "meta") VALUES (2, NULL, NULL);\n`,
  );
});

test('a multi-row INSERT is one statement', () => {
  assert.equal(
    buildRowsText('multiInsert', result, [stored(1), added]),
    `INSERT INTO "public"."users" ("id", "name", "meta") VALUES\n  (2, NULL, NULL),\n  (DEFAULT, 'new', NULL);\n`,
  );
});

test('UPDATE has the edited values, finds the row by its stored key and skips NEW rows', () => {
  assert.equal(
    buildRowsText('update', result, [added, stored(1, [20, 'x', null])]),
    `UPDATE "public"."users" SET "name" = 'x', "meta" = NULL WHERE "id" = 2;\n`,
  );
});

test('DELETE without the whole primary key tests every column', () => {
  assert.equal(buildRowsText('delete', result, [stored(0)]), `DELETE FROM "public"."users" WHERE "id" = 1;\n`);
  assert.equal(
    buildRowsText('delete', { ...result, table: null }, [stored(0), stored(1)]),
    `DELETE FROM "table_name" WHERE "id" = 1 AND "name" = 'O''Neil';\n` +
      `DELETE FROM "table_name" WHERE "id" = 2 AND "name" IS NULL AND "meta" IS NULL;\n`,
  );
});

test('text formats', () => {
  const rows = [stored(0), stored(2)];
  assert.equal(buildRowsText('csv', result, rows), `id,name,meta\r\n1,O'Neil,"{""a"":1}"\r\n3,c|d,\r\n`);
  assert.equal(buildRowsText('tsv', result, rows), `id\tname\tmeta\n1\tO'Neil\t{"a":1}\n3\tc|d\t\n`);
  assert.equal(JSON.parse(buildRowsText('json', result, rows)).length, 2);
  assert.match(buildRowsText('md', result, rows), /\| 3 \| c\\\|d \| NULL \|\n$/);
});

test('rows are deleted and restored together', () => {
  const deleted = setRowsDeleted(emptyPendingChanges(), [0, 2], true);
  assert.deepEqual(deleted.deletes, { 0: true, 2: true });
  assert.deepEqual(setRowsDeleted(deleted, [0, 2], false).deletes, {});
});

test('NULL is staged only where the value differs', () => {
  const pending = {
    ...emptyPendingChanges(),
    updates: { 1: { name: 'edited' } },
    inserts: [{ tempId: 't', values: { name: 'n' } }],
  };
  const next = setCellsTo(pending, result, {
    existing: [
      { rowIndex: 0, colIndex: 1 },
      { rowIndex: 0, colIndex: 2 },
      { rowIndex: 1, colIndex: 1 },
    ],
    inserts: [{ tempId: 't', colName: 'name' }],
  }, null);
  assert.deepEqual(next.updates, { 0: { name: null, meta: null } });
  assert.deepEqual(next.inserts[0].values, { name: null });
  assert.deepEqual(pending.updates, { 1: { name: 'edited' } });
});

test('DEFAULT is sent as a column name and written as DEFAULT', () => {
  const pending = { ...emptyPendingChanges(), inserts: [{ tempId: 't', values: { name: 'n' } }] };
  const next = setCellsTo(
    pending,
    result,
    { existing: [{ rowIndex: 0, colIndex: 1 }], inserts: [{ tempId: 't', colName: 'name' }] },
    undefined,
  );
  assert.deepEqual(next.inserts[0].values, {});
  assert.deepEqual(changesByTable(result, next)[0].updates, [
    { pk: { id: 1 }, changes: {}, defaults: ['name'] },
  ]);
  assert.match(buildPreviewSQL(result, next), /SET "name" = DEFAULT WHERE "id" = 1;/);
});

test('only the selected columns are written, in the order of the grid', () => {
  const picked = (i: number, ...cols: number[]): ExportRow => ({ ...stored(i), picked: new Set(cols) });
  assert.equal(
    buildRowsText('insert', result, [picked(0, 1, 0), picked(1, 0)], { cols: [1, 0] }),
    `INSERT INTO "public"."users" ("name", "id") VALUES ('O''Neil', 1);\nINSERT INTO "public"."users" ("id") VALUES (2);\n`,
  );
  assert.equal(
    buildRowsText('multiInsert', result, [picked(0, 1), picked(2, 1)], { cols: [1] }),
    `INSERT INTO "public"."users" ("name") VALUES\n  ('O''Neil'),\n  ('c|d');\n`,
  );
  // The key finds the row even if it is not selected, and is not set.
  assert.equal(
    buildRowsText('update', result, [picked(2, 0, 1)], { cols: [0, 1] }),
    `UPDATE "public"."users" SET "name" = 'c|d' WHERE "id" = 3;\n`,
  );
  assert.equal(buildRowsText('tsv', result, [picked(0, 0), picked(2, 1)], { cols: [0, 1], header: false }), `1\t\n\tc|d\n`);
  assert.deepEqual(JSON.parse(buildRowsText('json', result, [picked(1, 1)], { cols: [1] })), [{ name: null }]);
});

test('CSV and TSV come back as they were, NULL and empty text apart', () => {
  const texts = [['', null], ['a\tb\nc', '"q"'], ['x,y', ' ']];
  const grid = { ...result, columns: [col('a', 'text'), col('b', 'text')] } as QueryResponse;
  const rows = texts.map((effectiveRow) => ({ effectiveRow }));
  assert.deepEqual(parseCsv(buildRowsText('csv', grid, rows, { header: false }), ','), texts);
  assert.deepEqual(parseCsv(buildRowsText('tsv', grid, rows, { header: false }), '\t'), texts);
});
