/** Reads the sheets of an Excel file (.xlsx) as rows of texts, as an import needs them. */

export interface XlsxSheet {
  name: string;
  /** Rows without any value are left out; null is an empty cell. */
  rows: (string | null)[][];
}

/** An Excel file is a zip. Returns its parts by name, read when asked for. */
function openZip(bytes: Uint8Array): (name: string) => Promise<string | null> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('This is not an Excel file (.xlsx), or it is damaged.');
  const utf8 = new TextDecoder();
  const entries = new Map<string, { method: number; size: number; at: number }>();
  let at = view.getUint32(end + 16, true);
  for (let n = view.getUint16(end + 10, true); n > 0; n--) {
    const nameLength = view.getUint16(at + 28, true);
    entries.set(utf8.decode(bytes.subarray(at + 46, at + 46 + nameLength)).replace(/^\//, ''), {
      method: view.getUint16(at + 10, true),
      size: view.getUint32(at + 20, true),
      at: view.getUint32(at + 42, true),
    });
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return async (name) => {
    const entry = entries.get(name);
    if (!entry) return null;
    const from = entry.at + 30 + view.getUint16(entry.at + 26, true) + view.getUint16(entry.at + 28, true);
    const data = bytes.slice(from, from + entry.size);
    if (entry.method === 0) return utf8.decode(data);
    const inflated = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Response(inflated).text();
  };
}

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

const unescapeXml = (s: string) =>
  s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex?: string, dec?: string, name?: string) =>
    hex ? String.fromCodePoint(parseInt(hex, 16)) : dec ? String.fromCodePoint(Number(dec)) : (ENTITIES[name!] ?? all),
  );

/** The attributes of a tag, without the prefixes of their names. */
function attributes(tag: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const [, name, a, b] of tag.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    found[name.replace(/^.*:/, '')] = unescapeXml(a ?? b);
  }
  return found;
}

/** All elements of a name: their attributes and what is inside. They must not hold one of the same name. */
function* elements(xml: string, name: string): Generator<{ attrs: Record<string, string>; inner: string }> {
  const re = new RegExp(`<((?:\\w+:)?${name})(\\s(?:[^>"']|"[^"]*"|'[^']*')*?)?(?:/>|>([\\s\\S]*?)</\\1\\s*>)`, 'g');
  for (const m of xml.matchAll(re)) yield { attrs: attributes(m[2] ?? ''), inner: m[3] ?? '' };
}

/** The text of a cell: its parts put together, without the reading aids of Asian scripts. */
function textIn(xml: string): string {
  let text = '';
  for (const { inner } of elements(xml.replace(/<(\w+:)?rPh[\s>][\s\S]*?<\/(\w+:)?rPh>/g, ''), 't')) text += unescapeXml(inner);
  return text.replace(/_x([0-9a-f]{4})_/gi, (_all, code: string) => String.fromCharCode(parseInt(code, 16)));
}

type DateKind = 'date' | 'datetime' | 'time' | null;

/** Whether a number format shows a date, a date with its time, or only a time of day. */
function dateKind(id: number, code: string | undefined): DateKind {
  if (code === undefined) {
    if (id >= 14 && id <= 17) return 'date';
    if (id === 22) return 'datetime';
    return (id >= 18 && id <= 21) || (id >= 45 && id <= 47) ? 'time' : null;
  }
  // Without quoted text, escaped characters, colors and conditions; [h] counts hours.
  const plain = code.replace(/"[^"]*"|\\.|_.|\*./g, '').replace(/\[(h+|m+|s+)\]/gi, '$1').replace(/\[[^\]]*\]/g, '').split(';')[0];
  if (/general/i.test(plain)) return null;
  if (/[yd]/i.test(plain)) return /h/i.test(plain) ? 'datetime' : 'date';
  if (/[hs]/i.test(plain)) return 'time';
  return /m/i.test(plain) ? 'date' : null;
}

const two = (n: number) => String(n).padStart(2, '0');

