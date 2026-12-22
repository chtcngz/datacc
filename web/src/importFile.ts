/** A cell of the file: null where the file has no value. */
export type ImportCell = string | null | object;

export interface ImportData {
  header: string[];
  rows: ImportCell[][];
}

/** Reads UTF-8 and UTF-16; anything else is taken for Windows' Turkish code page. */
export function decodeText(bytes: Uint8Array): { text: string; encoding: string } {
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  try {
    return { text: new TextDecoder(encoding, { fatal: true }).decode(bytes), encoding };
  } catch {
    return { text: new TextDecoder('windows-1254').decode(bytes), encoding: 'windows-1254' };
  }
}

export const DELIMITERS = [',', ';', '\t', '|'];

/** The delimiter that splits the first lines into the most, equally many fields. */
export function guessDelimiter(text: string): string {
  const head = text.slice(0, 20000);
  let best = { delimiter: ',', score: 1 };
  for (const delimiter of DELIMITERS) {
    const rows = parseCsv(head, delimiter).slice(0, 20);
    const width = rows[0]?.length ?? 0;
    const score = width * (rows.filter((r) => r.length === width).length / Math.max(1, rows.length));
    if (width > 1 && score > best.score) best = { delimiter, score };
  }
  return best.delimiter;
}

/** Splits CSV into fields. An empty field is null, a quoted empty one is an empty text. */
export function parseCsv(text: string, delimiter: string): (string | null)[][] {
  const rows: (string | null)[][] = [];
  let row: (string | null)[] = [];
  let i = 0;
  const len = text.length;
  while (i < len) {
    let value = '';
    const quoted = text[i] === '"';
    if (quoted) {
      i++;
      for (;;) {
        const quote = text.indexOf('"', i);
        const end = quote === -1 ? len : quote;
        value += text.slice(i, end);
        i = end + 1;
        if (text[i] !== '"' || quote === -1) break;
        value += '"';
        i++;
      }
    }
    // The rest of the field, up to the delimiter or the line's end.
    let end = i;
    while (end < len && text[end] !== delimiter && text[end] !== '\n' && text[end] !== '\r') end++;
    value += text.slice(i, end);
    row.push(value === '' && !quoted ? null : value);
    i = end;
    if (text[i] === delimiter && i < len) {
      i++;
      // A delimiter at the very end leaves one more, empty field.
      if (i >= len) row.push(null);
      else if (text[i] !== '\n' && text[i] !== '\r') continue;
      else row.push(null);
    }
    if (text[i] === '\r' && text[i + 1] === '\n') i++;
    i++;
    if (row.length > 1 || row[0] !== null) rows.push(row);
    row = [];
  }
  return rows;
}

/** Whole numbers that JavaScript would round keep their digits, where the browser can. */
type RawJson = { rawJSON?: (text: string) => object; isRawJSON?: (v: unknown) => boolean };
const json = JSON as unknown as RawJson & typeof JSON;

function parseExact(text: string): unknown {
  const revive = (_key: string, value: unknown, context?: { source?: string }) =>
    typeof value === 'number' && context?.source && json.rawJSON && String(value) !== context.source
      ? json.rawJSON(context.source)
      : value;
  return JSON.parse(text, revive as (key: string, value: unknown) => unknown);
}

/** Reads an array of objects, one object, or an object per line. */
export function parseJsonRows(text: string): ImportData {
  let items: unknown;
  try {
    items = parseExact(text);
  } catch (err) {
    const lines = text.split('\n').filter((l) => l.trim());
    if (lines.length < 2) throw err;
    items = lines.map((l) => parseExact(l));
  }
  const list = Array.isArray(items) ? items : [items];
  const columns = new Map<string, number>();
  for (const item of list) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new Error('The JSON must be a list of objects.');
    }
    for (const key of Object.keys(item)) if (!columns.has(key)) columns.set(key, columns.size);
  }
  const header = [...columns.keys()];
  const rows = list.map((item) =>
    header.map((key): ImportCell => {
      const v = (item as Record<string, unknown>)[key];
      if (v === null || v === undefined) return null;
      if (typeof v !== 'object') return String(v);
      return json.isRawJSON?.(v) ? JSON.stringify(v) : v;
    }),
  );
  return { header, rows };
}

