import assert from 'node:assert/strict';
import test from 'node:test';
import { buildDiagram, inArea, linkPath, showsColumns, tableId, type Diagram, type DiagramTable } from '../src/diagram.ts';
import type { SchemaInfo, TableInfo } from '../src/types.ts';

/** `keys` are the names of the tables it points to, as `schema.table` or `table`. */
const table = (name: string, keys: string[] = [], extra = 1): TableInfo => ({
  name, kind: 'table', estimatedRows: null, primaryKey: ['id'], indexes: [],
  columns: ['id', ...keys.map((_, i) => `fk${i}`), ...Array.from({ length: extra }, (_, i) => `c${i}`)].map((c) => ({
    name: c, type: 'integer', nullable: false, default: null, isPrimaryKey: c === 'id',
  })),
  keys: keys.map((k, i) => {
    const [t, s = 'public'] = k.split('.').reverse();
    return { name: `${name}_fk${i}`, type: 'foreign', columns: [`fk${i}`], definition: '', references: { schema: s, table: t, columns: ['id'] } };
  }),
});
const schema = (name: string, tables: TableInfo[]): SchemaInfo => ({ name, isSystem: false, tables });
const names = (d: Diagram) => d.tables.map((t) => t.table.name).sort();
const at = (d: Diagram, name: string, s = 'public') => d.tables.find((t) => t.id === tableId(s, name))!;
const noOverlap = (d: Diagram) => {
  for (const a of d.tables) {
    for (const b of d.tables) {
      if (a === b) continue;
      const apart = a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
      assert.ok(apart, `${a.table.name} lies on ${b.table.name}`);
    }
  }
};

const shop = [
  schema('public', [
    table('lines', ['orders', 'products']), table('orders', ['customers']), table('customers', ['geo.cities']),
    table('products'), table('log', [], 30), table('settings'),
  ]),
  schema('geo', [table('cities', ['countries', 'geo.countries']), table('countries')]),
];

test('referenced tables stand left of those that point to them', () => {
  const d = buildDiagram(shop, { schema: 'public' });
  assert.deepEqual(names(d), ['cities', 'customers', 'lines', 'log', 'orders', 'products', 'settings']);
  assert.ok(at(d, 'cities', 'geo').x < at(d, 'customers').x);
  assert.ok(at(d, 'customers').x < at(d, 'orders').x && at(d, 'orders').x < at(d, 'lines').x);
  assert.ok(at(d, 'log').y >= at(d, 'lines').y + at(d, 'lines').height);
  noOverlap(d);
});

test('the diagram of a table has those within the distance', () => {
  assert.deepEqual(names(buildDiagram(shop, { schema: 'public', table: 'orders' })), ['customers', 'lines', 'orders']);
  assert.deepEqual(names(buildDiagram(shop, { schema: 'public', table: 'orders', distance: 2 })), ['cities', 'customers', 'lines', 'orders', 'products']);
  assert.deepEqual(names(buildDiagram(shop, { schema: 'public', table: 'log' })), ['log']);
});

test('only the key columns', () => {
  const d = buildDiagram(shop, { schema: 'public', keysOnly: true });
  assert.deepEqual(at(d, 'lines').columns.map((c) => c.name), ['id', 'fk0', 'fk1']);
  assert.ok(at(d, 'lines').columns[1].foreign);
});

test('circles and keys to the own table', () => {
  const d = buildDiagram([schema('public', [table('a', ['b', 'a']), table('b', ['c']), table('c', ['a'])])], { schema: 'public' });
  assert.equal(d.tables.length, 3);
  noOverlap(d);
  const byId = new Map(d.tables.map((t) => [t.id, t]));
  for (const l of d.links) assert.match(linkPath(l, byId), /^M[\d.-]+,[\d.-]+ C/);
});

test('a table with very many around it stays in reach', () => {
  const d = buildDiagram(
    [schema('public', [table('hub'), ...Array.from({ length: 300 }, (_, i) => table(`t${i}`, ['hub'], 8))])],
    { schema: 'public' },
  );
  noOverlap(d);
  assert.ok(d.height <= 1700, String(d.height));
});

test('an empty schema', () => {
  assert.deepEqual(buildDiagram([schema('public', [])], { schema: 'public' }), { tables: [], links: [], width: 0, height: 0 });
});

test('only what shows in a part of the diagram is drawn', () => {
  const at = (id: string, x: number, y: number, columns = 0) =>
    ({ id, x, y, width: 100, height: 100, columns: Array(columns).fill({}) }) as unknown as DiagramTable;
  const link = (from: string, to: string) => ({ name: `${from}_${to}`, from, to, fromColumns: [], toColumns: [] });
  const tables = new Map([at('a', 0, 0), at('b', 1000, 0), at('c', 5000, 5000), at('d', 6000, 5000)].map((t) => [t.id, t]));
  const seen = inArea(tables, [link('a', 'b'), link('c', 'd')], { left: 400, top: 0, right: 600, bottom: 300 });
  // The line from a to b crosses the area though neither table is in it.
  assert.deepEqual(seen.tables.map((t) => t.id), []);
  assert.deepEqual(seen.links.map((l) => l.name), ['a_b']);
  assert.deepEqual(inArea(tables, [], { left: 50, top: 50, right: 1000, bottom: 60 }).tables.map((t) => t.id), ['a', 'b']);

  const many = Array.from({ length: 300 }, (_, i) => at(String(i), 0, 0, 10));
  assert.equal(showsColumns(many, 0.1), false);
  assert.equal(showsColumns(many, 1), true);
  assert.equal(showsColumns(many.slice(0, 50), 0.1), true);
});
