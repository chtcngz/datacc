// An OpenAPI 3 or Swagger 2 document as requests for the API client: one for each operation, with an example of its body.
import { newDraft, NO_AUTH, type HttpAuth, type HttpDraft, type HttpRow } from './httpRequest.ts';

type Loose = Record<string, unknown>;
const isObject = (v: unknown): v is Loose => typeof v === 'object' && v !== null && !Array.isArray(v);
const list = (v: unknown): Loose[] => (Array.isArray(v) ? v.filter(isObject) : []);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

const VERBS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'];
/** What examples of one document may be made of: schemas that refer to each other can grow without end. */
const MOST_VALUES = 200_000;
const MOST_OF_ONE = 2_000;
const MOST_REQUESTS = 3_000;

export interface ApiRequest {
  /** What the request is in the document: "POST /orders/{id}". */
  key: string;
  draft: HttpDraft;
}
export interface ApiDocument {
  title: string;
  requests: ApiRequest[];
  /** Variables its requests use, with what is known of their values. */
  variables: HttpRow[];
  /** Operations left out. */
  skipped: number;
}

export const isOpenApi = (v: unknown): v is Loose => isObject(v) && isObject(v.paths) && (/^3\./.test(str(v.openapi)) || v.swagger === '2.0');

/** Names of folders and requests: " / " would make a folder more. */
const plain = (name: string): string => name.replace(/\s*[\r\n]+\s*/g, ' ').replace(/\s\/(?=\s)/g, ' -').trim();
const shown = (v: unknown): string => (v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

class Reader {
  root: Loose;
  /** Values still allowed, in all and in the example that is made now. */
  left = MOST_VALUES;
  leftHere = 0;

  constructor(root: Loose) {
    this.root = root;
  }

  /** Follows the reference v is, if it is one. */
  deref(v: unknown): Loose {
    let at = v;
    for (let i = 0; i < 8 && isObject(at) && typeof at.$ref === 'string'; i++) {
      if (!at.$ref.startsWith('#/')) return {};
      let to: unknown = this.root;
      for (const part of at.$ref.slice(2).split('/')) {
        let name = part;
        try {
          name = decodeURIComponent(part);
        } catch {
          // As it is written.
        }
        name = name.replace(/~1/g, '/').replace(/~0/g, '~');
        to = (isObject(to) || Array.isArray(to)) && Object.hasOwn(to, name) ? (to as Loose)[name] : undefined;
      }
      at = to;
    }
    return isObject(at) && typeof at.$ref !== 'string' ? at : {};
  }

  /** A value the schema allows. `inside`: the schemas it is within, so that one in itself ends. */
  example(schema: unknown, inside: Loose[] = []): unknown {
    const s = this.deref(schema);
    if (inside.includes(s) || inside.length > 24 || this.left-- <= 0 || this.leftHere-- <= 0) return undefined;
    if (s.example !== undefined) return s.example;
    if (Array.isArray(s.examples) && s.examples.length) return s.examples[0];
    if (s.default !== undefined && s.default !== null) return s.default;
    if (s.const !== undefined) return s.const;
    if (Array.isArray(s.enum) && s.enum.length) return s.enum.find((e) => e !== null);
    const within = [...inside, s];
    const all = list(s.allOf);
    if (all.length) {
      const { allOf: _, ...own } = s;
      const parts = [...all, ...(isObject(own.properties) ? [own] : [])].map((x) => this.example(x, within));
      const objects = parts.filter(isObject);
      return objects.length ? Object.assign({}, ...objects) : parts.find((p) => p !== undefined);
    }
    const choice = [...list(s.oneOf), ...list(s.anyOf)].find((x) => this.deref(x).type !== 'null');
    if (choice) return this.example(choice, within);
    const type = Array.isArray(s.type) ? s.type.find((t) => t !== 'null') : s.type;
    if (type === 'object' || isObject(s.properties) || isObject(s.additionalProperties)) {
      const out: [string, unknown][] = [];
      for (const [name, property] of Object.entries(isObject(s.properties) ? s.properties : {})) {
        if (this.deref(property).readOnly === true || (isObject(property) && property.readOnly === true)) continue;
        const value = this.example(property, within);
        if (value !== undefined) out.push([name, value]);
      }
      if (!out.length && isObject(s.additionalProperties)) {
        const value = this.example(s.additionalProperties, within);
        if (value !== undefined) out.push(['key', value]);
      }
      return Object.fromEntries(out);
    }
    if (type === 'array' || s.items !== undefined) {
      const value = this.example(s.items, within);
      return value === undefined ? [] : [value];
    }
    switch (type) {
      case 'integer':
      case 'number':
        return typeof s.minimum === 'number' ? s.minimum : 0;
      case 'boolean':
        return true;
      case 'string':
        switch (s.format) {
          // Fixed ones: the same document gives the same request each time.
          case 'date-time': return '2026-01-01T12:00:00Z';
          case 'date': return '2026-01-01';
          case 'time': return '12:00:00';
          case 'uuid': return '00000000-0000-0000-0000-000000000000';
          case 'email': return 'name@example.com';
          case 'uri': return 'https://example.com';
          default: return 'string';
        }
      default:
        return undefined;
    }
  }

  exampleOf(media: Loose): unknown {
    this.leftHere = MOST_OF_ONE;
    if (media.example !== undefined) return media.example;
    const named = isObject(media.examples) ? Object.values(media.examples).map((e) => this.deref(e).value).find((v) => v !== undefined) : undefined;
    return named ?? this.example(media.schema);
  }
}

/** What a field is, for its description: "integer, required. The order's number". */
function noteOf(reader: Reader, schema: unknown, required: boolean, description: unknown): string {
  const s = reader.deref(schema);
  const type = Array.isArray(s.type) ? s.type.find((t) => t !== 'null') : s.type;
  const values = Array.isArray(s.enum) ? s.enum.map(shown).slice(0, 12).join(' | ') : '';
  const kind = [values || str(type), required ? 'required' : ''].filter(Boolean).join(', ');
  return [kind, plain(str(description))].filter(Boolean).join('. ');
}

const isJson = (type: string): boolean => /^(?:application\/json|\*\/\*|application\/\*)|[+/]json\b/i.test(type);

function setBody(d: HttpDraft, reader: Reader, content: Loose): void {
  const types = Object.keys(content);
  const pick = (test: (t: string) => boolean) => types.find(test);
  const type = pick((t) => /^application\/json\b/i.test(t)) ?? pick(isJson) ?? pick((t) => /form/i.test(t)) ?? types[0];
  if (type === undefined) return;
  const media = isObject(content[type]) ? content[type] : {};
  const schema = reader.deref(media.schema);
  if (isJson(type)) {
    const value = reader.exampleOf(media);
    d.bodyType = 'json';
    // An example written as text is that text already.
    d.text = typeof value === 'string' && /^\s*[[{]/.test(value) ? value : value === undefined ? '' : JSON.stringify(value, null, 2);
    if (!/^application\/json\b|\*/i.test(type)) d.headers.push({ on: true, key: 'Content-Type', value: type });
  } else if (/form/i.test(type)) {
    d.bodyType = /multipart/i.test(type) ? 'multipart' : 'form';
    const value = reader.exampleOf(media);
    const required = Array.isArray(schema.required) ? schema.required : [];
    for (const [key, property] of Object.entries(isObject(schema.properties) ? schema.properties : {})) {
      d.form.push(formRow(reader, key, property, required.includes(key), isObject(value) ? value[key] : undefined, d.bodyType === 'multipart'));
    }
  } else if (/^text\/|xml|javascript/i.test(type)) {
    d.bodyType = 'text';
    if (/xml/i.test(type)) d.textKind = 'xml';
    else if (/html/i.test(type)) d.textKind = 'html';
    const value = media.example ?? schema.example;
    d.text = typeof value === 'string' ? value : '';
  } else d.bodyType = 'file';
}

function formRow(reader: Reader, key: string, schema: unknown, required: boolean, value: unknown, files: boolean): HttpRow {
  const s = reader.deref(schema);
  const item = reader.deref(s.items);
  const note = noteOf(reader, schema, required, s.description);
  const file = files && [s, item].some((x) => x.format === 'binary' || x.type === 'file' || str(x.contentMediaType) === 'application/octet-stream');
  return { on: required, key, value: file ? '' : shown(value), ...(file ? { file: { name: 'file', type: '', data: '' } } : {}), ...(note ? { note } : {}) };
}

/** Where the requests go: the server the document names, of which `base` takes the place, not the path. */
function addressOfServer(root: Loose, base: string): string {
  if (root.swagger === '2.0') {
    const path = str(root.basePath).replace(/\/+$/, '');
    const scheme = Array.isArray(root.schemes) && !root.schemes.includes('http') ? 'https' : 'http';
    return (base || (str(root.host) ? `${scheme}://${str(root.host)}` : '')) + path;
  }
  const server = list(root.servers)[0] ?? {};
  const variables = isObject(server.variables) ? server.variables : {};
  const url = str(server.url).replace(/\{([^{}]+)\}/g, (all, name: string) => (isObject(variables[name]) ? shown(variables[name].default) : all)).replace(/\/+$/, '');
  if (!base) return /^https?:\/\//i.test(url) ? url : '';
  return base + url.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, '').replace(/^(?=[^/])/, '/');
}

/** The login an operation asks for, as variables: one value then does for every request. */
function authOf(reader: Reader, root: Loose, operation: Loose): HttpAuth {
  const components = isObject(root.components) ? root.components : {};
  const schemes = isObject(components.securitySchemes) ? components.securitySchemes : isObject(root.securityDefinitions) ? root.securityDefinitions : {};
  const asked = Array.isArray(operation.security) ? operation.security : root.security;
  for (const need of list(asked)) {
    for (const name of Object.keys(need)) {
      const s = reader.deref(schemes[name]);
      const kind = `${str(s.type)} ${str(s.scheme)}`.trim().toLowerCase();
      if (kind === 'http basic' || kind === 'basic') return { ...NO_AUTH, type: 'basic', user: '{{username}}', password: '{{password}}' };
      if (kind === 'http bearer' || kind.startsWith('oauth2') || kind.startsWith('openidconnect')) return { ...NO_AUTH, type: 'bearer', token: '{{token}}' };
      if (kind === 'apikey' && (s.in === 'header' || s.in === 'query')) return { ...NO_AUTH, type: 'key', keyName: str(s.name), keyValue: '{{apiKey}}', keyIn: s.in };
    }
  }
  return NO_AUTH;
}

/** The requests of a document; null if it is none. `base` is where its service is reached, if that is known. */
export function readOpenApi(document: unknown, base = ''): ApiDocument | null {
  if (!isOpenApi(document)) return null;
  const reader = new Reader(document);
  const server = addressOfServer(document, base.replace(/\/+$/, ''));
  const requests: ApiRequest[] = [];
  let skipped = 0;
  for (const [path, item] of Object.entries(document.paths as Loose)) {
    if (!path.startsWith('/')) continue;
    const operations = reader.deref(item);
    for (const verb of VERBS) {
      if (!Object.hasOwn(operations, verb)) continue;
      const operation = operations[verb];
      if (!isObject(operation) || requests.length >= MOST_REQUESTS) {
        skipped++;
        continue;
      }
      requests.push({ key: `${verb.toUpperCase()} ${path}`, draft: draftOf(reader, document, server || '{{baseUrl}}', path, verb, operation, operations.parameters) });
    }
  }
  const used = JSON.stringify(requests.map((r) => [r.draft.url.slice(0, 11), r.draft.auth]));
  const variables = ([['baseUrl', false], ['token', true], ['username', false], ['password', true], ['apiKey', true]] as const)
    .filter(([name]) => used.includes(`{{${name}}}`))
    .map(([key, secret]): HttpRow => ({ on: true, key, value: '', ...(secret ? { secret } : {}) }));
  const info = isObject(document.info) ? document.info : {};
  return { title: plain(str(info.title)), requests, variables, skipped };
}

function draftOf(reader: Reader, root: Loose, server: string, path: string, verb: string, operation: Loose, shared: unknown): HttpDraft {
  const d = newDraft({ method: verb.toUpperCase(), url: server + path, name: plain(str(operation.summary)) || path, auth: authOf(reader, root, operation) });
  const tag = Array.isArray(operation.tags) ? plain(str(operation.tags[0])) : '';
  if (tag) d.folder = tag;
  const paths: HttpRow[] = [];
  const seen = new Set<string>();
  // The operation's own come first: they hold over the path's.
  for (const given of [operation.parameters, shared].flatMap((v) => (Array.isArray(v) ? v : []))) {
    const p = reader.deref(given);
    const name = str(p.name);
    const where = str(p.in);
    if (!name || seen.has(`${where} ${name}`)) continue;
    seen.add(`${where} ${name}`);
    const schema = p.schema ?? (isObject(p.content) ? (Object.values(p.content).find(isObject)?.schema) : undefined) ?? p;
    const required = p.required === true;
    reader.leftHere = MOST_OF_ONE;
    const named = isObject(p.examples) ? Object.values(p.examples).map((e) => reader.deref(e).value).find((v) => v !== undefined) : undefined;
    const s = reader.deref(schema);
    // Only what the document says itself: an invented value would be asked for as it is.
    const value = shown(p.example ?? named ?? s.example ?? s.default ?? (required && Array.isArray(s.enum) ? s.enum[0] : undefined));
    const note = noteOf(reader, schema, required, p.description);
    const row: HttpRow = { on: required, key: name, value, ...(note ? { note } : {}) };
    if (where === 'path') paths.push({ ...row, on: true });
    else if (where === 'query') d.params.push(row);
    else if (where === 'header' && !/^(?:accept|content-type|authorization)$/i.test(name)) d.headers.push(row);
    else if (where === 'body') setBody(d, reader, { [str((Array.isArray(operation.consumes) ? operation.consumes : Array.isArray(root.consumes) ? root.consumes : [])[0]) || 'application/json']: { schema: p.schema } });
    else if (where === 'formData') {
      const files = p.type === 'file' || d.bodyType === 'multipart' || (Array.isArray(operation.consumes) && operation.consumes.includes('multipart/form-data'));
      d.bodyType = files ? 'multipart' : 'form';
      d.form.push(formRow(reader, name, p, required, p.default, files));
    }
  }
  if (paths.length) d.path = paths;
  const body = reader.deref(operation.requestBody);
  if (isObject(body.content)) setBody(d, reader, body.content);
  return d;
}
