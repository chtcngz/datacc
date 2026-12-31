// What the API client reads out of an answer: cookies, a filter over JSON, tables, bytes. No browser needed here.

export interface HttpCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: string;
  httpOnly: boolean;
  secure: boolean;
  sameSite: string;
}

/** The cookies an answer sets. What it does not say about domain and path comes from the address. */
export function cookiesOf(headers: { name: string; value: string }[], address: string): HttpCookie[] {
  let host = '';
  let folder = '/';
  try {
    const url = new URL(address);
    host = url.hostname;
    folder = url.pathname.replace(/\/[^/]*$/, '') || '/';
  } catch {
    // Without an address only what the answer says.
  }
  return headers
    .filter((h) => h.name.toLowerCase() === 'set-cookie')
    .map((h) => {
      const [pair, ...rest] = h.value.split(';').map((p) => p.trim());
      const at = pair.indexOf('=');
      const said = new Map(
        rest.map((p) => {
          const eq = p.indexOf('=');
          return [(eq < 0 ? p : p.slice(0, eq)).trim().toLowerCase(), eq < 0 ? '' : p.slice(eq + 1).trim()];
        }),
      );
      const age = said.get('max-age');
      return {
        name: at < 0 ? '' : pair.slice(0, at).trim(),
        value: at < 0 ? pair : pair.slice(at + 1).trim(),
        domain: said.get('domain')?.replace(/^\./, '') || host,
        path: said.get('path')?.startsWith('/') ? said.get('path')! : folder,
        expires: age !== undefined ? `in ${age} s` : (said.get('expires') ?? 'Session'),
        httpOnly: said.has('httponly'),
        secure: said.has('secure'),
        sameSite: said.get('samesite') ?? '',
      };
    });
}

/** A value as JsonView.parse gives it: `raw` is the value as it was written, or "{" or "[" with its `kids`. */
export interface JsonNode {
  key: string | null;
  raw: string;
  kids: JsonNode[] | null;
}

type Step =
  | { kind: 'name'; name: string }
  | { kind: 'all' }
  | { kind: 'at'; index: number }
  | { kind: 'slice'; from?: number; to?: number }
  | { kind: 'where'; path: string[]; op: string; value: string };
interface DeepStep {
  deep: boolean;
  step: Step;
}

const plain = (raw: string): string => (raw[0] === '"' ? (JSON.parse(raw) as string) : raw);

