import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyStore, openDraft, readStore, saveDraft, withoutSecrets, type HttpStore } from '../src/httpStore.ts';
import { hostService, openedText, openService, printOf, type HostService } from '../src/httpService.ts';

const operation = (field: string) => ({ tags: ['orders'], requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { [field]: { type: 'string' } } } } } } });
const service = (paths: object, more: Partial<HostService> = {}): HostService => ({
  id: '1', source: 'shop/orders', name: 'orders', base: 'http://orders:8080', login: { user: '', password: '', token: '' },
  document: { openapi: '3.0.1', paths }, ...more,
});
const open = (store: HttpStore, s: HostService) => {
  const opened = openService(store, s);
  assert.ok(opened);
  return opened;
};
/** As Rıhtım keeps it, without secrets, and gives it back. */
const kept = (store: HttpStore) => readStore(JSON.parse(JSON.stringify(withoutSecrets(store))))!;

test('only a whole message is one', () => {
  const msg = { type: 'http-open', id: '1', source: 's', base: 'http://a:1', document: {} };
  assert.equal(hostService(msg)?.name, 's');
  for (const bad of [null, 'x', { ...msg, type: 'sql-open' }, { ...msg, id: '' }, { ...msg, source: 5 }, { ...msg, base: 'javascript:1' }]) assert.equal(hostService(bad), null);
  assert.equal(openService(emptyStore(), service({}, { document: {} })), null);
});

test('a service again: what it changed is taken over, what was changed here stays', () => {
  const first = open(emptyStore(), service({ '/a': { post: operation('x') }, '/b': { post: operation('x') }, '/c': { post: operation('x') }, '/d': { post: operation('x') } }));
  assert.deepEqual([first.fresh, first.requests, first.added], [true, 4, 4]);
  assert.equal(openedText(first, 'orders'), 'orders: 4 requests from the service.');
  let store = kept(first.store);
  const [a, b] = store.collections[0].requests;
  store = saveDraft(store, { ...b, text: '{"x":"mine"}' }, store.collections[0].id);
  store = saveDraft(store, { ...b, id: 'own', name: 'Mine', made: undefined }, store.collections[0].id);
  store = openDraft(store, a);

  const second = open(store, service({ '/a': { post: operation('y') }, '/b': { post: operation('y') }, '/d': { post: operation('x') }, '/e': { post: operation('x') } }));
  assert.deepEqual([second.added, second.updated, second.removed, second.kept], [1, 1, 1, 1]);
  assert.equal(openedText(second, 'orders'), 'orders: 1 new, 1 updated, 1 gone, 1 with your changes left as they are.');
  const now = second.store.collections[0];
  assert.deepEqual(now.requests.map((r) => r.name), ['/a', '/b', '/d', '/e', 'Mine']);
  assert.equal(now.requests[0].id, a.id);
  assert.deepEqual(JSON.parse(now.requests[0].text), { y: 'string' });
  assert.equal(now.requests[1].text, '{"x":"mine"}');
  // The open tab had no changes of its own.
  assert.equal(second.store.open.find((d) => d.id === a.id)?.text, now.requests[0].text);
  assert.equal(openedText(open(second.store, service({ '/a': { post: operation('y') }, '/b': { post: operation('y') }, '/d': { post: operation('x') }, '/e': { post: operation('x') } })), 'orders'), 'orders: 1 with your changes left as they are.');
});

test('a tab with changes that are not saved keeps them', () => {
  const first = open(emptyStore(), service({ '/a': { post: operation('x') } })).store;
  const a = first.collections[0].requests[0];
  const typed = openDraft(first, { ...a, text: 'typed' });
  const after = open(typed, service({ '/a': { post: operation('y') } })).store;
  assert.equal(after.open.find((d) => d.id === a.id)?.text, 'typed');
});

test('a request is the same after it was kept without its secrets', () => {
  const paths = { '/a/{token}': { get: { parameters: [{ name: 'X-Api-Token', in: 'header', example: 'hunter2', required: true }, { name: 'token', in: 'path', example: 't' }] } } };
  const first = open(emptyStore(), service(paths));
  const back = kept(first.store);
  assert.doesNotMatch(JSON.stringify(back), /hunter2/);
  for (const r of back.collections[0].requests) assert.equal(printOf(r), r.made?.print);
});

test('the login given for the service is a secret variable its requests use', () => {
  const login = { user: '', password: '', token: 'hunter2' };
  const { store } = open(emptyStore(), service({ '/a': { get: {} } }, { login }));
  assert.equal(store.collections[0].requests[0].auth.token, '{{token}}');
  assert.deepEqual(store.environments.map((e) => [e.id === store.environment, e.name, e.vars]), [[true, 'orders', [{ on: true, key: 'token', value: 'hunter2', secret: true }]]]);
  assert.doesNotMatch(JSON.stringify(withoutSecrets(store)), /hunter2/);
  // A second service of the workspace uses the same environment.
  const both = open(store, service({ '/b': { get: {} } }, { source: 'shop/users', name: 'users', login: { user: 'ada', password: 'pw', token: '' } })).store;
  assert.equal(both.environments.length, 1);
  assert.deepEqual(both.environments[0].vars.map((v) => v.key), ['token', 'username', 'password']);
  assert.equal(both.collections.length, 2);
});
