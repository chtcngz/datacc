import assert from 'node:assert/strict';
import test from 'node:test';
import { setCellsTo, setRowsDeleted } from '../src/pendingEdits.ts';
import { buildMutatePayload, buildPreviewSQL } from '../src/sqlPreview.ts';
import { buildRowsText, type ExportRow } from '../src/rowExport.ts';
import { emptyPendingChanges } from '../src/sqlPreview.ts';
import type { QueryResponse } from '../src/types.ts';

const col = (name: string, dataType: string) => ({ name, dataType, typeOid: 0, editable: true });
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
  assert.equal(buildRowsText('tsv', result, rows), `id\tname\tmeta\n1\tO'Neil\t{"a":1}\n3\tc|d\t`);
  assert.equal(JSON.parse(buildRowsText('json', result, rows)).length, 2);
  assert.match(buildRowsText('md', result, rows), /\| 3 \| c\\\|d \| NULL \|$/);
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
  const table = result.table!;
  assert.deepEqual(buildMutatePayload(table, result.rows, result.columns, next).updates, [
    { pk: { id: 1 }, changes: {}, defaults: ['name'] },
  ]);
  assert.match(buildPreviewSQL(table, result.rows, result.columns, next), /SET "name" = DEFAULT WHERE "id" = 1;/);
});
