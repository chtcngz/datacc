import type { SchemaInfo, TableInfo } from './types';

/** Tables as boxes and their foreign keys as lines, with a place for each. */
export const ROW_HEIGHT = 20;
export const HEAD_HEIGHT = 28;
const LAYER_GAP = 90;
const BOX_GAP = 26;
/** A layer taller than this goes on in a second column. */
const MAX_COLUMN = 1600;
const CHAR_WIDTH = 7.3;

export interface DiagramColumn {
  name: string;
  type: string;
  nullable: boolean;
  primary: boolean;
  foreign: boolean;
}

export interface DiagramTable {
  id: string;
  schema: string;
  table: TableInfo;
  columns: DiagramColumn[];
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DiagramLink {
  name: string;
  /** The table with the key, and the one it points to. */
  from: string;
  to: string;
  fromColumns: string[];
  toColumns: string[];
}

export interface Diagram {
  tables: DiagramTable[];
  links: DiagramLink[];
  width: number;
  height: number;
}

export const tableId = (schema: string, table: string): string => JSON.stringify([schema, table]);

export interface DiagramScope {
  schema: string;
  /** Without a table the diagram has the whole schema. */
  table?: string;
  /** How many keys away from the table others may be. */
  distance?: number;
  keysOnly?: boolean;
}

/** The diagram of a schema, or of a table and those around it. Tables of other schemas come in only through keys. */
export function buildDiagram(schemas: SchemaInfo[], scope: DiagramScope): Diagram {
  const all = new Map<string, { schema: string; table: TableInfo }>();
  for (const s of schemas) {
    for (const t of s.tables) if (t.kind === 'table') all.set(tableId(s.name, t.name), { schema: s.name, table: t });
  }
  const links: DiagramLink[] = [];
  for (const [from, { table }] of all) {
    for (const key of table.keys ?? []) {
      if (!key.references) continue;
      const to = tableId(key.references.schema, key.references.table);
      if (all.has(to)) links.push({ name: key.name, from, to, fromColumns: key.columns, toColumns: key.references.columns });
    }
  }

  const shown = new Set<string>();
  if (scope.table !== undefined) {
    shown.add(tableId(scope.schema, scope.table));
    for (let i = 0; i < (scope.distance ?? 1); i++) {
      const edge = links.filter((l) => shown.has(l.from) !== shown.has(l.to));
      edge.forEach((l) => shown.add(l.from).add(l.to));
    }
  } else {
    for (const [id, t] of all) if (t.schema === scope.schema) shown.add(id);
    for (const l of links) if (all.get(l.from)?.schema === scope.schema) shown.add(l.to);
  }

  const inside = links.filter((l) => shown.has(l.from) && shown.has(l.to));
  const tables = [...shown].flatMap((id) => {
    const found = all.get(id);
    return found ? [box(id, found.schema, found.table, scope)] : [];
  });
  return layOut(tables, inside);
}

function box(id: string, schema: string, table: TableInfo, scope: DiagramScope): DiagramTable {
  const foreign = new Set((table.keys ?? []).filter((k) => k.type === 'foreign').flatMap((k) => k.columns));
  const columns = table.columns
    .map((c) => ({ name: c.name, type: c.type, nullable: c.nullable, primary: c.isPrimaryKey, foreign: foreign.has(c.name) }))
    .filter((c) => !scope.keysOnly || c.primary || c.foreign);
  const title = schema === scope.schema ? table.name : `${schema}.${table.name}`;
  const longest = Math.max(title.length + 3, ...columns.map((c) => c.name.length + shortType(c.type).length + 5));
  return {
    id, schema, table, columns, x: 0, y: 0,
    width: Math.min(360, Math.max(140, Math.round(longest * CHAR_WIDTH) + 16)),
    height: HEAD_HEIGHT + columns.length * ROW_HEIGHT + (columns.length > 0 ? 4 : 0),
  };
}

export const shortType = (type: string): string =>
  type
    .replace('timestamp with time zone', 'timestamptz')
    .replace('timestamp without time zone', 'timestamp')
    .replace('character varying', 'varchar');

/**
 * Referenced tables stand left of those that point to them, in layers. Each group of tied tables is laid
 * out on its own; tables without keys fill the space below.
 */
export function layOut(tables: DiagramTable[], links: DiagramLink[]): Diagram {
  const byId = new Map(tables.map((t) => [t.id, { ...t }]));
  const parents = new Map<string, string[]>(tables.map((t) => [t.id, []]));
  const near = new Map<string, string[]>(tables.map((t) => [t.id, []]));
  for (const l of links) {
    if (l.from === l.to) continue;
    parents.get(l.from)?.push(l.to);
    near.get(l.from)?.push(l.to);
    near.get(l.to)?.push(l.from);
  }

  const depth = new Map<string, number>();
  const open = new Set<string>();
  const depthOf = (id: string): number => {
    const known = depth.get(id);
    if (known !== undefined) return known;
    open.add(id);
    let d = 0;
    // A key back to a table that is still being placed closes a circle and is left out.
    for (const p of parents.get(id) ?? []) if (!open.has(p)) d = Math.max(d, depthOf(p) + 1);
    open.delete(id);
    depth.set(id, d);
    return d;
  };

  const groups: string[][] = [];
  const seen = new Set<string>();
  for (const { id } of tables) {
    if (seen.has(id)) continue;
    const group: string[] = [];
    const queue = [id];
    seen.add(id);
    for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
      group.push(next);
      for (const n of near.get(next) ?? []) {
        if (seen.has(n)) continue;
        seen.add(n);
        queue.push(n);
      }
    }
    groups.push(group);
  }

