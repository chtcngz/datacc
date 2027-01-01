import assert from 'node:assert/strict';
import test from 'node:test';
import { buildRequest } from '../src/httpRequest.ts';
import { readImport } from '../src/httpStore.ts';
import { readOpenApi } from '../src/openApi.ts';

const api = (paths: object, more: object = {}) => ({ openapi: '3.1.0', info: { title: 'Shop' }, paths, ...more });
const one = (operation: object, more: object = {}, base = 'http://orders:8080') => {
  const found = readOpenApi(api({ '/orders': { post: operation } }, more), base);
  assert.ok(found);
  return found.requests[0].draft;
};
const body = (schema: unknown, type = 'application/json') => ({ requestBody: { content: { [type]: { schema } } } });

// What springdoc 2.8 writes for a small service with a context path.
const springdoc = api(
  {
    '/orders': { post: { tags: ['order-controller'], operationId: 'add', ...body({ $ref: '#/components/schemas/Order' }), responses: {} } },
    '/orders/{id}': {
      get: {
        tags: ['order-controller'],
        operationId: 'get',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'integer', format: 'int64' } },
          { name: 'lang', in: 'query', required: false, schema: { type: 'string' } },
        ],
      },
    },
  },
  {
    servers: [{ url: 'http://localhost:9102/ctx', description: 'Generated server url' }],
    components: { schemas: { Order: { type: 'object', properties: { customer: { type: 'string' }, quantity: { type: 'integer', format: 'int32' } } } } },
  },
);

test('a Spring service: folders, bodies, the address datacc reaches it at', () => {
  const found = readOpenApi(springdoc, 'http://orders:8080/');
  assert.deepEqual(found?.requests.map((r) => r.key), ['POST /orders', 'GET /orders/{id}']);
  const [add, get] = found!.requests.map((r) => r.draft);
  assert.equal(add.url, 'http://orders:8080/ctx/orders');
  assert.equal(add.folder, 'order-controller');
  assert.equal(add.name, '/orders');
  assert.equal(add.bodyType, 'json');
  assert.deepEqual(JSON.parse(add.text), { customer: 'string', quantity: 0 });
  assert.deepEqual(get.path, [{ on: true, key: 'id', value: '', note: 'integer, required' }]);
  assert.deepEqual(get.params, [{ on: false, key: 'lang', value: '', note: 'string' }]);
  assert.equal(get.bodyType, 'none');
  assert.deepEqual(found!.variables, []);
});

test('an example follows the schema, and one that is in itself ends', () => {
  const schemas = { Node: { type: 'object', properties: { name: { type: 'string', example: 'root' }, children: { type: 'array', items: { $ref: '#/components/schemas/Node' } } } } };
  const text = (schema: unknown) => JSON.parse(one(body(schema), { components: { schemas } }).text);
  assert.deepEqual(text({ $ref: '#/components/schemas/Node' }), { name: 'root', children: [] });
  assert.deepEqual(text({ allOf: [{ $ref: '#/components/schemas/Node' }, { properties: { at: { type: 'string', format: 'date-time' } } }] }), { name: 'root', children: [], at: '2026-01-01T12:00:00Z' });
  assert.deepEqual(text({ type: 'object', properties: { id: { type: 'integer', readOnly: true }, kind: { enum: ['A', 'B'] }, on: { type: 'boolean' }, maybe: { type: ['null', 'string'] } } }), { kind: 'A', on: true, maybe: 'string' });
  assert.deepEqual(text({ type: 'object', additionalProperties: { type: 'integer' } }), { key: 0 });
  assert.deepEqual(text({ oneOf: [{ type: 'null' }, { type: 'array', items: { type: 'number', minimum: 2 } }] }), [2]);
  // Each level holds the next one eight times: written out, it has no end.
  const wide = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`L${i}`, { type: 'object', properties: Object.fromEntries(Array.from({ length: 8 }, (_, j) => [`p${j}`, { $ref: `#/components/schemas/L${i + 1}` }])) }]));
  assert.ok(one(body({ $ref: '#/components/schemas/L0' }), { components: { schemas: wide } }).text.length < 1 << 20);
});

