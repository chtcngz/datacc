import { readOpenApi } from './openApi.ts';
import { addressOf, AUTH_TYPES, BODY_TYPES, newDraft, newId, NO_AUTH, pathRows, TEXT_KINDS, tidyDraft, type HttpAuth, type HttpDraft, type HttpFile, type HttpRow, type TextKind, type Variables } from './httpRequest.ts';

export interface HttpCollection {
  id: string;
  name: string;
  requests: HttpDraft[];
  /** The service it was made from. See httpService.ts. */
  source?: string;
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
  /** The answer beside the request, not under it. */
  beside?: boolean;
  /** The language the code of a request was last shown in. */
  code?: string;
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
    return { on: r.on !== false, key: text(r.key), value: text(r.value), ...(file ? { file } : {}), ...(r.secret === true ? { secret: true } : {}), ...(text(r.note) ? { note: text(r.note) } : {}), ...(typeof r.raw === 'string' ? { raw: r.raw } : {}) };
  });

const isTextKind = (v: unknown): v is TextKind => typeof v === 'string' && Object.hasOwn(TEXT_KINDS, v);

/** Older versions kept the folders of a request in its name: "Orders / Create". */
export function withFolder(d: HttpDraft): HttpDraft {
  const parts = d.name.split(' / ').map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return d;
  return { ...d, name: parts.at(-1)!, folder: [...(d.folder ? [d.folder] : []), ...parts.slice(0, -1)].join(' / ') };
}

function readDraft(v: Loose): HttpDraft {
  const auth: Loose = isObject(v.auth) ? v.auth : {};
  const file = readFile(v.file);
  return withFolder(tidyDraft(newDraft({
    id: text(v.id) || newId(),
    name: text(v.name),
    ...(text(v.folder) ? { folder: text(v.folder) } : {}),
    method: text(v.method) || 'GET',
    url: text(v.url),
    params: readRows(v.params),
    ...(list(v.path).length ? { path: readRows(v.path) } : {}),
    ...(isObject(v.made) && text(v.made.key) ? { made: { key: text(v.made.key), print: text(v.made.print) } } : {}),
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
    ...(isTextKind(v.textKind) ? { textKind: v.textKind } : {}),
    ...(text(v.variables) ? { variables: text(v.variables) } : {}),
    form: readRows(v.form),
    ...(file ? { file } : {}),
    timeoutSec: typeof v.timeoutSec === 'number' ? v.timeoutSec : 30,
    noRedirects: v.noRedirects === true,
    skipVerify: v.skipVerify === true,
  })));
}

