import { AUTH_TYPES, BODY_TYPES, newDraft, newId, NO_AUTH, type HttpAuth, type HttpDraft, type HttpFile, type HttpRow, type Variables } from './httpRequest.ts';

export interface HttpCollection {
  id: string;
  name: string;
  requests: HttpDraft[];
}
export interface HttpEnvironment {
  id: string;
  name: string;
  vars: HttpRow[];
}
export interface HttpPast {
  id: string;
  at: number;
  /** 0: no answer came. */
  status: number;
  ms: number;
  draft: HttpDraft;
}

/** What the API client holds. In datacc's memory, so that it is still there after a reload of the page. */
export interface HttpStore {
  collections: HttpCollection[];
  environments: HttpEnvironment[];
  environment: string;
  history: HttpPast[];
  open: HttpDraft[];
  active: string;
}

export const MAX_HISTORY = 100;

export function emptyStore(): HttpStore {
  const first = newDraft();
  return { collections: [], environments: [], environment: '', history: [], open: [first], active: first.id };
}

type Loose = Record<string, unknown>;
const isObject = (v: unknown): v is Loose => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : '');
const list = (v: unknown): Loose[] => (Array.isArray(v) ? v.filter(isObject) : []);
const one = <T extends string>(v: unknown, of: readonly T[], or: T): T => (of.includes(v as T) ? (v as T) : or);

const readFile = (v: unknown): HttpFile | undefined => (isObject(v) && text(v.name) ? { name: text(v.name), type: text(v.type), data: text(v.data) } : undefined);
const readRows = (v: unknown): HttpRow[] =>
  list(v).map((r) => {
    const file = readFile(r.file);
    return { on: r.on !== false, key: text(r.key), value: text(r.value), ...(file ? { file } : {}), ...(r.secret === true ? { secret: true } : {}) };
  });

function readDraft(v: Loose): HttpDraft {
  const auth: Loose = isObject(v.auth) ? v.auth : {};
  const file = readFile(v.file);
  return newDraft({
    id: text(v.id) || newId(),
    name: text(v.name),
    method: text(v.method) || 'GET',
    url: text(v.url),
    params: readRows(v.params),
    headers: readRows(v.headers),
    auth: {
      type: one(auth.type, AUTH_TYPES, 'none'),
      token: text(auth.token),
      user: text(auth.user),
      password: text(auth.password),
      keyName: text(auth.keyName),
      keyValue: text(auth.keyValue),
      keyIn: one(auth.keyIn, ['header', 'query'] as const, 'header'),
    },
    bodyType: one(v.bodyType, BODY_TYPES, 'none'),
    text: text(v.text),
    form: readRows(v.form),
    ...(file ? { file } : {}),
    timeoutSec: typeof v.timeoutSec === 'number' ? v.timeoutSec : 30,
    noRedirects: v.noRedirects === true,
    skipVerify: v.skipVerify === true,
  });
}

/** A saved store with everything in its place, whatever was saved; null if it is none. */
export function readStore(value: unknown): HttpStore | null {
  if (!isObject(value) || !Array.isArray(value.collections)) return null;
  const open = list(value.open).map(readDraft);
  if (!open.length) open.push(newDraft());
  const active = text(value.active);
  return {
    collections: list(value.collections).map((c) => ({ id: text(c.id) || newId(), name: text(c.name) || 'Collection', requests: list(c.requests).map(readDraft) })),
    environments: list(value.environments).map((e) => ({ id: text(e.id) || newId(), name: text(e.name) || 'Environment', vars: readRows(e.vars) })),
    environment: text(value.environment),
    history: list(value.history)
      .filter((h) => isObject(h.draft))
      .slice(0, MAX_HISTORY)
      .map((h) => ({ id: text(h.id) || newId(), at: Number(h.at) || 0, status: Number(h.status) || 0, ms: Number(h.ms) || 0, draft: readDraft(h.draft as Loose) })),
    open,
    active: open.some((d) => d.id === active) ? active : open[0].id,
  };
}

const mapDrafts = (store: HttpStore, change: (d: HttpDraft) => HttpDraft): HttpStore => ({
  ...store,
  collections: store.collections.map((c) => ({ ...c, requests: c.requests.map(change) })),
  history: store.history.map((h) => ({ ...h, draft: change(h.draft) })),
  open: store.open.map(change),
});

/** Files are kept by name only: they would fill the memory. */
export function withoutFiles(store: HttpStore): HttpStore {
  const bare = (f: HttpFile): HttpFile => ({ ...f, data: '' });
  return mapDrafts(store, (d) => ({
    ...d,
    ...(d.file ? { file: bare(d.file) } : {}),
    form: d.form.map((r) => (r.file ? { ...r, file: bare(r.file) } : r)),
  }));
}