/** The steps of a path such as $.items[*].sku, $..id or $.items[?(@.price > 50)]; or what is wrong with it. */
function readPath(path: string): DeepStep[] | string {
  let rest = path.trim();
  if (rest.startsWith('$')) rest = rest.slice(1);
  else if (rest && !/^[.[]/.test(rest)) rest = `.${rest}`;
  const steps: DeepStep[] = [];
  while (rest) {
    let m: RegExpExecArray | null;
    let step: Step;
    const deep = rest.startsWith('..');
    const body = deep ? rest.slice(2) : rest;
    if ((m = (deep ? /^\*/ : /^\.\*/).exec(body)) || (m = /^\[\s*\*\s*\]/.exec(body))) step = { kind: 'all' };
    else if ((m = (deep ? /^([^\s.[\]*?()'"]+)/ : /^\.([^\s.[\]*?()'"]+)/).exec(body))) step = { kind: 'name', name: m[1] };
    else if ((m = /^\[\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)")\s*\]/.exec(body))) step = { kind: 'name', name: (m[1] ?? m[2]).replace(/\\(.)/g, '$1') };
    else if ((m = /^\[\s*(-?\d+)\s*\]/.exec(body))) step = { kind: 'at', index: Number(m[1]) };
    else if ((m = /^\[\s*(-?\d+)?\s*:\s*(-?\d+)?\s*\]/.exec(body))) step = { kind: 'slice', from: m[1] ? Number(m[1]) : undefined, to: m[2] ? Number(m[2]) : undefined };
    else if ((m = /^\[\s*\?\s*\(?\s*@((?:\.[\w$-]+)*)\s*(?:(==|!=|<=|>=|<|>)\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|-?[\d.eE+-]+|true|false|null)\s*)?\)?\s*\]/.exec(body)))
      step = { kind: 'where', path: m[1].split('.').filter(Boolean), op: m[2] ?? '', value: m[3]?.replace(/^'([\s\S]*)'$/, (_, t: string) => JSON.stringify(t.replace(/\\(.)/g, '$1'))) ?? '' };
    else return `Not understood from here on: ${rest}`;
    steps.push({ deep, step });
    rest = body.slice(m[0].length);
  }
  return steps;
}

const child = (node: JsonNode | undefined, name: string) => (node?.raw === '{' ? node.kids?.find((k) => k.key !== null && plain(k.key) === name) : undefined);

function holds(node: JsonNode, step: Extract<Step, { kind: 'where' }>): boolean {
  const found = step.path.reduce<JsonNode | undefined>(child, node);
  if (!step.op) return Boolean(found);
  if (!found || found.kids) return step.op === '!=';
  const [a, b] = [found.raw, step.value];
  const number = /^-?\d/;
  if (number.test(a) && number.test(b)) {
    const [x, y] = [Number(a), Number(b)];
    if (step.op === '==') return x === y;
    if (step.op === '!=') return x !== y;
    return step.op === '<' ? x < y : step.op === '>' ? x > y : step.op === '<=' ? x <= y : x >= y;
  }
  const same = (a[0] === '"') === (b[0] === '"') && plain(a) === plain(b);
  if (step.op === '==') return same;
  if (step.op === '!=') return !same;
  if (a[0] !== '"' || b[0] !== '"') return false;
  const [x, y] = [plain(a), plain(b)];
  return step.op === '<' ? x < y : step.op === '>' ? x > y : step.op === '<=' ? x <= y : x >= y;
}

/** What a path finds, values as they were written; or what is wrong with the path. */
export function findPath(root: JsonNode, path: string): JsonNode[] | string {
  const steps = readPath(path);
  if (typeof steps === 'string') return steps;
  let found = [root];
  for (const { deep, step } of steps) {
    const from: JsonNode[] = [];
    const walk = (n: JsonNode) => {
      from.push(n);
      n.kids?.forEach(walk);
    };
    if (deep) found.forEach(walk);
    else from.push(...found);
    const next: JsonNode[] = [];
    for (const n of from) {
      const kids = n.kids ?? [];
      const list = n.raw === '[' ? kids : [];
      const place = (i: number) => (i < 0 ? Math.max(0, list.length + i) : i);
      if (step.kind === 'name') next.push(...[child(n, step.name)].filter((k) => k !== undefined));
      else if (step.kind === 'all') for (const k of kids) next.push(k);
      else if (step.kind === 'at') next.push(...list.slice(step.index, step.index === -1 ? undefined : step.index + 1));
      else if (step.kind === 'slice') for (const k of list.slice(place(step.from ?? 0), step.to === undefined ? undefined : place(step.to))) next.push(k);
      else for (const k of kids) if (holds(k, step)) next.push(k);
    }
    found = next;
  }
  return found;
}

export interface JsonTable {
  columns: string[];
  rows: string[][];
  /** How many there are, also those that are not in `rows`. */
  count: number;
}

const flat = (n: JsonNode): string => (n.kids ? (n.raw === '{' ? `{${n.kids.map((k) => `${k.key}: ${flat(k)}`).join(', ')}}` : `[${n.kids.map(flat).join(', ')}]`) : plain(n.raw));

/** JSON as a table: a list has a row for each of its values, an object one for each name. */
export function jsonTable(root: JsonNode, max = 500): JsonTable | null {
  // An answer such as {"items": [...], "total": 3} is about its list.
  const lists = root.raw === '{' ? (root.kids ?? []).filter((k) => k.raw === '[' && k.kids?.some((x) => x.raw === '{')) : [];
  const node = lists.length === 1 && !root.kids?.some((k) => k.raw === '{') ? lists[0] : root;
  const kids = node.kids;
  if (!kids?.length) return null;
  const shown = kids.slice(0, max);
  if (node.raw === '{') return { columns: ['Name', 'Value'], rows: shown.map((k) => [plain(k.key ?? ''), flat(k)]), count: kids.length };
  if (!shown.every((k) => k.raw === '{')) return { columns: ['Value'], rows: shown.map((k) => [flat(k)]), count: kids.length };
  const columns = [...new Set(shown.flatMap((k) => (k.kids ?? []).map((x) => plain(x.key ?? ''))))];
  return {
    columns,
    rows: shown.map((k) => {
      const at = new Map((k.kids ?? []).map((x) => [plain(x.key ?? ''), x]));
      return columns.map((c) => (at.has(c) ? flat(at.get(c)!) : ''));
    }),
    count: kids.length,
  };
}

/** Bytes as "offset  hex  text", 16 on a line. */
export function hexText(bytes: Uint8Array): string {
  const lines: string[] = [];
  for (let at = 0; at < bytes.length; at += 16) {
    const part = [...bytes.subarray(at, at + 16)];
    const hex = part.map((b) => b.toString(16).padStart(2, '0')).join(' ');
    lines.push(`${at.toString(16).padStart(8, '0')}  ${hex.padEnd(47)}  ${part.map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : '.')).join('')}`);
  }
  return lines.join('\n');
}

/** Where a text is found, whatever its case; not more than `max` places. */
export function findAll(text: string, wanted: string, max = 1000): number[] {
  const found: number[] = [];
  if (!wanted) return found;
  // Case is told by a pattern: lower case of some letters is longer than they are.
  const pattern = new RegExp(wanted.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
  for (const m of text.matchAll(pattern)) {
    found.push(m.index);
    if (found.length >= max) break;
  }
  return found;
}
