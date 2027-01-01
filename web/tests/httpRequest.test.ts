import assert from 'node:assert/strict';
import test from 'node:test';
import { addressOf, buildRequest, fillIn, fromCurl, jsonParts, newDraft, NO_AUTH, pathRows, prettyJson, readAddress, rowsToText, sizeText, textToRows, toCurl, type HttpDraft, type HttpRow } from '../src/httpRequest.ts';

const row = (key: string, value: string, more: Partial<HttpRow> = {}): HttpRow => ({ on: true, key, value, ...more });
const build = (patch: Partial<HttpDraft>, vars: Record<string, string> = {}) => {
  const built = buildRequest(newDraft(patch), vars);
  assert.notEqual(typeof built, 'string', String(built));
  return built as Exclude<typeof built, string>;
};
const curl = (text: string) => {
  const read = fromCurl(text);
  assert.notEqual(typeof read, 'string', String(read));
  return read as Exclude<typeof read, string>;
};

test('an environment fills in the address, headers, login and body', () => {
  const { payload, missing } = build(
    { method: 'post', url: '{{base}}/orders?x=1', params: [row('q', 'a b&{{ who }}'), row('off', '1', { on: false })], headers: [row('X-Env', '{{env}}')], auth: { ...NO_AUTH, type: 'bearer', token: '{{token}}' }, bodyType: 'json', text: '{"who":"{{who}}"}' },
    { base: 'https://api.test', who: 'ayşe', token: 't1' },
  );
  assert.equal(payload.method, 'POST');
  assert.equal(payload.url, 'https://api.test/orders?x=1&q=a%20b%26ay%C5%9Fe');
  assert.deepEqual(payload.headers, [
    { name: 'X-Env', value: '{{env}}' },
    { name: 'Authorization', value: 'Bearer t1' },
    { name: 'Content-Type', value: 'application/json' },
  ]);
  assert.equal(payload.text, '{"who":"ayşe"}');
  assert.deepEqual(missing, ['env']);
});

test('names of Object are no variables', () => assert.equal(fillIn('{{constructor}}', {}), '{{constructor}}'));

test('an address without http is taken as http, other kinds are refused', () => {
  assert.equal(build({ url: 'localhost:8080/a' }).payload.url, 'http://localhost:8080/a');
  assert.match(String(buildRequest(newDraft({ url: 'file:///etc/passwd' }), {})), /Only http/);
  assert.match(String(buildRequest(newDraft(), {})), /Enter an address/);
  assert.match(String(buildRequest(newDraft({ url: 'http://a b' }), {})), /not a valid address/);
});

test('a header with a line break is refused', () => {
  assert.match(String(buildRequest(newDraft({ url: 'a.test', headers: [row('X', '{{v}}')] }), { v: 'a\r\nB: c' })), /header X/);
});

test('logins: Basic in UTF-8, a key in the address', () => {
  const basic = build({ url: 'a.test', auth: { ...NO_AUTH, type: 'basic', user: 'ş', password: 'p:1' } }).payload;
  assert.equal(basic.headers[0].value, `Basic ${Buffer.from('ş:p:1').toString('base64')}`);
  assert.equal(build({ url: 'a.test', auth: { ...NO_AUTH, type: 'key', keyName: 'k', keyValue: 'a+b', keyIn: 'query' } }).payload.url, 'http://a.test/?k=a%2Bb');
});

test('forms and files', () => {
  assert.equal(build({ url: 'a.test', bodyType: 'form', form: [row('a', '1 2'), row('b', 'ş')] }).payload.text, 'a=1+2&b=%C5%9F');
  const file = { name: 'a.txt', type: 'text/plain', data: 'aGk=' };
  assert.deepEqual(build({ url: 'a.test', bodyType: 'multipart', form: [row('f', '', { file }), row('n', '1')] }).payload.parts, [
    { name: 'f', file: 'a.txt', type: 'text/plain', data: 'aGk=' },
    { name: 'n', value: '1' },
  ]);
  assert.match(String(buildRequest(newDraft({ url: 'a.test', bodyType: 'file', file: { ...file, data: '' } }), {})), /a\.txt again/);
});

