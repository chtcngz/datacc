import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { cookiesOf, findAll, findPath, hexText, jsonTable, type JsonNode } from '../src/httpAnswer.ts';

const context = vm.createContext({});
vm.runInContext(readFileSync(new URL('../public/panels/json-view.js', import.meta.url), 'utf8'), context);
const view = context.JsonView as { parse(text: string): JsonNode; format(node: JsonNode): string };

test('cookies: what the answer says, and what it leaves to the address', () => {
  const headers = [
    { name: 'Set-Cookie', value: 'sid=a=b; Path=/; HttpOnly; Secure; SameSite=Lax; Expires=Wed, 21 Oct 2026 07:28:00 GMT' },
    { name: 'set-cookie', value: 'x=1; Domain=.a.test; Max-Age=60' },
    { name: 'Other', value: 'y=2' },
  ];
  const [sid, x, ...more] = cookiesOf(headers, 'https://api.a.test/v1/login?x=1');
  assert.deepEqual(sid, { name: 'sid', value: 'a=b', domain: 'api.a.test', path: '/', expires: 'Wed, 21 Oct 2026 07:28:00 GMT', httpOnly: true, secure: true, sameSite: 'Lax' });
  assert.deepEqual([x.domain, x.path, x.expires, x.httpOnly], ['a.test', '/v1', 'in 60 s', false]);
  assert.deepEqual(more, []);
});

const shop = '{"items":[{"sku":"A","price":10,"id":12345678901234567890},{"sku":"B","price":60.50,"in":{"sku":"C"}},{"sku":"D"}],"total":3,"a b":null}';
const find = (path: string) => {
  const found = findPath(view.parse(shop), path);
  return typeof found === 'string' ? found : found.map((n) => view.format(n));
};

test('a filter finds values as they were written', () => {
  const cases: Record<string, string[]> = {
    '$': [view.format(view.parse(shop))],
    '$.total': ['3'],
    'total': ['3'],
    "$['a b']": ['null'],
    '$.items[*].sku': ['"A"', '"B"', '"D"'],
    '$.items[0].id': ['12345678901234567890'],
    '$.items[-1].sku': ['"D"'],
    '$.items[1:].sku': ['"B"', '"D"'],
    '$.items[:-1].sku': ['"A"', '"B"'],
    '$..sku': ['"A"', '"B"', '"D"', '"C"'],
    '$.items[?(@.price > 50)].sku': ['"B"'],
    "$.items[?(@.sku == 'A')].price": ['10'],
    '$.items[?(@.price)].sku': ['"A"', '"B"'],
    '$.items[?(@.price != 10)].sku': ['"B"', '"D"'],
    '$.nothing': [],
  };
  for (const [path, want] of Object.entries(cases)) assert.deepEqual([...find(path)].sort(), [...want].sort(), path);
  assert.match(String(find('$.items[')), /Not understood from here on: \[/);
});

test('JSON as a table', () => {
  const table = jsonTable(view.parse('{"items":[{"a":1,"b":{"c":[1,"x"]}},{"a":"2","d":null}],"total":2}'));
  // The lists come from the other realm of vm.
  assert.deepEqual(structuredClone(table), { columns: ['a', 'b', 'd'], rows: [['1', '{"c": [1, x]}', ''], ['2', '', 'null']], count: 2 });
  assert.deepEqual(structuredClone(jsonTable(view.parse('{"a":1}'))), { columns: ['Name', 'Value'], rows: [['a', '1']], count: 1 });
  assert.deepEqual(structuredClone(jsonTable(view.parse('[1,2,3]'), 2)), { columns: ['Value'], rows: [['1'], ['2']], count: 3 });
  assert.equal(jsonTable(view.parse('[]')), null);
});

test('bytes and places', () => {
  assert.equal(hexText(new Uint8Array([72, 105, 0])), `00000000  48 69 00${' '.repeat(39)}  Hi.`);
  assert.deepEqual(findAll('İa.A a+', 'A'), [1, 3, 5]);
  assert.deepEqual(findAll('a.b', '.'), [1]);
  assert.deepEqual(findAll('aaaa', 'a', 2), [0, 1]);
  assert.deepEqual(findAll('a', ''), []);
});