const SECRET_NAME = /authorization|cookie|token|secret|password|api-?key/i;
// A variable's name is no secret, and what makes the request work again elsewhere.
const onlyVariable = (value: string) => /^\s*(?:(?:bearer|basic)\s+)?\{\{[^{}]+\}\}\s*$/i.test(value);
const hide = (value: string) => (onlyVariable(value) ? value : '');
const hideRows = (rows: HttpRow[]) => rows.map((r) => (r.secret || SECRET_NAME.test(r.key) ? { ...r, value: hide(r.value) } : r));

export function draftWithoutSecrets(d: HttpDraft): HttpDraft {
  return {
    ...d,
    auth: { ...d.auth, token: hide(d.auth.token), password: hide(d.auth.password), keyValue: hide(d.auth.keyValue) },
    headers: hideRows(d.headers),
    params: hideRows(d.params),
    form: hideRows(d.form),
  };
}

/** For what leaves datacc: no password, token or secret variable. Addresses and bodies stay as they are. */
export function withoutSecrets(store: HttpStore): HttpStore {
  return { ...mapDrafts(withoutFiles(store), draftWithoutSecrets), environments: store.environments.map((e) => ({ ...e, vars: hideRows(e.vars) })) };
}

/** What the page around datacc holds, taken over: with the secrets and files it was not given, as they are known here. */
export function fromHost(store: HttpStore, kept: HttpStore): HttpStore {
  const known = new Map([...store.history.map((h) => h.draft), ...store.collections.flatMap((c) => c.requests)].map((d) => [d.id, d]));
  const past = new Map(store.history.map((h) => [h.id, h.draft]));
  const file = (f: HttpFile, own?: HttpFile): HttpFile => (!f.data && own?.name === f.name ? own : f);
  const rows = (now: HttpRow[], own: HttpRow[]) =>
    now.map((r) => {
      const same = own.find((o) => o.key === r.key);
      if (!same) return r;
      return { ...r, ...(!r.value && (r.secret || SECRET_NAME.test(r.key)) ? { value: same.value } : {}), ...(r.file ? { file: file(r.file, same.file) } : {}) };
    });
  const draft = (d: HttpDraft, own?: HttpDraft): HttpDraft => {
    if (!own) return d;
    const auth = d.auth.type === own.auth.type ? own.auth : NO_AUTH;
    return {
      ...d,
      auth: { ...d.auth, token: d.auth.token || auth.token, password: d.auth.password || auth.password, keyValue: d.auth.keyValue || auth.keyValue },
      headers: rows(d.headers, own.headers),
      params: rows(d.params, own.params),
      form: rows(d.form, own.form),
      ...(d.file ? { file: file(d.file, own.file) } : {}),
    };
  };
  return {
    ...store,
    collections: kept.collections.map((c) => ({ ...c, requests: c.requests.map((d) => draft(d, known.get(d.id))) })),
    environments: kept.environments.map((e) => ({ ...e, vars: rows(e.vars, store.environments.find((x) => x.id === e.id)?.vars ?? []) })),
    environment: kept.environment,
    history: kept.history.map((h) => ({ ...h, draft: draft(h.draft, past.get(h.id)) })),
  };
}

export function variablesOf(store: HttpStore): Variables {
  const env = store.environments.find((e) => e.id === store.environment);
  return Object.fromEntries((env?.vars ?? []).filter((v) => v.on && v.key.trim()).map((v) => [v.key.trim(), v.value]));
}

export const savedCopy = (store: HttpStore, id: string): HttpDraft | undefined =>
  store.collections.flatMap((c) => c.requests).find((r) => r.id === id);

/** Whether closing the tab would lose something: changes, or a request that is in no collection. */
export function isDirty(store: HttpStore, d: HttpDraft): boolean {
  const saved = savedCopy(store, d.id);
  if (!saved) return Boolean(d.url.trim() || d.text.trim());
  return JSON.stringify(saved) !== JSON.stringify(d);
}

/** Puts a request into a collection, in place of its earlier copy wherever that is. */
export function saveDraft(store: HttpStore, d: HttpDraft, collection: string): HttpStore {
  const inside = store.collections.find((c) => c.requests.some((r) => r.id === d.id))?.id;
  return {
    ...store,
    open: store.open.map((o) => (o.id === d.id ? d : o)),
    collections: store.collections.map((c) => {
      if (c.id === collection && inside === collection) return { ...c, requests: c.requests.map((r) => (r.id === d.id ? d : r)) };
      const rest = c.requests.filter((r) => r.id !== d.id);
      return { ...c, requests: c.id === collection ? [...rest, d] : rest };
    }),
  };
}

