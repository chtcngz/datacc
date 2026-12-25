import assert from 'node:assert/strict';
import test from 'node:test';
import { newDraft, NO_AUTH } from '../src/httpRequest.ts';
import {
  addImport, addPast, closeDraft, emptyStore, environmentToPostman, fromHost, isDirty, MAX_HISTORY, openDraft, readImport, readStore, saveDraft, toPostman, variablesOf, withoutFiles, withoutSecrets,
} from '../src/httpStore.ts';

const read = (value: unknown) => {
  const found = readImport(JSON.stringify(value));
  assert.notEqual(typeof found, 'string', String(found));
  return found as Exclude<typeof found, string>;
};

test('a saved store is read back as it was, and nonsense does no harm', () => {
  const d = newDraft({ url: 'a.test', headers: [{ on: false, key: 'a', value: 'b' }] });
  const store = saveDraft({ ...openDraft(emptyStore(), d), collections: [{ id: 'c', name: 'C', requests: [] }] }, d, 'c');
  assert.deepEqual(readStore(JSON.parse(JSON.stringify(store))), store);
  assert.equal(readStore(null), null);
  assert.equal(readStore([]), null);
  const odd = readStore({ collections: [1, { requests: [{ auth: 5, bodyType: 'x', headers: 'no' }] }], history: [{}, 4], active: 'gone' });
  assert.equal(odd?.collections[0].requests[0].bodyType, 'none');
  assert.equal(odd?.open.length, 1);
  assert.equal(odd?.active, odd?.open[0].id);
});

test('tabs: an untouched empty one gives its place, the last closed one leaves a new one', () => {
  const d = newDraft({ url: 'a.test' });
  let store = openDraft(emptyStore(), d);
  assert.deepEqual(store.open.map((o) => o.id), [d.id]);
  const e = newDraft({ url: 'b.test' });
  store = openDraft(store, e);
  store = closeDraft(store, e.id);
  assert.equal(store.active, d.id);
  store = closeDraft(store, d.id);
  assert.equal(store.open.length, 1);
  assert.equal(store.active, store.open[0].id);
});

test('a change is told until it is saved', () => {
  const d = newDraft({ url: 'a.test' });
  let store = { ...openDraft(emptyStore(), d), collections: [{ id: 'c', name: 'C', requests: [] }, { id: 'e', name: 'E', requests: [] }] };
  assert.equal(isDirty(store, d), true);
  store = saveDraft(store, d, 'c');
  assert.equal(isDirty(store, d), false);
  assert.equal(isDirty(store, { ...d, url: 'b.test' }), true);
  store = saveDraft(store, d, 'e');
  assert.deepEqual(store.collections.map((c) => c.requests.length), [0, 1]);
});

test('the history has an end', () => {
  let store = emptyStore();
  for (let i = 0; i < MAX_HISTORY + 5; i++) store = addPast(store, newDraft({ url: String(i) }), 200, 1);
  assert.equal(store.history.length, MAX_HISTORY);
  assert.equal(store.history[0].draft.url, String(MAX_HISTORY + 4));
});

