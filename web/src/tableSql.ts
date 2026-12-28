import type { TableInfo } from './types';

export interface ColumnDraft {
  /** The column this row changes; absent on a new one. */
  original?: string;
  name: string;
  type: string;
  notNull: boolean;
  /** An SQL expression; '' is no default. */
  default: string;
  primaryKey: boolean;
}

export interface TableDraft {
  schema: string;
  name: string;
  columns: ColumnDraft[];
  /** The primary key's columns by original name, in its order; others go behind them. */
  keyOrder?: string[];
}

const PLAIN = /^[a-z_][a-z0-9_]*$/;
// Words that cannot name a table or column unquoted.
export const RESERVED = new Set(
  ('all analyse analyze and any array as asc asymmetric both case cast check collate column constraint create ' +
    'current_catalog current_date current_role current_time current_timestamp current_user default deferrable desc ' +
    'distinct do else end except false fetch for foreign from grant group having in initially intersect into lateral ' +
    'leading limit localtime localtimestamp not null offset on only or order placing primary references returning ' +
    'select session_user some symmetric table then to trailing true union unique user using variadic when where window with ' +
    'authorization binary collation concurrently cross current_schema freeze full ilike inner is isnull join left like ' +
    'natural notnull outer overlaps right similar system_user tablesample verbose').split(' '),
);

/** Quotes a name only where PostgreSQL needs it. */
export function ident(name: string): string {
  return PLAIN.test(name) && !RESERVED.has(name) ? name : quoted(name);
}

