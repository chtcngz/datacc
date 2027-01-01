// The API client's requests: how they are written, sent and exchanged with curl. No browser needed here.

export interface HttpFile {
  name: string;
  type: string;
  /** base64; '' once the page was loaded again, which files do not survive. */
  data: string;
}

export interface HttpRow {
  on: boolean;
  key: string;
  value: string;
  file?: HttpFile;
  /** Of an environment: shown as dots, and never leaves datacc with an export. */
  secret?: boolean;
  /** What the row is for. Never sent. */
  note?: string;
  /** Of a param written in the address: its text there, which is sent as it is. Gone once the row is changed. */
  raw?: string;
}

export const AUTH_TYPES = ['none', 'bearer', 'basic', 'key'] as const;
export const BODY_TYPES = ['none', 'json', 'text', 'form', 'multipart', 'file', 'graphql'] as const;
/** What a text body is, with the type it is sent as. */
export const TEXT_KINDS = { text: 'text/plain; charset=utf-8', xml: 'application/xml', html: 'text/html; charset=utf-8', javascript: 'application/javascript' } as const;
export type TextKind = keyof typeof TEXT_KINDS;
export const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const;

export interface HttpAuth {
  type: (typeof AUTH_TYPES)[number];
  token: string;
  user: string;
  password: string;
  keyName: string;
  keyValue: string;
  keyIn: 'header' | 'query';
}

export interface HttpDraft {
  id: string;
  name: string;
  /** The folders it is in, in its collection: "Orders / Old". */
  folder?: string;
  method: string;
  /** Without what is after its "?": that is in the params. See addressOf. */
  url: string;
  params: HttpRow[];
  /** Values for the {names} in the address. */
  path?: HttpRow[];
  headers: HttpRow[];
  auth: HttpAuth;
  bodyType: (typeof BODY_TYPES)[number];
  text: string;
  /** Of a text body; none: plain text. */
  textKind?: TextKind;
  /** Of a GraphQL body, whose query is the text: JSON. */
  variables?: string;
  form: HttpRow[];
  file?: HttpFile;
  timeoutSec: number;
  noRedirects: boolean;
  skipVerify: boolean;
  /** Made from a service's document: what it is there, and a sign of how it was then. See httpService.ts. */
  made?: { key: string; print: string };
}

/** POST /api/http/send */
export interface HttpPayload {
  method: string;
  url: string;
  headers: { name: string; value: string }[];
  text?: string;
  data?: string;
  parts?: { name: string; value?: string; file?: string; type?: string; data?: string }[];
  timeoutMs: number;
  noRedirects: boolean;
  skipVerify: boolean;
}

export interface HttpAnswer {
  status: number;
  statusText: string;
  proto: string;
  url: string;
  redirects: number;
  headers: { name: string; value: string }[];
  text: string;
  data: string;
  size: number;
  cut?: 'size' | 'time' | 'connection';
  durationMs: number;
}

export const NO_AUTH: HttpAuth = { type: 'none', token: '', user: '', password: '', keyName: '', keyValue: '', keyIn: 'header' };

