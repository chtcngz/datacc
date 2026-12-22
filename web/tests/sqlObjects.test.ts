import assert from 'node:assert/strict';
import test from 'node:test';
import { objectAt } from '../src/sqlObjects.ts';
import type { SchemaResponse } from '../src/types.ts';

const table = (name: string, columns: string[]) => ({
  name,
  kind: 'table',
  columns: columns.map((c) => ({ name: c, type: 'text', nullable: true, default: null, isPrimaryKey: false })),
});
const schema = {
  schemas: [
    { name: 'public', tables: [table('orders', ['id', 'note']), table('Müşteri', ['ad'])] },
    { name: 'crm', tables: [table('orders', ['code'])] },
  ],
} as unknown as SchemaResponse;

/** The place is marked with |. */
const at = (marked: string) => {
  const found = objectAt(marked.replace('|', ''), marked.indexOf('|'), schema, 'public');
  return found && [found.schemaName, found.table.name, found.column].filter(Boolean).join('.');
};

test('tables are found by name, schema and quotes', () => {
  assert.equal(at('select * from ord|ers'), 'public.orders');
  assert.equal(at('select * from crm.|orders'), 'crm.orders');
  assert.equal(at('select * from "Müş|teri"'), 'public.Müşteri');
  assert.equal(at('select * from orders|;'), 'public.orders');
  assert.equal(at('select 1 | from orders'), null);
});

test('columns belong to the tables of their statement', () => {
  assert.equal(at('select o.no|te from orders o'), 'public.orders.note');
  assert.equal(at('select co|de from crm.orders'), 'crm.orders.code');
  assert.equal(at('select co|de from orders; select code from crm.orders'), null);
  assert.equal(at('select |o.note from orders o'), 'public.orders');
});