/** The name in double quotes, needed or not. */
export function quoted(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

export function qualified(schema: string, name: string): string {
  return `${ident(schema)}.${ident(name)}`;
}

export function draftOf(schema: string, table: TableInfo): TableDraft {
  return {
    schema,
    name: table.name,
    keyOrder: table.primaryKey,
    columns: table.columns.map((c) => ({
      original: c.name,
      name: c.name,
      type: c.type,
      notNull: !c.nullable,
      default: c.default ?? '',
      primaryKey: table.primaryKey.includes(c.name),
    })),
  };
}

export function emptyColumn(): ColumnDraft {
  return { name: '', type: 'text', notNull: false, default: '', primaryKey: false };
}

/** What stops the draft from being run; null if nothing does. */
export function draftProblem(draft: TableDraft): string | null {
  if (!draft.name.trim()) return 'The table needs a name.';
  const seen = new Set<string>();
  for (const c of draft.columns) {
    if (!c.name.trim()) return 'Every column needs a name.';
    if (!c.type.trim()) return `Column ${c.name} needs a type.`;
    if (seen.has(c.name.trim())) return `Column ${c.name.trim()} is there twice.`;
    seen.add(c.name.trim());
  }
  return null;
}

function columnSql(c: ColumnDraft): string {
  return [
    ident(c.name.trim()),
    c.type.trim(),
    ...(c.default.trim() ? [`default ${c.default.trim()}`] : []),
    ...(c.notNull && !c.primaryKey ? ['not null'] : []),
  ].join(' ');
}

/** The columns of the primary key, in its order. */
function keyDrafts(draft: TableDraft): ColumnDraft[] {
  const place = (c: ColumnDraft) => {
    const at = draft.keyOrder?.indexOf(c.original ?? c.name) ?? -1;
    return at < 0 ? Infinity : at;
  };
  const keys = draft.columns.filter((c) => c.primaryKey);
  return keys.sort((a, b) => (place(a) === place(b) ? 0 : place(a) - place(b)));
}

const keyColumns = (draft: TableDraft) => keyDrafts(draft).map((c) => ident(c.name.trim()));

export function createTableSql(draft: TableDraft): string {
  const keys = keyColumns(draft);
  const lines = draft.columns.map(columnSql);
  if (keys.length > 0) lines.push(`primary key (${keys.join(', ')})`);
  const body = lines.length > 0 ? `(\n    ${lines.join(',\n    ')}\n)` : '()';
  return `create table ${qualified(draft.schema, draft.name.trim())} ${body};`;
}

/** The statements that turn the table into the draft; '' if they are the same. */
export function alterTableSql(table: TableInfo, draft: TableDraft): string {
  const before = draftOf(draft.schema, table);
  const target = qualified(draft.schema, table.name);
  const out: string[] = [];
  const alter = (change: string) => out.push(`alter table ${target} ${change};`);

  const kept = new Map(draft.columns.filter((c) => c.original).map((c) => [c.original!, c]));
  const oldKey = table.primaryKey;
  const newKey = keyDrafts(draft);
  // A renamed column stays in the key by itself.
  const keyChanged =
    oldKey.length !== newKey.length || newKey.some((c, i) => c.original !== oldKey[i]);
  const constraint = table.keys?.find((k) => k.type === 'primary')?.name;
  if (keyChanged && constraint) alter(`drop constraint ${ident(constraint)}`);

  for (const old of before.columns) if (!kept.has(old.original!)) alter(`drop column ${ident(old.name)}`);

  // Names that swap would clash, so they go through a name of their own.
  const renames = before.columns.flatMap((old) => {
    const to = kept.get(old.original!)?.name.trim();
    return to && to !== old.name ? [{ from: old.name, to }] : [];
  });
  const clash = new Set(renames.map((r) => r.from).filter((name) => renames.some((r) => r.to === name)));
  for (const r of renames) if (clash.has(r.from)) alter(`rename column ${ident(r.from)} to ${ident(`${r.from}__old`)}`);
  for (const r of renames) {
    alter(`rename column ${ident(clash.has(r.from) ? `${r.from}__old` : r.from)} to ${ident(r.to)}`);
  }

  for (const c of draft.columns) {
    const old = before.columns.find((b) => b.original === c.original);
    if (!c.original || !old) {
      alter(`add column ${columnSql(c)}`);
      continue;
    }
    const name = ident(c.name.trim());
    const type = c.type.trim();
    const typeChanged = type !== old.type;
    const defaultChanged = c.default.trim() !== old.default;
    // The old default may not cast to the new type.
    if (old.default && (defaultChanged || typeChanged)) alter(`alter column ${name} drop default`);
    if (typeChanged) alter(`alter column ${name} type ${type} using ${name}::${type}`);
    if (c.default.trim() && (defaultChanged || typeChanged)) {
      alter(`alter column ${name} set default ${c.default.trim()}`);
    }
    if (c.notNull !== old.notNull && !c.primaryKey) alter(`alter column ${name} ${c.notNull ? 'set' : 'drop'} not null`);
  }

  if (keyChanged && newKey.length > 0) alter(`add primary key (${keyColumns(draft).join(', ')})`);
  if (draft.name.trim() !== table.name) alter(`rename to ${ident(draft.name.trim())}`);
  return out.join('\n');
}

/** A database object that can be renamed and dropped. */
export interface ObjectRef {
  kind:
    | 'table' | 'view' | 'materialized view' | 'foreign table' | 'sequence' | 'index' | 'schema' | 'type' | 'domain'
    | 'function' | 'procedure' | 'aggregate' | 'column' | 'constraint' | 'trigger';
  schema: string;
  name: string;
  /** The table of a column, constraint or trigger. */
  table?: string;
  /** Of a function, to tell overloads apart. */
  arguments?: string;
}

function refSql(ref: ObjectRef): string {
  if (ref.kind === 'schema') return ident(ref.name);
  const name = qualified(ref.schema, ref.name);
  // An aggregate without arguments is written with a star.
  if (ref.kind === 'aggregate') return `${name}(${ref.arguments || '*'})`;
  return ref.arguments === undefined ? name : `${name}(${ref.arguments})`;
}

export function renameSql(ref: ObjectRef, to: string): string {
  const name = ident(to.trim());
  if (ref.kind === 'column' || ref.kind === 'constraint') {
    return `alter table ${qualified(ref.schema, ref.table!)} rename ${ref.kind} ${ident(ref.name)} to ${name};`;
  }
  if (ref.kind === 'trigger') {
    return `alter trigger ${ident(ref.name)} on ${qualified(ref.schema, ref.table!)} rename to ${name};`;
  }
  return `alter ${ref.kind} ${refSql(ref)} rename to ${name};`;
}

export function dropSql(ref: ObjectRef, cascade: boolean): string {
  const end = cascade ? ' cascade;' : ';';
  if (ref.kind === 'column' || ref.kind === 'constraint') {
    return `alter table ${qualified(ref.schema, ref.table!)} drop ${ref.kind} ${ident(ref.name)}${end}`;
  }
  if (ref.kind === 'trigger') return `drop trigger ${ident(ref.name)} on ${qualified(ref.schema, ref.table!)}${end}`;
  return `drop ${ref.kind} ${refSql(ref)}${end}`;
}

/** Drops an index without holding up those who write to its table. It cannot run inside a transaction. */
export function dropIndexSql(index: { schema: string; name: string; definition: string }): string {
  const undo = index.definition ? `-- To have it back: ${index.definition.replace(/\s+/g, ' ')};\n` : '';
  return `${undo}drop index concurrently ${qualified(index.schema, index.name)};`;
}
