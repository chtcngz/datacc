import {
  alterTableSql,
  createTableSql,
  draftOf,
  ident,
  qualified,
  type ColumnDraft,
} from './tableSql.ts';
import type { ColumnInfo, IndexInfo, KeyInfo, SchemaInfo, TableInfo } from './types';

/** One difference; the side that lacks the object has null. */
export interface Difference {
  table: string;
  kind: 'table' | 'column' | 'key' | 'index';
  name: string;
  left: string | null;
  right: string | null;
}

export interface StructureComparison {
  differences: Difference[];
  /** The statements that make the right side like the left one; '' if they are the same. */
  script: string;
}

export interface TableSide {
  schema: string;
  table: TableInfo;
}

const NAME = '(?:"(?:[^"]|"")+"|[^\\s".(]+)';
const REFERENCES = new RegExp(`REFERENCES ${NAME}(?:\\.${NAME})?\\s*\\(`);
const INDEX_ON = new RegExp(`^CREATE (UNIQUE )?INDEX (${NAME}) ON (?:ONLY )?${NAME}(?:\\.${NAME})? USING`);
const isSerial = (c: ColumnInfo): boolean => /^nextval\(/i.test(c.default ?? '');
const SERIAL: Record<string, string> = { smallint: 'smallserial', integer: 'serial', bigint: 'bigserial' };

/** Names of the left schema inside a type or an expression, as they are in the right one. */
function moved(text: string, from: string, to: string): string {
  if (from === to) return text;
  const name = ident(from).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text.replace(new RegExp(`(^|[^\\w".])${name}\\.`, 'g'), (_, before: string) => `${before}${ident(to)}.`);
}

function columnText(c: ColumnInfo, from: string, to: string): string {
  // Every serial column has a sequence of its own, which is no difference.
  const value = isSerial(c) ? 'nextval(…)' : c.default === null ? '' : moved(c.default, from, to);
  return `${moved(c.type, from, to)}${c.nullable ? '' : ' not null'}${value ? ` default ${value}` : ''}`;
}

function keyText(key: KeyInfo, from: string, to: string): string {
  const target = key.references;
  if (!target) return key.definition;
  const schema = target.schema === from ? to : target.schema;
  return key.definition.replace(REFERENCES, () => `REFERENCES ${qualified(schema, target.table)}(`);
}

/** An index without its own name and that of its table. */
const indexText = (i: IndexInfo, from: string, to: string): string =>
  moved(i.definition.replace(INDEX_ON, (_, unique?: string) => `${unique ?? ''}using`).replace(/^UNIQUE /, 'unique '), from, to);

const ownIndexes = (t: TableInfo): IndexInfo[] =>
  t.indexes.filter((i) => !i.primary && !(t.keys ?? []).some((k) => k.name === i.name));
const otherKeys = (t: TableInfo): KeyInfo[] => (t.keys ?? []).filter((k) => k.type !== 'primary');

/** What is only on one side, by text; names are left out since PostgreSQL makes most of them up. */
function onlyIn<T>(items: T[], others: T[], text: (x: T) => string, otherText: (x: T) => string): T[] {
  const left = others.map(otherText);
  return items.filter((x) => {
    const i = left.indexOf(text(x));
    if (i >= 0) left.splice(i, 1);
    return i < 0;
  });
}

/** The steps of a script, in the order that keeps each of them possible. */
interface Steps {
  dropForeign: string[];
  drop: string[];
  change: string[];
  add: string[];
  addForeign: string[];
}
const noSteps = (): Steps => ({ dropForeign: [], drop: [], change: [], add: [], addForeign: [] });
function joined(s: Steps): string {
  const all = [...s.dropForeign, ...s.drop, ...s.change, ...s.add, ...s.addForeign];
  return all.length > 0 ? ['begin;', ...all, 'commit;'].join('\n') : '';
}

function keySteps(steps: Steps, keys: KeyInfo[], named: boolean, table: string, from: string, to: string): void {
  for (const k of keys) {
    const sql = `alter table ${table} add ${named ? `constraint ${ident(k.name)} ` : ''}${keyText(k, from, to)};`;
    (k.type === 'foreign' ? steps.addForeign : steps.add).push(sql);
  }
}

function indexSteps(steps: Steps, indexes: IndexInfo[], named: boolean, table: string, from: string, to: string): void {
  for (const i of indexes) {
    const sql = i.definition.replace(
      INDEX_ON,
      (_, unique: string | undefined, name: string) => `create ${unique ? 'unique ' : ''}index ${named ? `${name} ` : ''}on ${table} using`,
    );
    steps.add.push(`${moved(sql, from, to)};`);
  }
}

function newColumn(c: ColumnDraft, info: ColumnInfo): ColumnDraft {
  const serial = isSerial(info) ? SERIAL[info.type] : undefined;
  return { ...c, original: undefined, ...(serial ? { type: serial, default: '', notNull: false } : {}) };
}

function compareInto(steps: Steps, left: TableSide, right: TableSide): Difference[] {
  const from = left.schema;
  const to = right.schema;
  const target = qualified(to, right.table.name);
  const named = left.table.name === right.table.name;
  const differences: Difference[] = [];
  const add = (kind: Difference['kind'], name: string, l: string | null, r: string | null) =>
    differences.push({ table: right.table.name, kind, name, left: l, right: r });

  const before = new Map(right.table.columns.map((c) => [c.name, c]));
  const after = draftOf(to, right.table);
  after.keyOrder = left.table.primaryKey;
  after.columns = draftOf(from, left.table).columns.map((c, i) => {
    const info = left.table.columns[i];
    const old = before.get(c.name);
    const draft = { ...c, type: moved(c.type, from, to), default: moved(c.default, from, to) };
    if (!old) return newColumn(draft, info);
    // A sequence belongs to its table, so a default that takes from one stays.
    return isSerial(info) ? { ...draft, default: isSerial(old) ? (old.default ?? '') : '' } : draft;
  });
  for (const c of left.table.columns) {
    const old = before.get(c.name);
    const text = columnText(c, from, to);
    if (!old) add('column', c.name, text, null);
    else if (columnText(old, to, to) !== text) add('column', c.name, text, columnText(old, to, to));
  }
  for (const c of right.table.columns) {
    if (!left.table.columns.some((l) => l.name === c.name)) add('column', c.name, null, columnText(c, to, to));
  }
  const pk = (t: TableInfo) => (t.primaryKey.length > 0 ? t.primaryKey.join(', ') : null);
  if (pk(left.table) !== pk(right.table)) add('key', 'primary key', pk(left.table), pk(right.table));

  const leftKey = (k: KeyInfo) => keyText(k, from, to);
  const rightKey = (k: KeyInfo) => keyText(k, to, to);
  const newKeys = onlyIn(otherKeys(left.table), otherKeys(right.table), leftKey, rightKey);
  const oldKeys = onlyIn(otherKeys(right.table), otherKeys(left.table), rightKey, leftKey);
  newKeys.forEach((k) => add('key', k.name, leftKey(k), null));
  oldKeys.forEach((k) => add('key', k.name, null, rightKey(k)));
  const leftIndex = (i: IndexInfo) => indexText(i, from, to);
  const rightIndex = (i: IndexInfo) => indexText(i, to, to);
  const newIndexes = onlyIn(ownIndexes(left.table), ownIndexes(right.table), leftIndex, rightIndex);
  const oldIndexes = onlyIn(ownIndexes(right.table), ownIndexes(left.table), rightIndex, leftIndex);
  newIndexes.forEach((i) => add('index', i.name, leftIndex(i), null));
  oldIndexes.forEach((i) => add('index', i.name, null, rightIndex(i)));

  for (const k of oldKeys) {
    (k.type === 'foreign' ? steps.dropForeign : steps.drop).push(`alter table ${target} drop constraint ${ident(k.name)};`);
  }
  for (const i of oldIndexes) steps.drop.push(`drop index ${qualified(to, i.name)};`);
  const change = alterTableSql(right.table, after);
  if (change) steps.change.push(change);
  indexSteps(steps, newIndexes, named, target, from, to);
  keySteps(steps, newKeys, named, target, from, to);
  return differences;
}

export function compareTables(left: TableSide, right: TableSide): StructureComparison {
  const steps = noSteps();
  const differences = compareInto(steps, left, right);
  return { differences, script: joined(steps) };
}

/** Tables whose definitions could not be read because they are locked: a script from them would be wrong. */
export function lockedTables(...sides: { schema: string; tables: TableInfo[] }[]): string[] {
  const names = sides.flatMap((s) => s.tables.filter((t) => t.kind === 'table' && t.locked).map((t) => `${s.schema}.${t.name}`));
  return [...new Set(names)];
}

const columnCount = (t: TableInfo): string => `${t.columns.length} ${t.columns.length === 1 ? 'column' : 'columns'}`;

/** Compares the tables of two schemas by name. */
export function compareSchemas(left: SchemaInfo, right: SchemaInfo): StructureComparison {
  const steps = noSteps();
  const differences: Difference[] = [];
  const tables = (s: SchemaInfo) => s.tables.filter((t) => t.kind === 'table');
  const other = new Map(tables(right).map((t) => [t.name, t]));
  for (const table of tables(left)) {
    const match = other.get(table.name);
    if (match) {
      differences.push(...compareInto(steps, { schema: left.name, table }, { schema: right.name, table: match }));
      continue;
    }
    differences.push({ table: table.name, kind: 'table', name: table.name, left: columnCount(table), right: null });
    const target = qualified(right.name, table.name);
    const draft = draftOf(right.name, table);
    draft.columns = draft.columns.map((c, i) =>
      newColumn({ ...c, type: moved(c.type, left.name, right.name), default: moved(c.default, left.name, right.name) }, table.columns[i]),
    );
    steps.change.push(createTableSql(draft));
    indexSteps(steps, ownIndexes(table), true, target, left.name, right.name);
    keySteps(steps, otherKeys(table), true, target, left.name, right.name);
  }
  for (const table of tables(right)) {
    if (left.tables.some((t) => t.kind === 'table' && t.name === table.name)) continue;
    differences.push({ table: table.name, kind: 'table', name: table.name, left: null, right: columnCount(table) });
    // Its keys go first: tables that go away may point to each other.
    for (const k of otherKeys(table)) {
      if (k.type === 'foreign') steps.dropForeign.push(`alter table ${qualified(right.name, table.name)} drop constraint ${ident(k.name)};`);
    }
    steps.drop.push(`drop table ${qualified(right.name, table.name)};`);
  }
  return { differences, script: joined(steps) };
}