export function openDraft(store: HttpStore, d: HttpDraft): HttpStore {
  if (store.open.some((o) => o.id === d.id)) return { ...store, active: d.id };
  // An untouched empty tab gives its place.
  const rest = store.open.filter((o) => o.url || o.text || o.name || savedCopy(store, o.id));
  return { ...store, open: [...rest, d], active: d.id };
}

export function closeDraft(store: HttpStore, id: string): HttpStore {
  const at = store.open.findIndex((o) => o.id === id);
  const open = store.open.filter((o) => o.id !== id);
  if (!open.length) open.push(newDraft());
  return { ...store, open, active: store.active === id ? open[Math.min(Math.max(at, 0), open.length - 1)].id : store.active };
}

export function addPast(store: HttpStore, draft: HttpDraft, status: number, ms: number): HttpStore {
  return { ...store, history: [{ id: newId(), at: Date.now(), status, ms, draft }, ...store.history].slice(0, MAX_HISTORY) };
}

// Postman's files (collection format 2.1 and 2.0, and environments), which other tools read and write too.

function postmanAuth(v: unknown, inherited: HttpAuth): HttpAuth {
  if (!isObject(v)) return inherited;
  const type = text(v.type);
  const given = v[type];
  const get = (key: string) => (isObject(given) ? text(given[key]) : text(list(given).find((x) => x.key === key)?.value));
  switch (type) {
    case 'bearer': return { ...NO_AUTH, type: 'bearer', token: get('token') };
    case 'basic': return { ...NO_AUTH, type: 'basic', user: get('username'), password: get('password') };
    case 'apikey': return { ...NO_AUTH, type: 'key', keyName: get('key'), keyValue: get('value'), keyIn: get('in') === 'query' ? 'query' : 'header' };
    default: return NO_AUTH;
  }
}

const postmanRows = (v: unknown): HttpRow[] => list(v).map((r) => ({ on: r.disabled !== true, key: text(r.key), value: text(r.value) }));