test('the wait is between 1 and 300 seconds', () => {
  assert.equal(build({ url: 'a.test', timeoutSec: 9999 }).payload.timeoutMs, 300_000);
  assert.equal(build({ url: 'a.test', timeoutSec: Number.NaN }).payload.timeoutMs, 30_000);
});

test("curl as a browser copies it", () => {
  const { draft, notes } = curl(`curl 'https://api.test/v1/items?a=1' \\
  -H 'accept: application/json' \\
  -H 'content-type: application/json' \\
  -b 'sid=1; x=2' \\
  --data-raw $'{"name":"it\\'s \\u015f"}' \\
  --compressed --insecure -L`);
  assert.equal(draft.method, 'POST');
  assert.equal(draft.url, 'https://api.test/v1/items?a=1');
  assert.equal(draft.bodyType, 'json');
  assert.equal(draft.text, '{"name":"it\'s ş"}');
  assert.deepEqual(draft.headers.map((h) => [h.key, h.value]), [['accept', 'application/json'], ['content-type', 'application/json'], ['Cookie', 'sid=1; x=2']]);
  assert.equal(draft.skipVerify, true);
  assert.equal(draft.noRedirects, false);
  assert.deepEqual(notes, []);
});

test('curl by hand', () => {
  const a = curl('curl -sSXPUT -u me:p:w -d a=1 -d b=2 http://x.test/');
  assert.equal(a.draft.method, 'PUT');
  assert.deepEqual([a.draft.auth.type, a.draft.auth.user, a.draft.auth.password], ['basic', 'me', 'p:w']);
  assert.equal(a.draft.text, 'a=1&b=2');
  assert.equal(a.draft.noRedirects, true);
  assert.equal(curl('curl -G "http://x.test/s" --data-urlencode "q=a b"').draft.url, 'http://x.test/s?q=a%20b');
  const f = curl('curl -F "doc=@/tmp/a.pdf;type=application/pdf" -F n=1 x.test');
  assert.deepEqual(f.draft.form[0].file, { name: 'a.pdf', type: 'application/pdf', data: '' });
  assert.equal(f.notes.length, 1);
  assert.match(String(fromCurl("curl 'http://x.test")), /quote/);
  assert.match(String(fromCurl('wget x')), /not a curl/);
  assert.match(String(fromCurl('curl -s')), /no address/);
});

test('a request survives the way to curl and back', () => {
  const { payload } = build({ method: 'PATCH', url: 'https://x.test/a?b=1', headers: [row('X-A', "it's")], bodyType: 'json', text: '{"a":"\'$HOME"}', skipVerify: true });
  const again = build(curl(toCurl(payload)).draft).payload;
  assert.deepEqual({ ...again, timeoutMs: 0 }, { ...payload, timeoutMs: 0 });
});

test('JSON is formatted without touching its values', () => {
  assert.equal(prettyJson('{"id":12345678901234567890,"e":[],"o":{},"a":[1.0,"x,\\"{"]}'), '{\n  "id": 12345678901234567890,\n  "e": [],\n  "o": {},\n  "a": [\n    1.0,\n    "x,\\"{"\n  ]\n}');
  assert.equal(prettyJson('nope'), null);
  const parts = jsonParts('{\n  "a": "b",\n  "n": -1.5e3,\n  "t": true\n}');
  assert.equal(parts.map((p) => p.text).join(''), '{\n  "a": "b",\n  "n": -1.5e3,\n  "t": true\n}');
  assert.deepEqual(parts.filter((p) => p.kind).map((p) => p.kind), ['key', 'string', 'key', 'number', 'key', 'word']);
});

test('sizes', () => assert.deepEqual([sizeText(12), sizeText(2048), sizeText(3 << 20)], ['12 B', '2.0 KB', '3.0 MB']));