test('files stay out of what is kept, secrets out of what leaves', () => {
  const d = newDraft({
    url: 'a.test',
    auth: { ...NO_AUTH, type: 'bearer', token: 'hunter2' },
    headers: [{ on: true, key: 'Authorization', value: 'Bearer hunter2' }, { on: true, key: 'X-Api-Key', value: '{{key}}' }],
    file: { name: 'a', type: '', data: 'aHVudGVyMg==' },
  });
  const store = {
    ...addPast(openDraft(emptyStore(), d), d, 200, 1),
    collections: [{ id: 'c', name: 'C', requests: [d] }],
    environments: [{ id: 'e', name: 'E', vars: [{ on: true, key: 'key', value: 'hunter2', secret: true }, { on: true, key: 'base', value: 'http://a' }] }],
    environment: 'e',
  };
  assert.deepEqual(variablesOf(store), { key: 'hunter2', base: 'http://a' });
  assert.doesNotMatch(JSON.stringify(withoutFiles(store)), /aHVudGVyMg/);
  const out = JSON.stringify([withoutSecrets(store), toPostman(store.collections[0]), environmentToPostman(store.environments[0])]);
  assert.doesNotMatch(out, /hunter2/);
  assert.match(out, /\{\{key\}\}/);
  assert.match(out, /http:\/\/a"/);
  // The copy comes back from the page around datacc: nothing typed here is lost by it.
  const back = readStore(JSON.parse(JSON.stringify(withoutSecrets(store))));
  assert.ok(back);
  assert.deepEqual(fromHost(store, back), store);
});

test('a change made in another datacc of the same page is taken over, the open tabs stay', () => {
  const mine = newDraft({ url: 'mine.test', auth: { ...NO_AUTH, type: 'basic', user: 'a', password: 'known' } });
  const here = { ...openDraft(emptyStore(), mine), collections: [{ id: 'c', name: 'C', requests: [mine] }] };
  const theirs = newDraft({ url: 'theirs.test' });
  const got = fromHost(here, { ...emptyStore(), collections: [{ id: 'c', name: 'New name', requests: [{ ...withoutSecrets(here).collections[0].requests[0], url: 'changed.test' }, theirs] }] });
  assert.equal(got.collections[0].name, 'New name');
  assert.deepEqual(got.collections[0].requests.map((r) => [r.url, r.auth.password]), [['changed.test', 'known'], ['theirs.test', '']]);
  assert.deepEqual([got.open, got.active], [here.open, here.active]);
  assert.deepEqual(fromHost(here, { ...here, collections: [] }).collections, [], 'removed there, removed here');
});

test('a Postman collection: folders, inherited login, bodies, variables, scripts', () => {
  const found = read({
    info: { name: 'Shop', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
    auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{t}}' }] },
    variable: [{ key: 'base', value: 'http://a.test' }],
    item: [
      {
        name: 'Orders',
        item: [
          {
            name: 'Create',
            event: [{ listen: 'test' }],
            request: {
              method: 'POST',
              url: { raw: '{{base}}/orders?x=1&y=2', query: [{ key: 'x', value: '1' }, { key: 'y', value: '2', disabled: true }] },
              header: [{ key: 'A', value: 'b' }],
              body: { mode: 'raw', raw: '{"a":1}', options: { raw: { language: 'json' } } },
            },
          },
          { name: 'Open', request: { method: 'GET', url: 'http://b.test', auth: { type: 'noauth' } } },
        ],
      },
      { name: 'Upload', request: { method: 'POST', url: 'u.test', body: { mode: 'formdata', formdata: [{ key: 'f', type: 'file', src: '/home/x/a.png' }] } } },
    ],
  });
  const [create, open, upload] = found.collections[0].requests;
  assert.equal(create.name, 'Orders / Create');
  assert.equal(create.url, '{{base}}/orders');
  assert.deepEqual(create.params.map((p) => p.on), [true, false]);
  assert.deepEqual([create.auth.type, create.auth.token, create.bodyType], ['bearer', '{{t}}', 'json']);
  assert.equal(open.auth.type, 'none');
  assert.equal(upload.form[0].file?.name, 'a.png');
  assert.equal(found.environments[0].vars[0].key, 'base');
  assert.match(found.notes[0], /1 script was left out/);
  const store = addImport(emptyStore(), found);
  assert.equal(store.collections.length, 1);
  assert.equal(store.environments.length, 1);
});

test('an export can be read again', () => {
  const d = newDraft({ name: 'R', method: 'PUT', url: 'http://a.test/x', params: [{ on: true, key: 'q', value: '1' }], headers: [{ on: false, key: 'H', value: 'v' }], bodyType: 'form', form: [{ on: true, key: 'a', value: 'b' }] });
  const [again] = read(toPostman({ id: 'c', name: 'C', requests: [d] })).collections[0].requests;
  assert.deepEqual({ ...again, id: '' }, { ...d, id: '' });
  const [env] = read(environmentToPostman({ id: 'e', name: 'E', vars: [{ on: true, key: 'a', value: 'b' }] })).environments;
  assert.deepEqual(env.vars, [{ on: true, key: 'a', value: 'b' }]);
});

test('other files are refused', () => {
  assert.match(String(readImport('{')), /not JSON/);
  assert.match(String(readImport('{"a":1}')), /neither/);
});