function dateText(serial: number, kind: NonNullable<DateKind>, from1904: boolean): string {
  let days = Math.floor(serial);
  let micros = Math.round((serial - days) * 86_400e6);
  // Excel writes 15 digits, a little beside the second that was typed.
  const seconds = Math.round(micros / 1e6);
  if (Math.abs(micros - seconds * 1e6) <= 10) micros = seconds * 1e6;
  if (micros >= 86_400e6) {
    days++;
    micros -= 86_400e6;
  }
  const s = Math.floor(micros / 1e6);
  const rest = micros % 1e6;
  const fraction = rest ? `.${String(rest).padStart(6, '0').replace(/0+$/, '')}` : '';
  if (kind === 'time') return `${two(days * 24 + Math.floor(s / 3600))}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}${fraction}`;
  // Excel counts a 29 February 1900 that never was; the days before it are one off.
  const day = new Date(Date.UTC(1899, 11, 30) + (days + (from1904 ? 1462 : days < 60 ? 1 : 0)) * 86_400_000).toISOString().slice(0, 10);
  return micros === 0 && kind === 'date' ? day : `${day} ${two(Math.floor(s / 3600))}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}${fraction}`;
}

/** Excel shows and keeps 15 digits; the file may hold the 17 of 0.1 + 0.2. */
function numberText(raw: string): string {
  const n = Number(raw);
  if (!Number.isFinite(n)) return raw;
  return /^-?\d+$/.test(raw) ? raw : String(Number(n.toPrecision(15)));
}

/** The place of a cell's column: 0 for A, 26 for AA. */
function columnOf(ref: string): number {
  let n = 0;
  for (const ch of ref) {
    const code = ch.charCodeAt(0) - 64;
    if (code < 1 || code > 26) break;
    n = n * 26 + code;
  }
  return n - 1;
}

export async function readXlsx(bytes: Uint8Array): Promise<XlsxSheet[]> {
  // The older format, and a file with a password.
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) {
    throw new Error('This file has a password or is in the old Excel format (.xls). Save it as .xlsx without a password.');
  }
  const read = openZip(bytes);
  const workbook = await read('xl/workbook.xml');
  if (workbook === null) throw new Error('This is not an Excel file (.xlsx).');

  const targets = new Map<string, string>();
  for (const { attrs } of elements((await read('xl/_rels/workbook.xml.rels')) ?? '', 'Relationship')) {
    targets.set(attrs.Id, attrs.Target.startsWith('/') ? attrs.Target.slice(1) : `xl/${attrs.Target}`);
  }
  const shared: string[] = [];
  for (const { inner } of elements((await read('xl/sharedStrings.xml')) ?? '', 'si')) shared.push(textIn(inner));

  const styles = (await read('xl/styles.xml')) ?? '';
  const codes = new Map<number, string>();
  for (const { inner } of elements(styles, 'numFmts')) {
    for (const { attrs } of elements(inner, 'numFmt')) codes.set(Number(attrs.numFmtId), attrs.formatCode);
  }
  const kinds: DateKind[] = [];
  for (const { inner } of elements(styles, 'cellXfs')) {
    for (const { attrs } of elements(inner, 'xf')) kinds.push(dateKind(Number(attrs.numFmtId), codes.get(Number(attrs.numFmtId))));
  }
  const from1904 = /^(1|true)$/.test([...elements(workbook, 'workbookPr')][0]?.attrs.date1904 ?? '');

  const cellText = (attrs: Record<string, string>, inner: string): string | null => {
    if (attrs.t === 'inlineStr') return textIn(inner);
    const value = /<(?:\w+:)?v(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?v>/.exec(inner)?.[1];
    if (value === undefined) return null;
    if (attrs.t === 's') return shared[Number(value)] ?? null;
    if (attrs.t === 'str') return unescapeXml(value);
    if (attrs.t === 'b') return value === '1' ? 'true' : 'false';
    if (attrs.t === 'e') return null; // #N/A and the like
    if (attrs.t === 'd') return value;
    const kind = kinds[Number(attrs.s ?? 0)];
    return kind && Number(value) >= 0 ? dateText(Number(value), kind, from1904) : numberText(value);
  };

  const sheets: XlsxSheet[] = [];
  for (const { attrs } of elements(workbook, 'sheet')) {
    const xml = await read(targets.get(attrs.id) ?? '');
    if (xml === null) continue; // a sheet that is only a chart
    const rows: XlsxSheet['rows'] = [];
    for (const { inner } of elements(xml, 'row')) {
      const row: (string | null)[] = [];
      let any = false;
      for (const cell of elements(inner, 'c')) {
        const at = cell.attrs.r ? columnOf(cell.attrs.r) : row.length;
        while (row.length < at) row.push(null);
        const text = cellText(cell.attrs, cell.inner);
        any ||= text !== null;
        row[at] = text;
      }
      if (any) rows.push(row);
    }
    sheets.push({ name: attrs.name, rows });
  }
  return sheets;
}