let count = 0;
export const newId = (): string => `${Date.now().toString(36)}-${(count++).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

export function newDraft(patch: Partial<HttpDraft> = {}): HttpDraft {
  return {
    id: newId(),
    name: '',
    method: 'GET',
    url: '',
    params: [],
    headers: [],
    auth: NO_AUTH,
    bodyType: 'none',
    text: '',
    form: [],
    timeoutSec: 30,
    noRedirects: false,
    skipVerify: false,
    ...patch,
  };
}

export const draftTitle = (d: HttpDraft): string => d.name || addressOf(d).replace(/^https?:\/\//i, '') || 'New request';

export type Variables = Record<string, string>;

/** Puts the values of an environment in place of {{name}}. What has none stays, and is told in `missing`. */
export function fillIn(text: string, vars: Variables, missing?: Set<string>): string {
  return text.replace(/\{\{\s*([^{}\s]+)\s*\}\}/g, (all, name: string) => {
    if (name === '$guid') return crypto.randomUUID();
    if (name === '$timestamp') return String(Math.floor(Date.now() / 1000));
    if (Object.hasOwn(vars, name)) return vars[name];
    missing?.add(name);
    return all;
  });
}

/** A value as it stands in an address, with {{names}} left readable. */
const inAddress = (text: string): string =>
  text.split(/(\{\{[^{}]*\}\})/).map((part, i) => (i % 2 ? part : part.replace(/[%&#+=?\s]/g, (c) => encodeURIComponent(c)))).join('');
const segment = (r: HttpRow): string => r.raw ?? `${inAddress(r.key)}=${inAddress(r.value)}`;
const inQuery = (r: HttpRow): boolean => r.on && (r.raw !== undefined || r.key.trim() !== '');

const cutHash = (url: string): [string, string] => {
  const at = url.indexOf('#');
  return at < 0 ? [url, ''] : [url.slice(0, at), url.slice(at)];
};

/** The whole address, with the params that are on. */
export function addressOf(d: Pick<HttpDraft, 'url' | 'params'>): string {
  const query = d.params.filter(inQuery).map(segment).join('&');
  if (!query) return d.url;
  const [url, hash] = cutHash(d.url);
  return url + (url.includes('?') ? (/[?&]$/.test(url) ? '' : '&') : '?') + query + hash;
}

const PATH_NAME = /(?<!\{)\{([^{}/?#]+)\}(?!\})/g;

/** The rows for the {names} in an address: those it has, and an empty one for each other. */
export function pathRows(d: Pick<HttpDraft, 'url' | 'path'>): HttpRow[] {
  const names = new Set([...cutHash(d.url)[0].split('?')[0].matchAll(PATH_NAME)].map((m) => m[1]));
  return [...names].map((key) => d.path?.find((r) => r.key === key) ?? { on: true, key, value: '' });
}

const decoded = (text: string): string => {
  try {
    return decodeURIComponent(text.replace(/\+/g, ' '));
  } catch {
    return text;
  }
};

/** An address that was typed, as the address and its params. Rows that are off, and descriptions, stay. */
export function readAddress(address: string, had: HttpRow[]): Pick<HttpDraft, 'url' | 'params'> {
  const [whole, hash] = cutHash(address);
  const at = whole.indexOf('?');
  const query = at < 0 ? '' : whole.slice(at + 1);
  // A "?" with nothing after it stays where it was typed.
  const url = (query ? whole.slice(0, at) : whole) + hash;
  const written = query ? query.split('&') : [];
  const shown = had.filter(inQuery);
  const left = [...shown];
  const rows = written.map((raw, i): HttpRow => {
    const same = left.findIndex((r) => segment(r) === raw);
    if (same >= 0) return left.splice(same, 1)[0];
    const eq = raw.indexOf('=');
    const key = decoded(eq < 0 ? raw : raw.slice(0, eq));
    const note = (written.length === shown.length ? shown[i] : shown.find((r) => r.key === key))?.note;
    return { on: true, key, value: eq < 0 ? '' : decoded(raw.slice(eq + 1)), raw, ...(note ? { note } : {}) };
  });
  const params: HttpRow[] = [];
  for (const r of had) {
    if (!inQuery(r)) params.push(r);
    else if (rows.length) params.push(rows.shift()!);
  }
  return { url, params: [...params, ...rows] };
}

/** A request whose address may still have its params in it, in the form of this program. */
export function tidyDraft(d: HttpDraft): HttpDraft {
  const { url, params } = readAddress(d.url, []);
  return params.length ? { ...d, url, params: [...params, ...d.params] } : d;
}

/** Rows as text to edit in one go: "name: value", with // before a row that is off. */
export const rowsToText = (rows: HttpRow[]): string => rows.map((r) => `${r.on ? '' : '// '}${r.key}: ${r.value.replace(/\r?\n/g, ' ')}`).join('\n');

/** The rows of such a text. What it cannot say (descriptions, files, secrets) stays with the row of that name. */
export function textToRows(text: string, had: HttpRow[]): HttpRow[] {
  const left = [...had];
  return text.split(/\r?\n/).flatMap((line) => {
    const m = /^\s*(\/\/)?\s*([^:]*?)\s*(?::[ \t]?(.*))?$/.exec(line);
    if (!m || (!m[2] && !m[3])) return [];
    const at = left.findIndex((r) => r.key === m[2]);
    const old = at < 0 ? undefined : left.splice(at, 1)[0];
    const value = m[3] ?? '';
    const same = old?.value.replace(/\r?\n/g, ' ') === value;
    if (old && same) return [{ ...old, on: !m[1] }];
    const { raw: _, file: __, ...rest } = old ?? { on: true, key: m[2], value };
    return [{ ...rest, on: !m[1], value }];
  });
}

const base64 = (text: string): string => {
  let raw = '';
  for (const byte of new TextEncoder().encode(text)) raw += String.fromCharCode(byte);
  return btoa(raw);
};

/** The request to send with an environment's values, or what is wrong with it. */
export function buildRequest(d: HttpDraft, vars: Variables): { payload: HttpPayload; missing: string[] } | string {
  const missing = new Set<string>();
  const fill = (text: string) => fillIn(text, vars, missing);
  const rows = (list: HttpRow[]) => list.filter((r) => r.on && r.key.trim()).map((r) => ({ ...r, key: fill(r.key.trim()), value: fill(r.value) }));

  const inPath = pathRows(d);
  const empty = inPath.find((r) => !r.value.trim());
  if (empty) return `Give ${empty.key} a value under Params: it is part of the address.`;
  const given = new Map(inPath.map((r) => [r.key, encodeURIComponent(fill(r.value))]));
  const [before, ...after] = d.url.trim().split(/(?=[?#])/);
  // In this order: a value that looks like a {name} stays what it is.
  let address = before.split(/((?<!\{)\{[^{}/?#]+\}(?!\}))/).map((part, i) => (i % 2 ? given.get(part.slice(1, -1)) ?? part : fill(part))).join('') + fill(after.join(''));
  if (!address) return 'Enter an address.';
  // What was typed in the address is sent as it is, a row of the table with its signs escaped.
  const query = d.params.filter(inQuery).map((r) => (r.raw !== undefined ? fill(r.raw) : `${encodeURIComponent(fill(r.key.trim()))}=${encodeURIComponent(fill(r.value))}`));
  if (d.auth.type === 'key' && d.auth.keyIn === 'query' && d.auth.keyName.trim()) {
    query.push(`${encodeURIComponent(fill(d.auth.keyName.trim()))}=${encodeURIComponent(fill(d.auth.keyValue))}`);
  }
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(address)) address = `http://${address}`;
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return `This is not a valid address: ${address}`;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'Only http and https addresses can be asked.';
  if (query.length) url.search += (url.search ? '&' : '?') + query.join('&');
  url.hash = '';

  const headers = rows(d.headers).map((h) => ({ name: h.key, value: h.value }));
  const has = (name: string) => headers.some((h) => h.name.toLowerCase() === name);
  const bad = headers.find((h) => /[^!#$%&'*+.^_`|~0-9a-zA-Z-]/.test(h.name) || /[\r\n\0]/.test(h.value));
  if (bad) return `The header ${bad.name} has a character that is not allowed in it.`;
  if (d.auth.type === 'bearer') headers.push({ name: 'Authorization', value: `Bearer ${fill(d.auth.token.trim())}` });
  if (d.auth.type === 'basic') headers.push({ name: 'Authorization', value: `Basic ${base64(`${fill(d.auth.user)}:${fill(d.auth.password)}`)}` });
  if (d.auth.type === 'key' && d.auth.keyIn === 'header' && d.auth.keyName.trim()) {
    headers.push({ name: fill(d.auth.keyName.trim()), value: fill(d.auth.keyValue) });
  }

  const payload: HttpPayload = {
    method: d.method.trim().toUpperCase() || 'GET',
    url: url.href,
    headers,
    timeoutMs: Math.round(Math.min(300, Math.max(1, d.timeoutSec || 30)) * 1000),
    noRedirects: d.noRedirects,
    skipVerify: d.skipVerify,
  };
  const typed = (type: string) => {
    if (!has('content-type')) headers.push({ name: 'Content-Type', value: type });
  };
  const gone = (f?: HttpFile) => (f?.name ? `Choose the file ${f.name} again: files are not kept over a reload.` : 'Choose a file.');
  switch (d.bodyType) {
    case 'json':
    case 'text':
      payload.text = fill(d.text);
      typed(d.bodyType === 'json' ? 'application/json' : TEXT_KINDS[d.textKind ?? 'text']);
      break;
    case 'graphql': {
      if (!d.text.trim()) return 'Write a GraphQL query under Body.';
      let variables: string | null = '';
      if (d.variables?.trim()) {
        variables = prettyJson(fill(d.variables));
        if (!variables?.startsWith('{')) return 'The GraphQL variables are not a JSON object.';
      }
      // Put together as text: JSON.parse would round large numbers.
      payload.text = `{"query":${JSON.stringify(fill(d.text))}${variables ? `,"variables":${variables}` : ''}}`;
      typed('application/json');
      break;
    }
    case 'form':
      payload.text = new URLSearchParams(rows(d.form).map((r) => [r.key, r.value])).toString();
      typed('application/x-www-form-urlencoded');
      break;
    case 'multipart': {
      const form = rows(d.form);
      const lost = form.find((r) => r.file && !r.file.data);
      if (lost) return gone(lost.file);
      if (!form.length) return 'The form has no field.';
      payload.parts = form.map((r) => (r.file ? { name: r.key, file: r.file.name, type: r.file.type, data: r.file.data } : { name: r.key, value: r.value }));
      break;
    }
    case 'file':
      if (!d.file?.data) return gone(d.file);
      payload.data = d.file.data;
      typed(d.file.type || 'application/octet-stream');
      break;
  }
  return { payload, missing: [...missing] };
}

const quote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

/** The same request for a shell. */
export function toCurl(p: HttpPayload): string {
  const out = [`curl ${p.method === 'HEAD' ? '--head' : `-X ${p.method}`} ${quote(p.url)}`];
  for (const h of p.headers) out.push(`-H ${quote(h.value ? `${h.name}: ${h.value}` : `${h.name};`)}`);
  if (p.text !== undefined) out.push(`--data-raw ${quote(p.text)}`);
  if (p.data !== undefined) out.push(`--data-binary ${quote('@FILE')}`);
  for (const part of p.parts ?? []) {
    out.push(part.file ? `-F ${quote(`${part.name}=@${part.file}`)}` : `--form-string ${quote(`${part.name}=${part.value ?? ''}`)}`);
  }
  if (!p.noRedirects) out.push('-L');
  if (p.skipVerify) out.push('-k');
  return out.join(' \\\n  ');
}

/** The words of a shell command, as bash reads them; null where a quote is not closed. */
function shellWords(text: string): string[] | null {
  const words: string[] = [];
  let word: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "'" || (c === '$' && text[i + 1] === "'")) {
      const escapes = c === '$';
      let j = i + (escapes ? 2 : 1);
      let part = '';
      for (; j < text.length && text[j] !== "'"; j++) {
        if (!escapes || text[j] !== '\\') {
          part += text[j];
          continue;
        }
        j++;
        const code = /^(?:u([0-9a-fA-F]{1,4})|x([0-9a-fA-F]{1,2}))/.exec(text.slice(j, j + 5));
        if (code) {
          part += String.fromCharCode(Number.parseInt(code[1] ?? code[2], 16));
          j += code[0].length - 1;
        } else part += ({ n: '\n', r: '\r', t: '\t' } as Record<string, string>)[text[j]] ?? text[j];
      }
      if (j >= text.length) return null;
      word = (word ?? '') + part;
      i = j;
    } else if (c === '"') {
      let j = i + 1;
      let part = '';
      for (; j < text.length && text[j] !== '"'; j++) {
        if (text[j] === '\\' && '"\\$`\n'.includes(text[j + 1])) {
          j++;
          if (text[j] !== '\n') part += text[j];
        } else part += text[j];
      }
      if (j >= text.length) return null;
      word = (word ?? '') + part;
      i = j;
    } else if (c === '\\') {
      if (text[i + 1] === '\r' && text[i + 2] === '\n') i += 2;
      else if (text[i + 1] === '\n') i++;
      else word = (word ?? '') + (text[++i] ?? '');
    } else if (/\s/.test(c)) {
      if (word !== null) words.push(word);
      word = null;
    } else word = (word ?? '') + c;
  }
  if (word !== null) words.push(word);
  return words;
}