  let top = 0;
  let width = 0;
  const tied = groups.filter((g) => g.length > 1).sort((a, b) => b.length - a.length);
  for (const group of tied) {
    const layers: string[][] = [];
    for (const id of group) (layers[depthOf(id)] ??= []).push(id);
    // A table left out of a circle can leave a layer empty.
    const size = placeLayers(layers.filter((l) => l?.length), near, byId, top);
    width = Math.max(width, size.width);
    top += size.height + BOX_GAP * 2;
  }

  // The rest goes in rows, about as wide as what is above.
  const rowWidth = Math.max(width, 1100);
  let x = 0;
  let rowHeight = 0;
  for (const [id] of groups.filter((g) => g.length === 1).sort(([a], [b]) => a.localeCompare(b))) {
    const t = byId.get(id)!;
    if (x > 0 && x + t.width > rowWidth) {
      top += rowHeight + BOX_GAP;
      x = 0;
      rowHeight = 0;
    }
    t.x = x;
    t.y = top;
    x += t.width + BOX_GAP;
    width = Math.max(width, x - BOX_GAP);
    rowHeight = Math.max(rowHeight, t.height);
  }
  const placed = [...byId.values()];
  return { tables: placed, links, width, height: Math.max(0, ...placed.map((t) => t.y + t.height)) };
}

function placeLayers(
  layers: string[][],
  near: Map<string, string[]>,
  byId: Map<string, DiagramTable>,
  top: number,
): { width: number; height: number } {
  // Ordering each layer by the middle of its neighbours takes out most crossings.
  for (let round = 0; round < 6; round++) {
    const at = new Map(layers.flatMap((l) => l.map((id, i): [string, number] => [id, i / l.length])));
    for (const layer of round % 2 ? [...layers].reverse() : layers) {
      const middle = (id: string) => {
        const around = near.get(id) ?? [];
        return around.length > 0 ? around.reduce((sum, n) => sum + (at.get(n) ?? 0), 0) / around.length : 0;
      };
      const wanted = new Map(layer.map((id) => [id, middle(id)]));
      layer.sort((a, b) => wanted.get(a)! - wanted.get(b)! || a.localeCompare(b));
      layer.forEach((id, i) => at.set(id, i / layer.length));
    }
  }

  const columns: string[][] = [];
  const newLayer: boolean[] = [];
  for (const layer of layers) {
    let column: string[] = [];
    let height = 0;
    let first = true;
    for (const id of layer) {
      const h = byId.get(id)!.height + BOX_GAP;
      if (column.length > 0 && height + h > MAX_COLUMN) {
        columns.push(column);
        newLayer.push(first);
        first = false;
        column = [];
        height = 0;
      }
      column.push(id);
      height += h;
    }
    columns.push(column);
    newLayer.push(first);
  }
  const heights = columns.map((c) => c.reduce((sum, id) => sum + byId.get(id)!.height + BOX_GAP, -BOX_GAP));
  const height = Math.max(...heights);
  let x = 0;
  columns.forEach((column, i) => {
    if (i > 0) x += newLayer[i] ? LAYER_GAP : BOX_GAP;
    let y = top + (height - heights[i]) / 2;
    for (const id of column) {
      const t = byId.get(id)!;
      t.x = x;
      t.y = Math.round(y);
      y += t.height + BOX_GAP;
    }
    x += Math.max(...column.map((id) => byId.get(id)!.width));
  });
  return { width: x, height };
}