/** A saved store with everything in its place, whatever was saved; null if it is none. */
export function readStore(value: unknown): HttpStore | null {
  if (!isObject(value) || !Array.isArray(value.collections)) return null;
  const open = list(value.open).map(readDraft);
  if (!open.length) open.push(newDraft());
  const active = text(value.active);
  return {
    collections: list(value.collections).map((c) => ({ id: text(c.id) || newId(), name: text(c.name) || 'Collection', requests: list(c.requests).map(readDraft), ...(text(c.source) ? { source: text(c.source) } : {}) })),
    environments: list(value.environments).map((e) => ({ id: text(e.id) || newId(), name: text(e.name) || 'Environment', vars: readRows(e.vars) })),
    environment: text(value.environment),
    history: list(value.history)
      .filter((h) => isObject(h.draft))
      .slice(0, MAX_HISTORY)
      .map((h) => ({ id: text(h.id) || newId(), at: Number(h.at) || 0, status: Number(h.status) || 0, ms: Number(h.ms) || 0, draft: readDraft(h.draft as Loose) })),
    open,
    active: open.some((d) => d.id === active) ? active : open[0].id,
    ...(value.beside === true ? { beside: true } : {}),
    ...(text(value.code) ? { code: text(value.code) } : {}),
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
const hideRows = (rows: HttpRow[]) => rows.map((r) => {
  if (!r.secret && !SECRET_NAME.test(r.key)) return r;
  const value = hide(r.value);
  const { raw: _, ...rest } = r;
  return value === r.value ? r : { ...rest, value };
});

export function draftWithoutSecrets(d: HttpDraft): HttpDraft {
  return {
    ...d,
    auth: { ...d.auth, token: hide(d.auth.token), password: hide(d.auth.password), keyValue: hide(d.auth.keyValue) },
    headers: hideRows(d.headers),
    params: hideRows(d.params),
    ...(d.path ? { path: hideRows(d.path) } : {}),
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
      return { ...r, ...(!r.value && (r.secret || SECRET_NAME.test(r.key)) ? { value: same.value, ...(same.raw !== undefined ? { raw: same.raw } : {}) } : {}), ...(r.file ? { file: file(r.file, same.file) } : {}) };
    });
  const draft = (d: HttpDraft, own?: HttpDraft): HttpDraft => {
    if (!own) return d;
    const auth = d.auth.type === own.auth.type ? own.auth : NO_AUTH;
    return {
      ...d,
      auth: { ...d.auth, token: d.auth.token || auth.token, password: d.auth.password || auth.password, keyValue: d.auth.keyValue || auth.keyValue },
      headers: rows(d.headers, own.headers),
      params: rows(d.params, own.params),
      ...(d.path ? { path: rows(d.path, own.path ?? []) } : {}),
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

export interface HttpFolder {
  name: string;
  /** With the folders around it. */
  path: string;
  folders: HttpFolder[];
  requests: HttpDraft[];
}

/** The requests of a collection in their folders, in the order in which they come. */
export function folderTree(requests: HttpDraft[]): HttpFolder {
  const root: HttpFolder = { name: '', path: '', folders: [], requests: [] };
  for (const r of requests) {
    let at = root;
    for (const name of (r.folder ?? '').split(' / ').filter(Boolean)) {
      let next = at.folders.find((f) => f.name === name);
      if (!next) at.folders.push((next = { name, path: at.path ? `${at.path} / ${name}` : name, folders: [], requests: [] }));
      at = next;
    }
    at.requests.push(r);
  }
  return root;
}
export const folderSize = (f: HttpFolder): number => f.requests.length + f.folders.reduce((n, x) => n + folderSize(x), 0);

const inFolder = (d: HttpDraft, path: string) => d.folder === path || Boolean(d.folder?.startsWith(`${path} / `));
/** A name of folders as it is typed: "Orders/Old" and "Orders / Old" are the same. */
export const folderPath = (typed: string): string => typed.split('/').map((p) => p.trim()).filter(Boolean).join(' / ');
const placed = (d: HttpDraft, folder: string): HttpDraft => {
  const { folder: _, ...rest } = d;
  return folder ? { ...rest, folder } : rest;
};

/** Changes requests of the collections and the same ones where they are open. */
const mapSaved = (store: HttpStore, ids: Set<string>, change: (d: HttpDraft) => HttpDraft): HttpStore => ({
  ...store,
  open: store.open.map((d) => (ids.has(d.id) ? change(d) : d)),
  collections: store.collections.map((c) => ({ ...c, requests: c.requests.map((d) => (ids.has(d.id) ? change(d) : d)) })),
});

export function renameFolder(store: HttpStore, collection: string, path: string, to: string): HttpStore {
  const inside = store.collections.find((c) => c.id === collection)?.requests.filter((d) => inFolder(d, path)) ?? [];
  return mapSaved(store, new Set(inside.map((d) => d.id)), (d) => (inFolder(d, path) ? placed(d, [to, d.folder!.slice(path.length + 3)].filter(Boolean).join(' / ')) : d));
}

export const deleteFolder = (store: HttpStore, collection: string, path: string): HttpStore => ({
  ...store,
  collections: store.collections.map((c) => (c.id === collection ? { ...c, requests: c.requests.filter((d) => !inFolder(d, path)) } : c)),
});

/** Another name or place for a saved request. Changes in its tab that are not saved stay there. */
export function moveRequest(store: HttpStore, id: string, to: { name: string; folder: string; collection: string }): HttpStore {
  const named = mapSaved(store, new Set([id]), (d) => placed({ ...d, name: to.name }, to.folder));
  const saved = savedCopy(named, id);
  if (!saved || store.collections.find((c) => c.id === to.collection)?.requests.some((r) => r.id === id)) return named;
  return { ...saveDraft(named, saved, to.collection), open: named.open };
}

/** A copy of a saved request, right after it. */
export function duplicateRequest(store: HttpStore, id: string): HttpStore {
  return {
    ...store,
    collections: store.collections.map((c) => ({ ...c, requests: c.requests.flatMap((d) => (d.id === id ? [d, { ...d, id: newId(), name: `${d.name || d.url || 'Request'} copy` }] : [d])) })),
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

const described = (r: Loose) => {
  const note = text(isObject(r.description) ? r.description.content : r.description);
  return note ? { note } : {};
};
const postmanRows = (v: unknown): HttpRow[] => list(v).map((r) => ({ on: r.disabled !== true, key: text(r.key), value: text(r.value), ...described(r) }));

function postmanRequest(name: string, v: unknown, inherited: HttpAuth): HttpDraft {
  if (typeof v === 'string') return tidyDraft(newDraft({ name, url: v, auth: inherited }));
  const r = isObject(v) ? v : {};
  const url = isObject(r.url) ? r.url : { raw: r.url };
  const raw = text(url.raw);
  const params = postmanRows(url.query);
  const path = postmanRows(url.variable);
  const d = newDraft({
    name,
    method: text(r.method) || 'GET',
    // Postman writes /:id where the rest of the world writes /{id}.
    url: (params.length ? raw.replace(/\?[^#]*/, '') : raw).replace(/\/:([^/?#{}:]+)(?=[/?#]|$)/g, (all, key: string) => (path.some((r) => r.key === key) ? `/{${key}}` : all)),
    params,
    ...(path.length ? { path } : {}),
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
      if (d.bodyType === 'text' && options !== 'text' && isTextKind(options)) d.textKind = options;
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
        ...described(f),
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
      Object.assign(d, { bodyType: 'graphql', text: text(g.query) }, text(g.variables) ? { variables: text(g.variables) } : {});
    }
  }
  return tidyDraft(d);
}

/** What a file holds, to be added to the store; or why it cannot be read. */
export function readImport(content: string): { collections: HttpCollection[]; environments: HttpEnvironment[]; notes: string[] } | string {
  let v: unknown;
  try {
    v = JSON.parse(content.replace(/^\uFEFF/, ''));
  } catch {
    return 'This file is not JSON.';
  }
  if (!isObject(v)) return 'This file is neither a collection, an environment nor an OpenAPI document.';
  if (Array.isArray(v.collections)) {
    const own = readStore(v);
    if (own) return { collections: own.collections, environments: own.environments, notes: [] };
  }
  if (Array.isArray(v.values) && !v.item) {
    const vars = list(v.values).map((x) => ({ on: x.enabled !== false, key: text(x.key), value: text(x.value), ...(x.type === 'secret' ? { secret: true } : {}) }));
    return { collections: [], environments: [{ id: newId(), name: text(v.name) || 'Environment', vars }], notes: [] };
  }
  const api = readOpenApi(v);
  if (api) {
    const name = api.title || 'Collection';
    return {
      collections: [{ id: newId(), name, requests: api.requests.map((r) => r.draft) }],
      environments: api.variables.length ? [{ id: newId(), name, vars: api.variables }] : [],
      notes: api.skipped ? [`${api.skipped} operations could not be read.`] : [],
    };
  }
  if (!Array.isArray(v.item)) return 'This file is neither a collection, an environment nor an OpenAPI document.';
  const requests: HttpDraft[] = [];
  let scripts = 0;
  const walk = (items: Loose[], folder: string, auth: HttpAuth) => {
    for (const item of items) {
      const name = text(item.name) || 'Request';
      scripts += list(item.event).length;
      if (Array.isArray(item.item)) walk(list(item.item), folder ? `${folder} / ${name}` : name, postmanAuth(item.auth, auth));
      else if (item.request) requests.push(withFolder({ ...postmanRequest(name, item.request, auth), ...(folder ? { folder } : {}) }));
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

const outRows = (rows: HttpRow[]) => rows.map((r) => ({ key: r.key, value: r.value, ...(r.on ? {} : { disabled: true }), ...(r.note ? { description: r.note } : {}) }));

/** A collection as Postman's file, format 2.1, without secrets. */
export function toPostman(c: HttpCollection): object {
  return {
    info: { name: c.name, schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
    item: folderItems(folderTree(c.requests.map(draftWithoutSecrets))),
  };
}

const folderItems = (f: HttpFolder): object[] => [...f.folders.map((x) => ({ name: x.name, item: folderItems(x) })), ...f.requests.map(postmanItem)];

function postmanItem(d: HttpDraft): object {
  const pairs = (o: Record<string, string>) => Object.entries(o).map(([key, value]) => ({ key, value, type: 'string' }));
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
      ? { mode: 'raw', raw: d.text, options: { raw: { language: d.bodyType === 'json' ? 'json' : (d.textKind ?? 'text') } } }
      : d.bodyType === 'form'
        ? { mode: 'urlencoded', urlencoded: outRows(d.form) }
        : d.bodyType === 'multipart'
          ? {
              mode: 'formdata',
              formdata: d.form.map((r) =>
                r.file ? { key: r.key, type: 'file', src: r.file.name, ...(r.on ? {} : { disabled: true }), ...(r.note ? { description: r.note } : {}) } : { ...outRows([r])[0], type: 'text' },
              ),
            }
          : d.bodyType === 'file'
            ? { mode: 'file', file: { src: d.file?.name ?? '' } }
            : d.bodyType === 'graphql'
              ? { mode: 'graphql', graphql: { query: d.text, variables: d.variables ?? '' } }
              : undefined;
  const params = d.params.filter((p) => p.key);
  // As Postman writes them; one that is not a whole part of the path has no form there.
  const path = pathRows(d).filter((r) => d.url.split(/[?#]/)[0].split('/').includes(`{${r.key}}`));
  const raw = addressOf({ ...d, url: d.url.replace(/\/\{([^{}/?#]+)\}(?=[/?#]|$)/g, '/:$1') });
  return {
    name: draftName(d),
    request: { method: d.method, header: outRows(d.headers), url: { raw, ...(params.length ? { query: outRows(params) } : {}), ...(path.length ? { variable: outRows(path) } : {}) }, ...(auth ? { auth } : {}), ...(body ? { body } : {}) },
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
