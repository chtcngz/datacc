import assert from 'node:assert/strict';
import test from 'node:test';
import { fieldsFromFile, redisTlsOf } from '../src/redisTls.ts';

const pem = (type: string, body: string) => `-----BEGIN ${type}-----\n${body}\n-----END ${type}-----`;

test('only what is filled in is sent', () => {
  assert.deepEqual(redisTlsOf({}), {});
  assert.deepEqual(redisTlsOf({ tlsCa: ' ', tlsServerName: ' redis.internal ', useCurrentTls: false }), { tlsServerName: 'redis.internal' });
  assert.deepEqual(redisTlsOf({ useCurrentTls: true, tlsCa: 'x' }), { tlsCa: 'x', useCurrentTls: true });
});

test('a file with the certificate and its key fills both', () => {
  const [a, b, key] = [pem('CERTIFICATE', 'a'), pem('CERTIFICATE', 'b'), pem('RSA PRIVATE KEY', 'k')];
  const file = `subject=me\n${key}\r\n${a}\nissuer=x\n${b}\n`;
  assert.deepEqual(fieldsFromFile('tlsCert', file), { tlsCert: `${a}\n${b}`, tlsKey: key });
  assert.deepEqual(fieldsFromFile('tlsCa', file), { tlsCa: `${a}\n${b}` });
  assert.deepEqual(fieldsFromFile('tlsKey', file), { tlsKey: key });
  assert.deepEqual(fieldsFromFile('tlsCert', a), { tlsCert: a });
});

test('a file without what the field needs is refused', () => {
  assert.equal(typeof fieldsFromFile('tlsCa', 'binary'), 'string');
  assert.equal(typeof fieldsFromFile('tlsKey', pem('CERTIFICATE', 'a')), 'string');
});
