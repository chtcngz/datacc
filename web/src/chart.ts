import type { QueryColumn } from './types';

export type ChartType = 'bar' | 'line' | 'scatter';
export type Aggregate = 'none' | 'sum' | 'avg' | 'min' | 'max' | 'count';

export interface ChartSpec {
  type: ChartType;
  /** Indexes in the result's columns. */
  x: number;
  /** One slot for each colour, so that taking a series away does not recolour the others. */
  ys: (number | null)[];
  aggregate: Aggregate;
  /** Makes a series of each value of this column, out of the first Y column. */
  split: number | null;
}

export interface ChartSeries {
  name: string;
  /** Its colour, from 0. */
  slot: number;
  /** One for each point on the X axis; null is a gap. */
  values: (number | null)[];
}

export interface ChartData {
  kind: 'time' | 'number' | 'category';
  /** The label of each point, and for time and numbers its place. */
  labels: string[];
  positions: number[];
  series: ChartSeries[];
  /** What was left out, in words. */
  notes: string[];
}

/** The palette has this many colours that stay apart. */
export const MAX_SERIES = 8;
/** Dots of different series lie next to each other in any pairing, and only three colours allow that. */
export const MAX_SCATTER_SERIES = 3;
export const MAX_BARS = 100;

export const isNumberType = (type: string): boolean => /^(int\d|numeric|decimal|float)/i.test(type);
const isTimeType = (type: string): boolean => /^(date$|timestamp)/i.test(type);

const label = (value: unknown): string =>
  value === null || value === undefined ? 'NULL' : typeof value === 'object' ? JSON.stringify(value) : String(value);

function toNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function toTime(value: unknown): number | null {
  // Browsers read a date alone as UTC, but a time without a zone as local time.
  const text = label(value).replace(' ', 'T');
  const t = Date.parse(/T/.test(text) && !/(Z|[+-]\d\d(:?\d\d)?)$/.test(text) ? `${text}Z` : text);
  return Number.isNaN(t) ? null : t;
}

/** A first guess; null if the result has nothing to draw. */
export function defaultSpec(columns: QueryColumn[]): ChartSpec | null {
  const numbers = columns.flatMap((c, i) => (isNumberType(c.dataType) ? [i] : []));
  if (numbers.length === 0) return null;
  const times = columns.findIndex((c) => isTimeType(c.dataType));
  const words = columns.findIndex((c) => !isNumberType(c.dataType));
  const x = times >= 0 ? times : words >= 0 ? words : 0;
  // An id is a number that says nothing as a height.
  const isId = (i: number) => /(^|_)id$/i.test(columns[i].label ?? columns[i].name);
  const y = numbers.find((i) => i !== x && !isId(i)) ?? numbers.find((i) => i !== x) ?? numbers[0];
  return { type: times >= 0 ? 'line' : 'bar', x, ys: [y], aggregate: 'none', split: null };
}

export function buildChart(columns: QueryColumn[], rows: unknown[][], spec: ChartSpec): ChartData {
  const xType = columns[spec.x].dataType;
  const kind = isTimeType(xType) ? 'time' : isNumberType(xType) && spec.type !== 'bar' ? 'number' : 'category';
  const notes: string[] = [];
  const place = (row: unknown[]) => (kind === 'time' ? toTime(row[spec.x]) : kind === 'number' ? toNumber(row[spec.x]) : 0);

  // Points of the X axis, by value where rows are joined and by row where they are not.
  const points = new Map<string, { label: string; at: number }>();
  const joined = spec.aggregate !== 'none' || spec.split !== null;
  const pointOf = (row: unknown[], i: number) => (joined ? label(row[spec.x]) : String(i));
  const kept: { row: unknown[]; point: string }[] = [];
  let unplaced = 0;
  rows.forEach((row, i) => {
    const at = place(row);
    if (at === null) {
      unplaced++;
      return;
    }
    const point = pointOf(row, i);
    if (!points.has(point)) points.set(point, { label: label(row[spec.x]), at });
    kept.push({ row, point });
  });
  if (unplaced > 0) notes.push(`Rows without a value on the X axis are left out: ${unplaced}.`);

  let order = [...points.keys()];
  if (kind !== 'category') order.sort((a, b) => points.get(a)!.at - points.get(b)!.at);
  if (spec.type === 'bar' && order.length > MAX_BARS) {
    notes.push(`The first ${MAX_BARS} of ${order.length} bars are shown.`);
    order = order.slice(0, MAX_BARS);
  }
  const index = new Map(order.map((p, i) => [p, i]));

  const most = spec.type === 'scatter' ? MAX_SCATTER_SERIES : MAX_SERIES;
  const ys = spec.ys.flatMap((column, slot) => (column === null ? [] : [{ column, slot }]));
  let wanted: { name: string; slot: number; column: number; only?: string }[];
  if (spec.split !== null && ys.length > 0) {
    const split = spec.split;
    const names = [...new Set(kept.map(({ row }) => label(row[split])))];
    if (names.length > most) notes.push(`The first ${most} of ${names.length} series are shown.`);
    wanted = names.slice(0, most).map((name, slot) => ({ name, slot, column: ys[0].column, only: name }));
  } else {
    if (ys.length > most) notes.push(`The first ${most} of ${ys.length} series are shown.`);
    wanted = ys.slice(0, most).map(({ column, slot }) => ({
      name: columns[column].label ?? columns[column].name,
      slot: spec.type === 'scatter' ? slot % MAX_SCATTER_SERIES : slot,
      column,
    }));
    // A slot above the third can meet another one there.
    if (spec.type === 'scatter' && new Set(wanted.map((w) => w.slot)).size < wanted.length) {
      wanted = wanted.map((w, slot) => ({ ...w, slot }));
    }
  }

  let joinedByAccident = 0;
  const series = wanted.map(({ name, slot, column, only }): ChartSeries => {
    const groups: number[][] = order.map(() => []);
    for (const { row, point } of kept) {
      const i = index.get(point);
      if (i === undefined || (only !== undefined && label(row[spec.split!]) !== only)) continue;
      if (spec.aggregate === 'count') {
        if (row[column] !== null && row[column] !== undefined) groups[i].push(1);
        continue;
      }
      const n = toNumber(row[column]);
      if (n !== null) groups[i].push(n);
    }
    if (spec.aggregate === 'none') joinedByAccident += groups.filter((g) => g.length > 1).length;
    return { name, slot, values: groups.map((g) => reduce(g, spec.aggregate)) };
  });
  if (joinedByAccident > 0) notes.push(`Points with several rows show the last one: ${joinedByAccident}. Choose a sum or average to join them.`);
  return { kind, labels: order.map((p) => points.get(p)!.label), positions: order.map((p) => points.get(p)!.at), series, notes };
}

