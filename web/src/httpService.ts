// Collections made from a service: the program around datacc (Rıhtım) gives a service's OpenAPI document, and
// gives it again later. What a person changed or added in the collection stays (SPEC 5.11).
import { newId, NO_AUTH, type HttpDraft, type HttpRow } from './httpRequest.ts';
import { draftWithoutSecrets, type HttpCollection, type HttpStore } from './httpStore.ts';
import { readOpenApi } from './openApi.ts';

/** What an http-open asks for. */
export interface HostService {
  id: string;
  /** Names the service for good; the collection is its own. */
  source: string;
  name: string;
  /** Where datacc reaches it: "http://orders:8080". */
  base: string;
  document: unknown;
  login: { user: string; password: string; token: string };
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The message's service; null for any other message. */
export function hostService(data: unknown): HostService | null {
  const msg = data as Record<string, unknown> | null;
  if (typeof msg !== 'object' || msg === null || msg.type !== 'http-open') return null;
  const base = str(msg.base);
  if (!str(msg.id) || !str(msg.source) || !/^https?:\/\/[^\s/?#]+/i.test(base)) return null;
  const login = (typeof msg.login === 'object' && msg.login !== null ? msg.login : {}) as Record<string, unknown>;
  return { id: str(msg.id), source: str(msg.source), name: str(msg.name) || str(msg.source), base, document: msg.document, login: { user: str(login.user), password: str(login.password), token: str(login.token) } };
}

const rows = (list: HttpRow[] = []) => list.map((r) => [r.on, r.key, r.value, r.note ?? '', r.file?.name ?? '']);

/** A short sign of what a request says, without its secrets: those do not reach the kept copy. */
export function printOf(draft: HttpDraft): string {
  const d = draftWithoutSecrets(draft);
  const text = JSON.stringify([d.name, d.folder ?? '', d.method, d.url, rows(d.path), rows(d.params), rows(d.headers), rows(d.form), Object.values({ ...NO_AUTH, ...d.auth }), d.bodyType, d.text, d.textKind ?? '', d.variables ?? '', d.timeoutSec, d.noRedirects, d.skipVerify]);
  let a = 0x811c9dc5;
  let b = 0x1b873593;
  for (let i = 0; i < text.length; i++) {
    a = Math.imul(a ^ text.charCodeAt(i), 0x01000193);
    b = Math.imul(b ^ text.charCodeAt(i), 0x5bd1e995);
  }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}

export interface Opened {
  store: HttpStore;
  collection: string;
  requests: number;
  added: number;
  /** Changed in the service, and here by nobody. */
  updated: number;
  /** No longer in the service, and changed here by nobody. */
  removed: number;
  /** Changed here: left as they are. */
  kept: number;
  fresh: boolean;
}

/** The store with the service's collection made, or brought up to date. */
export function openService(store: HttpStore, service: HostService): Opened | null {
  const found = readOpenApi(service.document, service.base);
  if (!found) return null;
  const { user, password, token } = service.login;
  const variables = [...found.variables];
  const given = token ? { ...NO_AUTH, type: 'bearer' as const, token: '{{token}}' } : user ? { ...NO_AUTH, type: 'basic' as const, user: '{{username}}', password: '{{password}}' } : null;
  if (given) {
    // The service asked for this login, whether its document says so or not.
    for (const r of found.requests) if (r.draft.auth.type === 'none' || r.draft.auth.type === given.type) r.draft.auth = given;
  }
  const values: [string, string, boolean][] = token ? [['token', token, true]] : user ? [['username', user, false], ['password', password, true]] : [];
  for (const [key, value, secret] of values) {
    const at = variables.findIndex((v) => v.key === key);
    const row: HttpRow = { on: true, key, value, ...(secret ? { secret } : {}) };
    if (at < 0) variables.push(row);
    else variables[at] = row;
  }

  const old = store.collections.find((c) => c.source === service.source);
  const left = new Map<string, HttpDraft>();
  for (const d of old?.requests ?? []) if (d.made && !left.has(d.made.key)) left.set(d.made.key, d);
  const count = { requests: found.requests.length, added: 0, updated: 0, removed: 0, kept: 0 };
  const changed = new Map<string, { was: string; now: HttpDraft }>();
  const requests = found.requests.map(({ key, draft }): HttpDraft => {
    const print = printOf(draft);
    const made = { ...draft, made: { key, print } };
    const had = left.get(key);
    left.delete(key);
    if (!had) {
      count.added++;
      return made;
    }
    if (printOf(had) !== had.made!.print) {
      count.kept++;
      return had;
    }
    if (had.made!.print === print) return had;
    count.updated++;
    const now = { ...made, id: had.id };
    changed.set(had.id, { was: JSON.stringify(had), now });
    return now;
  });
  const taken = new Set(requests.map((r) => r.id));
  for (const d of old?.requests ?? []) {
    if (taken.has(d.id)) continue;
    const own = !d.made || left.get(d.made.key) !== d || printOf(d) !== d.made.print;
    if (own) requests.push(d);
    else count.removed++;
  }
  const collection: HttpCollection = { id: old?.id ?? newId(), name: old?.name ?? service.name, source: service.source, requests };
  const next: HttpStore = {
    ...store,
    collections: old ? store.collections.map((c) => (c === old ? collection : c)) : [...store.collections, collection],
    // A tab with changes that are not saved keeps them.
    open: store.open.map((d) => {
      const c = changed.get(d.id);
      return c && c.was === JSON.stringify(d) ? c.now : d;
    }),
  };
  return { ...count, store: withVariables(next, service.name, variables), collection: collection.id, fresh: !old };
}

/** Puts the variables into the chosen environment, or one of its own. Values that are there stay, unless a new one is given. */
function withVariables(store: HttpStore, name: string, variables: HttpRow[]): HttpStore {
  if (!variables.length) return store;
  let env = store.environments.find((e) => e.id === store.environment);
  const environments = [...store.environments];
  if (!env) {
    env = { id: newId(), name, vars: [] };
    environments.push(env);
  }
  const vars = [...env.vars];
  for (const v of variables) {
    const at = vars.findIndex((x) => x.key.trim() === v.key);
    if (at < 0) vars.push(v);
    else if (v.value) vars[at] = { ...vars[at], on: true, value: v.value, ...(v.secret ? { secret: true } : {}) };
  }
  const { id } = env;
  return { ...store, environments: environments.map((e) => (e.id === id ? { ...e, vars } : e)), environment: id };
}

/** What came of it, in a sentence. */
export function openedText(o: Opened, name: string): string {
  const n = (count: number) => `${count} ${count === 1 ? 'request' : 'requests'}`;
  if (o.fresh) return `${name}: ${n(o.requests)} from the service.`;
  const parts = [o.added && `${o.added} new`, o.updated && `${o.updated} updated`, o.removed && `${o.removed} gone`, o.kept && `${o.kept} with your changes left as they are`].filter(Boolean);
  return parts.length ? `${name}: ${parts.join(', ')}.` : `${name}: nothing changed.`;
}