const SHORT: Record<string, string> = {
  X: 'request', H: 'header', d: 'data', F: 'form', u: 'user', A: 'user-agent', e: 'referer', b: 'cookie', k: 'insecure', L: 'location',
  G: 'get', I: 'head', m: 'max-time', o: 'output', w: 'write-out', x: 'proxy', c: 'cookie-jar', E: 'cert', T: 'upload-file',
};
const TAKES_VALUE = new Set([
  'request', 'header', 'data', 'data-raw', 'data-ascii', 'data-binary', 'data-urlencode', 'json', 'form', 'form-string', 'user', 'user-agent',
  'referer', 'cookie', 'url', 'max-time', 'output', 'write-out', 'proxy', 'cookie-jar', 'cert', 'key', 'cacert', 'upload-file', 'connect-timeout',
  'retry', 'resolve', 'oauth2-bearer',
]);

/** A pasted curl command as a request, with what could not be taken over; or what is wrong with it. */
export function fromCurl(text: string): { draft: HttpDraft; notes: string[] } | string {
  const words = shellWords(text.trim());
  if (!words) return 'A quote is not closed in this command.';
  if (!/^curl(\.exe)?$/i.test(words[0] ?? '')) return 'This is not a curl command.';
  const d = newDraft({ noRedirects: true });
  const notes: string[] = [];
  const data: string[] = [];
  let method = '';
  let asQuery = false;
  let kind = '';
  const row = (pair: string): HttpRow => {
    const at = pair.indexOf('=');
    return { on: true, key: at < 0 ? pair : pair.slice(0, at), value: at < 0 ? '' : pair.slice(at + 1) };
  };
  const header = (key: string, value: string) => d.headers.push({ on: true, key, value });

  const take = (name: string, value: string) => {
    switch (name) {
      case 'request': method = value; break;
      case 'url': d.url = value; break;
      case 'header': {
        const at = value.search(/[:;]/);
        if (at > 0) header(value.slice(0, at).trim(), value.slice(at + 1).trim());
        break;
      }
      case 'json':
      case 'data':
      case 'data-ascii':
      case 'data-binary':
        if (value.startsWith('@')) {
          notes.push(`The body is the file ${value.slice(1)}: choose it under Body.`);
          d.bodyType = 'file';
          d.file = { name: value.slice(1), type: '', data: '' };
          break;
        }
        data.push(value);
        if (name === 'json') kind = 'application/json';
        break;
      case 'data-raw': data.push(value); break;
      case 'data-urlencode': {
        const at = value.indexOf('=');
        data.push(at < 0 ? encodeURIComponent(value) : `${at ? `${value.slice(0, at)}=` : ''}${encodeURIComponent(value.slice(at + 1))}`);
        break;
      }
      case 'form':
      case 'form-string': {
        const r = row(value);
        d.bodyType = 'multipart';
        if (name === 'form' && r.value.startsWith('@')) {
          const [file, ...more] = r.value.slice(1).split(';');
          r.file = { name: file.split(/[\\/]/).pop() ?? file, type: more.find((m) => m.startsWith('type='))?.slice(5) ?? '', data: '' };
          r.value = '';
          notes.push(`Choose the file ${file} under Body.`);
        }
        d.form.push(r);
        break;
      }
      case 'user': {
        const at = value.indexOf(':');
        d.auth = { ...NO_AUTH, type: 'basic', user: at < 0 ? value : value.slice(0, at), password: at < 0 ? '' : value.slice(at + 1) };
        break;
      }
      case 'oauth2-bearer': d.auth = { ...NO_AUTH, type: 'bearer', token: value }; break;
      case 'user-agent': header('User-Agent', value); break;
      case 'referer': header('Referer', value); break;
      case 'cookie':
        if (value.includes('=')) header('Cookie', value);
        else notes.push(`Cookies from the file ${value} were left out.`);
        break;
      case 'max-time': d.timeoutSec = Number(value) || d.timeoutSec; break;
      case 'insecure': d.skipVerify = true; break;
      case 'location': d.noRedirects = false; break;
      case 'get': asQuery = true; break;
      case 'head': method ||= 'HEAD'; break;
      case 'proxy':
      case 'cert':
      case 'key':
      case 'cacert':
      case 'upload-file':
      case 'resolve':
        notes.push(`--${name} was left out.`);
    }
  };
  for (let i = 1; i < words.length; i++) {
    const w = words[i];
    if (w.startsWith('--')) {
      const name = w.slice(2);
      take(name, TAKES_VALUE.has(name) ? (words[++i] ?? '') : '');
    } else if (w.startsWith('-') && w.length > 1) {
      for (let j = 1; j < w.length; j++) {
        const name = SHORT[w[j]] ?? '';
        if (!TAKES_VALUE.has(name)) {
          take(name, '');
          continue;
        }
        take(name, w.slice(j + 1) || (words[++i] ?? ''));
        break;
      }
    } else d.url = w;
  }
  if (!d.url) return 'The command has no address.';
  if (data.length) {
    const body = data.join('&');
    const type = kind || d.headers.find((h) => h.key.toLowerCase() === 'content-type')?.value || '';
    if (asQuery) d.url += (d.url.includes('?') ? '&' : '?') + body;
    else if (/json/i.test(type) || (!type && /^\s*[[{]/.test(body) && isJson(body))) Object.assign(d, { bodyType: 'json', text: body });
    else {
      d.bodyType = 'text';
      d.text = body;
      if (!type) header('Content-Type', 'application/x-www-form-urlencoded');
    }
    if (kind) header('Accept', kind);
  }
  d.method = (method || (d.bodyType === 'none' ? 'GET' : 'POST')).toUpperCase();
  return { draft: d, notes };
}

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * JSON with a line for each value; null if it is none. The values stay as they were written: going through
 * JSON.parse would round large numbers.
 */
export function prettyJson(text: string): string | null {
  if (!isJson(text)) return null;
  let out = '';
  let depth = 0;
  const line = () => `\n${'  '.repeat(depth)}`;
  const tokens = text.match(/"(?:[^"\\]|\\.)*"|[{}[\],:]|[^\s{}[\],:"]+/g) ?? [];
  tokens.forEach((token, i) => {
    if (token === '{' || token === '[') {
      depth++;
      out += token;
      if (tokens[i + 1] !== '}' && tokens[i + 1] !== ']') out += line();
    } else if (token === '}' || token === ']') {
      depth--;
      out += (tokens[i - 1] === '{' || tokens[i - 1] === '[' ? '' : line()) + token;
    } else if (token === ',') out += token + line();
    else out += token === ':' ? ': ' : token;
  });
  return out;
}

export type JsonPart = { kind: '' | 'key' | 'string' | 'number' | 'word'; text: string };

/** Formatted JSON in parts to color. */
export function jsonParts(pretty: string): JsonPart[] {
  const parts: JsonPart[] = [];
  let at = 0;
  for (const m of pretty.matchAll(/("(?:[^"\\]|\\.)*")(?=(:)?)|-?\d[\d.eE+-]*|\b(?:true|false|null)\b/g)) {
    if (m.index > at) parts.push({ kind: '', text: pretty.slice(at, m.index) });
    parts.push({ kind: m[1] ? (m[2] ? 'key' : 'string') : /^[tfn]/.test(m[0]) ? 'word' : 'number', text: m[0] });
    at = m.index + m[0].length;
  }
  if (at < pretty.length) parts.push({ kind: '', text: pretty.slice(at) });
  return parts;
}

export function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return bytes < 1 << 20 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / (1 << 20)).toFixed(1)} MB`;
}