function reduce(values: number[], how: Aggregate): number | null {
  if (how === 'count') return values.length;
  if (values.length === 0) return null;
  switch (how) {
    case 'none':
      return values[values.length - 1];
    case 'min':
      return values.reduce((a, b) => Math.min(a, b));
    case 'max':
      return values.reduce((a, b) => Math.max(a, b));
    default: {
      const sum = values.reduce((a, b) => a + b, 0);
      return how === 'avg' ? sum / values.length : sum;
    }
  }
}

/** Round steps that cover the range, about `count` of them. */
export function niceTicks(min: number, max: number, count = 5): number[] {
  if (min === max) {
    const pad = Math.abs(min) || 1;
    return niceTicks(min - pad / 2, max + pad / 2, count);
  }
  const raw = (max - min) / count;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= raw) ?? raw;
  const ticks: number[] = [];
  const first = Math.floor(min / step + 1e-9);
  for (let i = first; ; i++) {
    // 12 digits take away the tail of 0.1 + 0.2.
    ticks.push(Number((i * step).toPrecision(12)));
    if (i * step >= max - step * 1e-9) return ticks;
  }
}

const MINUTE = 60000;
const DAY = 24 * 60 * MINUTE;
const TIME_STEPS = [1000, 5000, 15000, 30000, 1, 5, 15, 30, 60, 180, 360, 720].map((s, i) => (i < 4 ? s : s * MINUTE));
const DAY_STEPS = [1, 2, 7, 14];
const MONTH_STEPS = [1, 3, 6, 12, 24, 60, 120, 240, 600, 1200];

/** Times on whole hours, days, months or years, in UTC, inside the range. */
export function timeTicks(min: number, max: number, count = 6): { at: number; label: string }[] {
  if (min === max) return [{ at: min, label: new Date(min).toISOString().slice(0, 16).replace('T', ' ') }];
  const raw = (max - min) / count;
  const iso = (t: number) => new Date(t).toISOString();
  const step = [...TIME_STEPS, ...DAY_STEPS.map((d) => d * DAY)].find((s) => s >= raw);
  if (step !== undefined) {
    const out: { at: number; label: string }[] = [];
    const oneDay = Math.floor(min / DAY) === Math.floor(max / DAY);
    for (let t = Math.ceil(min / step) * step; t <= max; t += step) {
      const text = iso(t);
      out.push({ at: t, label: step >= DAY ? text.slice(0, 10) : `${oneDay ? '' : `${text.slice(5, 10)} `}${text.slice(11, step < MINUTE ? 19 : 16)}` });
    }
    return out;
  }
  const months = MONTH_STEPS.find((m) => m * 30.44 * DAY >= raw) ?? MONTH_STEPS[MONTH_STEPS.length - 1];
  const start = new Date(min);
  const out: { at: number; label: string }[] = [];
  let month = Math.ceil((start.getUTCFullYear() * 12 + start.getUTCMonth()) / months) * months;
  for (; ; month += months) {
    const t = Date.UTC(Math.floor(month / 12), month % 12, 1);
    if (t > max) return out;
    if (t >= min) out.push({ at: t, label: months >= 12 ? iso(t).slice(0, 4) : iso(t).slice(0, 7) });
  }
}

/** Numbers of an axis in one style: in full below 10,000, else as 20K or 3.5M. */
export function axisNumbers(ticks: number[]): string[] {
  const top = Math.max(...ticks.map(Math.abs));
  if (top < 10000) return ticks.map((t) => t.toLocaleString('en-US', { maximumFractionDigits: 10 }));
  const [unit, mark] = top >= 1e12 ? [1e12, 'T'] : top >= 1e9 ? [1e9, 'B'] : top >= 1e6 ? [1e6, 'M'] : [1e3, 'K'];
  return ticks.map((t) => (t === 0 ? '0' : `${(t / unit).toLocaleString('en-US', { maximumFractionDigits: 3 })}${mark}`));
}