test('bodies that are not JSON', () => {
  const upload = one(body({ type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' }, title: { type: 'string', default: 'x' } } }, 'multipart/form-data'));
  assert.equal(upload.bodyType, 'multipart');
  assert.deepEqual(upload.form.map((r) => [r.on, r.key, r.value, Boolean(r.file)]), [[true, 'file', '', true], [false, 'title', 'x', false]]);
  assert.equal(one(body({ properties: { a: { type: 'string' } } }, 'application/x-www-form-urlencoded')).bodyType, 'form');
  assert.equal(one(body({ type: 'string' }, 'application/xml')).textKind, 'xml');
  assert.equal(one(body({ type: 'string', format: 'binary' }, 'application/octet-stream')).bodyType, 'file');
  assert.deepEqual(one(body({ type: 'object' }, 'application/vnd.shop.v1+json')).headers.map((h) => h.value), ['application/vnd.shop.v1+json']);
});

test('the login a document asks for becomes variables', () => {
  const securitySchemes = { jwt: { type: 'http', scheme: 'bearer' }, key: { type: 'apiKey', in: 'header', name: 'X-Key' } };
  const found = readOpenApi(api({ '/a': { get: {} }, '/b': { get: { security: [] } }, '/c': { get: { security: [{ key: [] }] } } }, { security: [{ jwt: [] }], components: { securitySchemes } }));
  assert.deepEqual(found?.requests.map((r) => [r.draft.auth.type, r.draft.auth.token || r.draft.auth.keyValue]), [['bearer', '{{token}}'], ['none', ''], ['key', '{{apiKey}}']]);
  assert.deepEqual(found?.variables.map((v) => [v.key, Boolean(v.secret)]), [['baseUrl', false], ['token', true], ['apiKey', true]]);
});

test('Swagger 2, as older Spring services write it', () => {
  const found = readOpenApi({
    swagger: '2.0', host: 'localhost:8080', basePath: '/api/', paths: {
      '/o/{id}': { parameters: [{ name: 'id', in: 'path', required: true, type: 'string' }], put: { parameters: [{ in: 'body', name: 'o', schema: { type: 'object', properties: { a: { type: 'string' } } } }] } },
      '/f': { post: { consumes: ['multipart/form-data'], parameters: [{ in: 'formData', name: 'file', type: 'file', required: true }] } },
    },
  });
  const [put, file] = found!.requests.map((r) => r.draft);
  assert.equal(put.url, 'http://localhost:8080/api/o/{id}');
  assert.deepEqual([put.path?.[0].key, JSON.parse(put.text)], ['id', { a: 'string' }]);
  assert.deepEqual([file.bodyType, Boolean(file.form[0].file)], ['multipart', true]);
});

test('a document from a file is imported, and nonsense does no harm', () => {
  const found = readImport(JSON.stringify(springdoc));
  assert.ok(typeof found !== 'string');
  assert.deepEqual([found.collections[0].name, found.collections[0].requests.length, found.environments.length], ['Shop', 2, 0]);
  for (const v of [null, [], {}, { openapi: '3.0.0' }, { openapi: '4.0.0', paths: {} }]) assert.equal(readOpenApi(v), null);
  const odd = readOpenApi(api({ x: 1, '/a': null, '/b': { get: 5, post: { parameters: 'no', requestBody: { $ref: '#/nowhere' }, tags: [1] } }, '/c': { $ref: '#/paths/~1c' } }));
  assert.deepEqual([odd?.requests.length, odd?.skipped], [1, 1]);
  assert.equal(typeof buildRequest(odd!.requests[0].draft, { baseUrl: 'a.test' }), 'object');
});