test('the address and the params are two views of the same thing', () => {
  // What is typed stays under the cursor as it is, whatever it is.
  const typed = ['', 'x', 'x?', 'x?a', 'x?a=', 'x?a=1&', 'x?a=1&&b', 'x??a', 'x?a=1#h', 'x?#h', 'x#h?a=1', '{{base}}/o?q={{who}}&p=%C5%9F+1%', 'x?a=b=c'];
  const off = row('off', '1', { on: false, note: 'n' });
  for (const text of typed) {
    const read = readAddress(text, [off]);
    assert.equal(addressOf(read), text);
    assert.deepEqual(read.params[0], off, text);
    assert.equal(addressOf(readAddress(text, read.params)), text, 'twice');
  }
  const read = readAddress('x?a=1&b=%C5%9F+2', []);
  assert.equal(read.url, 'x');
  assert.deepEqual(read.params.map((p) => [p.key, p.value]), [['a', '1'], ['b', 'ş 2']]);
  assert.equal(addressOf({ url: 'x', params: [row('q', 'a b&{{who}}'), off] }), 'x?q=a%20b%26{{who}}');
});

test('a description stays with its param while the address is typed', () => {
  const had = [row('a', '1', { note: 'first' }), row('off', '1', { on: false }), row('b', '2', { note: 'second' })];
  const next = readAddress('x?a=1&b=23', had).params;
  assert.deepEqual(next.map((p) => [p.key, p.value, p.note]), [['a', '1', 'first'], ['off', '1', undefined], ['b', '23', 'second']]);
  assert.deepEqual(readAddress('x?b=2', had).params.map((p) => [p.key, p.note]), [['b', 'second'], ['off', undefined]]);
});

test('what is typed in the address is sent as it is, a row of the table escaped', () => {
  const typed = readAddress('http://a.test/s?q=a+b&x=%2F', []);
  assert.equal(build({ ...typed, params: [...typed.params, row('r', '%2F+')] }).payload.url, 'http://a.test/s?q=a+b&x=%2F&r=%252F%2B');
});

test('rows as one text and back', () => {
  const rows = [row('Accept', 'a/b', { note: 'n' }), row('X', 'http://y:1', { on: false }), row('gone', '')];
  const text = rowsToText(rows);
  assert.equal(text, 'Accept: a/b\n// X: http://y:1\ngone: ');
  assert.deepEqual(textToRows(text, rows), rows);
  assert.deepEqual(textToRows('Accept: c\n\n//New:1\nbare', rows), [row('Accept', 'c', { note: 'n' }), row('New', '1', { on: false }), row('bare', '')]);
  const typed = readAddress('x?a=1+2', []).params;
  assert.equal(textToRows('a: 3', typed)[0].raw, undefined, 'no longer what the address says');
});

test('a GraphQL body: the query, its variables as they are written', () => {
  const { payload } = build({ url: 'a.test', method: 'POST', bodyType: 'graphql', text: 'query { a(id: "{{id}}") }', variables: '{"n": 12345678901234567890}' }, { id: '7' });
  assert.equal(payload.text, '{"query":"query { a(id: \\"7\\") }","variables":{\n  "n": 12345678901234567890\n}}');
  assert.deepEqual(payload.headers, [{ name: 'Content-Type', value: 'application/json' }]);
  assert.match(String(buildRequest(newDraft({ url: 'a.test', bodyType: 'graphql', text: '{a}', variables: '[1]' }), {})), /not a JSON object/);
  assert.match(String(buildRequest(newDraft({ url: 'a.test', bodyType: 'graphql' }), {})), /Write a GraphQL query/);
});

test('XML and other texts are sent with their type', () => {
  assert.equal(build({ url: 'a.test', bodyType: 'text', text: '<a/>', textKind: 'xml' }).payload.headers[0].value, 'application/xml');
  assert.equal(build({ url: 'a.test', bodyType: 'text', text: 'a' }).payload.headers[0].value, 'text/plain; charset=utf-8');
});

test('a {name} in the address takes its value from the path rows', () => {
  const url = '{{base}}/orders/{id}/items/{sku}?x={y}';
  const path = [row('id', '{{one}}'), row('sku', 'a/b {id}')];
  assert.equal(build({ url, path }, { base: 'http://a.test', one: '7' }).payload.url, 'http://a.test/orders/7/items/a%2Fb%20%7Bid%7D?x={y}');
  assert.deepEqual(pathRows({ url, path: [row('sku', 'a')] }), [row('id', ''), row('sku', 'a')]);
  assert.match(String(buildRequest(newDraft({ url, path: [row('id', '1')] }), {})), /^Give sku a value/);
  assert.deepEqual(pathRows({ url: 'http://a.test/{{base}}/x' }), []);
});