/** The line of a key: from its first column to the column it points to, on the sides that face each other. */
export function linkPath(link: DiagramLink, tables: Map<string, DiagramTable>): string {
  const from = tables.get(link.from);
  const to = tables.get(link.to);
  if (!from || !to) return '';
  const y1 = from.y + columnY(from, link.fromColumns[0]);
  const y2 = to.y + columnY(to, link.toColumns[0]);
  if (from.id === to.id || overlap(from, to)) {
    const x1 = from.x + from.width;
    const x2 = to.x + to.width;
    const out = Math.max(x1, x2) + 34;
    return `M${x1},${y1} C${out},${y1} ${out},${y2} ${x2},${y2}`;
  }
  const leftwards = to.x < from.x;
  const x1 = leftwards ? from.x : from.x + from.width;
  const x2 = leftwards ? to.x + to.width : to.x;
  const bend = Math.max(30, Math.abs(x2 - x1) / 2) * (leftwards ? -1 : 1);
  return `M${x1},${y1} C${x1 + bend},${y1} ${x2 - bend},${y2} ${x2},${y2}`;
}

const overlap = (a: DiagramTable, b: DiagramTable): boolean => a.x < b.x + b.width && b.x < a.x + a.width;

function columnY(t: DiagramTable, column: string | undefined): number {
  const i = t.columns.findIndex((c) => c.name === column);
  return i < 0 ? HEAD_HEIGHT / 2 : HEAD_HEIGHT + i * ROW_HEIGHT + ROW_HEIGHT / 2;
}

export interface Area {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** A key's line may leave the area between its two tables by this much. */
const LINE_MARGIN = 40;

const touches = (a: Area, b: Area): boolean => a.left <= b.right && b.left <= a.right && a.top <= b.bottom && b.top <= a.bottom;

const areaOf = (t: DiagramTable): Area => ({ left: t.x, top: t.y, right: t.x + t.width, bottom: t.y + t.height });

/** The tables and keys that show in a part of the diagram: thousands at once would freeze the page. */
export function inArea(
  tables: ReadonlyMap<string, DiagramTable>,
  links: DiagramLink[],
  area: Area,
): { tables: DiagramTable[]; links: DiagramLink[] } {
  return {
    tables: [...tables.values()].filter((t) => touches(areaOf(t), area)),
    links: links.filter((l) => {
      const from = tables.get(l.from);
      const to = tables.get(l.to);
      if (!from || !to) return false;
      const a = areaOf(from);
      const b = areaOf(to);
      return touches(
        {
          left: Math.min(a.left, b.left) - LINE_MARGIN,
          top: Math.min(a.top, b.top) - LINE_MARGIN,
          right: Math.max(a.right, b.right) + LINE_MARGIN,
          bottom: Math.max(a.bottom, b.bottom) + LINE_MARGIN,
        },
        area,
      );
    }),
  };
}

/** Whether column names are worth drawing: not when they are too small to read and too many to draw. */
export const showsColumns = (tables: DiagramTable[], zoom: number): boolean =>
  zoom >= 0.5 || tables.reduce((sum, t) => sum + t.columns.length, 0) <= 2500;