function postmanRequest(name: string, v: unknown, inherited: HttpAuth): HttpDraft {
  if (typeof v === 'string') return newDraft({ name, url: v, auth: inherited });
  const r = isObject(v) ? v : {};
  const url = isObject(r.url) ? r.url : { raw: r.url };
  const raw = text(url.raw);
  const params = postmanRows(url.query);
  const d = newDraft({
    name,
    method: text(r.method) || 'GET',
    url: params.length ? raw.replace(/\?[^#]*/, '') : raw,
    params,
    headers: postmanRows(r.header),
    auth: postmanAuth(r.auth, inherited),
  });
  const body = isObject(r.body) ? r.body : {};
  switch (text(body.mode)) {
    case 'raw': {
      const options = isObject(body.options) && isObject(body.options.raw) ? text(body.options.raw.language) : '';
      const typed = d.headers.find((h) => /^content-type$/i.test(h.key))?.value ?? '';
      d.text = text(body.raw);
      if (d.text) d.bodyType = options === 'json' || /json/i.test(typed) ? 'json' : 'text';
      break;
    }
    case 'urlencoded':
      Object.assign(d, { bodyType: 'form', form: postmanRows(body.urlencoded) });
      break;
    case 'formdata':
      d.bodyType = 'multipart';
      d.form = list(body.formdata).map((f) => ({
        on: f.disabled !== true,
        key: text(f.key),
        value: text(f.value),
        ...(f.type === 'file' ? { file: { name: text(Array.isArray(f.src) ? f.src[0] : f.src).split(/[\\/]/).pop() || 'file', type: text(f.contentType), data: '' } } : {}),
      }));
      break;
    case 'file': {
      const src = isObject(body.file) ? text(body.file.src) : '';
      Object.assign(d, { bodyType: 'file', file: { name: src.split(/[\\/]/).pop() || 'file', type: '', data: '' } });
      break;
    }
    case 'graphql': {
      const g = isObject(body.graphql) ? body.graphql : {};
      let variables: unknown = {};
      try {
        variables = JSON.parse(text(g.variables) || '{}');
      } catch {
        // Left out: the query is what matters.
      }
      Object.assign(d, { bodyType: 'json', text: JSON.stringify({ query: text(g.query), variables }, null, 2) });
    }
  }
  return d;
}

/** What a file holds, to be added to the store; or why it cannot be read. */
export function readImport(content: string): { collections: HttpCollection[]; environments: HttpEnvironment[]; notes: string[] } | string {
  let v: unknown;
  try {
    v = JSON.parse(content.replace(/^\uFEFF/, ''));
  } catch {
    return 'This file is not JSON.';
  }
  if (!isObject(v)) return 'This file is neither a collection nor an environment.';
  if (Array.isArray(v.collections)) {
    const own = readStore(v);
    if (own) return { collections: own.collections, environments: own.environments, notes: [] };
  }
  if (Array.isArray(v.values) && !v.item) {
    const vars = list(v.values).map((x) => ({ on: x.enabled !== false, key: text(x.key), value: text(x.value), ...(x.type === 'secret' ? { secret: true } : {}) }));
    return { collections: [], environments: [{ id: newId(), name: text(v.name) || 'Environment', vars }], notes: [] };
  }
  if (!Array.isArray(v.item)) return 'This file is neither a collection nor an environment.';
  const requests: HttpDraft[] = [];
  let scripts = 0;
  const walk = (items: Loose[], path: string, auth: HttpAuth) => {
    for (const item of items) {
      const name = path + (text(item.name) || 'Request');
      scripts += list(item.event).length;
      if (Array.isArray(item.item)) walk(list(item.item), `${name} / `, postmanAuth(item.auth, auth));
      else if (item.request) requests.push(postmanRequest(name, item.request, auth));
    }
  };
  walk(list(v.item), '', postmanAuth(v.auth, NO_AUTH));
  scripts += list(v.event).length;
  const name = (isObject(v.info) && text(v.info.name)) || 'Collection';
  const vars = postmanRows(v.variable);
  return {
    collections: [{ id: newId(), name, requests }],
    environments: vars.length ? [{ id: newId(), name, vars }] : [],
    notes: scripts ? [`${scripts} ${scripts === 1 ? 'script was' : 'scripts were'} left out: datacc runs none.`] : [],
  };
}

/** Adds what a file held, with ids of its own so that a second import replaces nothing. */
export function addImport(store: HttpStore, found: { collections: HttpCollection[]; environments: HttpEnvironment[] }): HttpStore {
  return {
    ...store,
    collections: [...store.collections, ...found.collections.map((c) => ({ ...c, id: newId(), requests: c.requests.map((r) => ({ ...r, id: newId() })) }))],
    environments: [...store.environments, ...found.environments.map((e) => ({ ...e, id: newId() }))],
  };
}

const outRows = (rows: HttpRow[]) => rows.map((r) => ({ key: r.key, value: r.value, ...(r.on ? {} : { disabled: true }) }));

/** A collection as Postman's file, format 2.1, without secrets. */
export function toPostman(c: HttpCollection): object {
  const pairs = (o: Record<string, string>) => Object.entries(o).map(([key, value]) => ({ key, value, type: 'string' }));
  return {
    info: { name: c.name, schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
    item: c.requests.map(draftWithoutSecrets).map((d) => {
      const a = d.auth;
      const auth =
        a.type === 'bearer'
          ? { type: 'bearer', bearer: pairs({ token: a.token }) }
          : a.type === 'basic'
            ? { type: 'basic', basic: pairs({ username: a.user, password: a.password }) }
            : a.type === 'key'
              ? { type: 'apikey', apikey: pairs({ key: a.keyName, value: a.keyValue, in: a.keyIn }) }
              : undefined;
      const body =
        d.bodyType === 'json' || d.bodyType === 'text'
          ? { mode: 'raw', raw: d.text, options: { raw: { language: d.bodyType } } }
          : d.bodyType === 'form'
            ? { mode: 'urlencoded', urlencoded: outRows(d.form) }
            : d.bodyType === 'multipart'
              ? {
                  mode: 'formdata',
                  formdata: d.form.map((r) =>
                    r.file ? { key: r.key, type: 'file', src: r.file.name, ...(r.on ? {} : { disabled: true }) } : { ...outRows([r])[0], type: 'text' },
                  ),
                }
              : d.bodyType === 'file'
                ? { mode: 'file', file: { src: d.file?.name ?? '' } }
                : undefined;
      const query = d.params.filter((p) => p.on).map((p) => `${p.key}=${p.value}`).join('&');
      const inUrl = d.url.includes('?');
      const raw = d.url + (query ? (inUrl ? '&' : '?') + query : '');
      const ownQuery = inUrl
        ? d.url.slice(d.url.indexOf('?') + 1).split('&').map((p) => ({ key: p.split('=')[0], value: p.split('=').slice(1).join('=') }))
        : [];
      return {
        name: draftName(d),
        request: { method: d.method, header: outRows(d.headers), url: d.params.length ? { raw, query: [...ownQuery, ...outRows(d.params)] } : { raw }, ...(auth ? { auth } : {}), ...(body ? { body } : {}) },
      };
    }),
  };
}

const draftName = (d: HttpDraft) => d.name || d.url || 'Request';

export function environmentToPostman(e: HttpEnvironment): object {
  return {
    name: e.name,
    values: hideRows(e.vars).map((v) => ({ key: v.key, value: v.value, enabled: v.on, type: v.secret ? 'secret' : 'default' })),
    _postman_variable_scope: 'environment',
  };
}