/** Takes the first row as the names, or names the columns c1, c2 and so on; names are made unique. */
export function withHeader(rows: (string | null)[][], hasHeader: boolean): ImportData {
  const width = rows.reduce((max, r) => Math.max(max, r.length), 0);
  const used = new Set<string>();
  const header = Array.from({ length: width }, (_, i) => {
    const base = (hasHeader ? rows[0]?.[i]?.trim() : '') || `c${i + 1}`;
    let name = base;
    for (let n = 2; used.has(name); n++) name = `${base}_${n}`;
    used.add(name);
    return name;
  });
  return { header, rows: hasHeader ? rows.slice(1) : rows };
}

const textOf = (cell: ImportCell): string | null =>
  cell === null || typeof cell === 'string' ? cell : JSON.stringify(cell);

const GUESSES: [string, RegExp][] = [
  // Numbers with leading zeros are codes, not amounts.
  ['bigint', /^-?(0|[1-9]\d{0,17})$/],
  ['numeric', /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/],
  ['boolean', /^(true|false|t|f)$/i],
  ['date', /^\d{4}-\d\d-\d\d$/],
  ['timestamp with time zone', /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d(:\d\d(\.\d+)?)? ?(Z|[+-]\d\d(:?\d\d)?)$/],
  ['timestamp', /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d(:\d\d(\.\d+)?)?$/],
  ['uuid', /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i],
];

/** The narrowest type that all the column's values fit; text if there are none. */
export function guessType(rows: ImportCell[][], column: number): string {
  let left = GUESSES;
  let any = false;
  let objects = false;
  for (const row of rows) {
    const cell = row[column] ?? null;
    if (cell === null) continue;
    if (typeof cell === 'object') {
      objects = true;
      continue;
    }
    any = true;
    left = left.filter(([, re]) => re.test(cell));
    if (left.length === 0) return 'text';
  }
  if (objects) return any ? 'text' : 'jsonb';
  return any ? left[0][0] : 'text';
}

/** For each column of the file, the table's column of the same name, however it is written; or null. */
export function matchColumns(header: string[], columns: string[]): (string | null)[] {
  const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const taken = new Set<string>();
  return header.map((h) => {
    const found =
      columns.find((c) => c === h && !taken.has(c)) ?? columns.find((c) => plain(c) === plain(h) && !taken.has(c));
    if (found) taken.add(found);
    return found ?? null;
  });
}

function arrayLiteral(items: unknown[]): string {
  return `{${items
    .map((v) => {
      if (v === null) return 'NULL';
      if (Array.isArray(v)) return arrayLiteral(v);
      const s = typeof v === 'string' ? v : JSON.stringify(v);
      return `"${s.replace(/[\\"]/g, '\\$&')}"`;
    })
    .join(',')}}`;
}

/** A cell as PostgreSQL reads it for a column of the type. */
export function valueFor(cell: ImportCell, type: string): string | null {
  if (cell === null) return null;
  if (type.endsWith('[]')) {
    let value: unknown = cell;
    if (typeof cell === 'string' && cell.startsWith('[')) {
      try {
        value = parseExact(cell);
      } catch {
        return cell;
      }
    }
    if (Array.isArray(value)) return arrayLiteral(value);
  }
  const text = textOf(cell)!;
  // Only texts can be empty.
  return text === '' && !/^(text|character|varchar|char|citext|name|bpchar)/.test(type) ? null : text;
}

/** The rows in the CSV of COPY, in parts for a Blob. */
export function copyCsv(rows: ImportCell[][], picks: { index: number; type: string }[]): string[] {
  const parts: string[] = [];
  let part = '';
  for (const row of rows) {
    part += `${picks
      .map(({ index, type }) => {
        const value = valueFor(row[index] ?? null, type);
        return value === null ? '' : `"${value.replace(/"/g, '""')}"`;
      })
      .join(',')}\n`;
    if (part.length > 1 << 20) {
      parts.push(part);
      part = '';
    }
  }
  if (part) parts.push(part);
  return parts;
}
