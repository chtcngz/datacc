import assert from 'node:assert/strict';
import test from 'node:test';
import { findKept, keepPayload, keepRequest, keptPayload, keptSecretsOf, lastUsedFirst, pgConnectPayload, pgSource, redisSource, sourceOfSession, type KeptConnection } from '../src/keptSources.ts';
import { redisConnectPayload } from '../src/api.ts';
import type { KafkaConnectPayload, NatsConnectPayload } from '../src/types.ts';

const pg: KeptConnection = {
  id: 'one',
  engine: 'postgres',
  name: 'shop',
  at: 5,
  data: { host: 'db', port: 5432, user: 'ann', database: 'shop', sslMode: 'require', color: 'rose' },
  secrets: ['password'],
};

test('a kept data source asks for its hidden password by name only', () => {
  const ds = pgSource(pg);
  assert.equal(ds.password, '');
  assert.equal(ds.color, 'rose');
  assert.deepEqual(keptSecretsOf(ds), { keptId: 'one', keptSecrets: ['password'] });
  assert.equal(pgConnectPayload(ds, true).keptId, 'one');
  assert.equal(pgConnectPayload(ds, false).keptId, undefined, 'not to a datacc that keeps nothing');
  assert.equal(pgConnectPayload({ ...ds, password: 'new', useCurrentPassword: false }, true).keptId, undefined);
  assert.equal(pgConnectPayload({ ...ds, transient: true }, true).keptId, undefined);
  assert.equal(pgSource({ ...pg, secrets: [] }).useCurrentPassword, false);
});

test('a copy asks with the id of what it was copied from', () => {
  const copy = { ...pgSource(pg), id: 'two', secretsFrom: 'one' };
  assert.equal(pgConnectPayload(copy, true).keptId, 'one');
  assert.equal(keepRequest('postgres', copy).from, 'one');
});

test('what is kept of a data source', () => {
  const ds = pgSource(pg);
  const same = keepRequest('postgres', { ...ds, serverVersion: '16', usedAt: 1 });
  assert.deepEqual(same.keep, ['password']);
  for (const field of ['id', 'name', 'serverVersion', 'usedAt', 'useCurrentPassword']) assert.ok(!(field in same.data), field);
  assert.equal(keepRequest('postgres', { ...ds, password: 'new' }).data.password, 'new');
  const without = keepRequest('postgres', { ...ds, password: 'new', savePassword: false });
  assert.equal(without.data.password, '');
  assert.deepEqual(keepRequest('postgres', { ...ds, savePassword: false }).keep, []);
});

test('the certificates of a kept Redis', () => {
  const ds = redisSource({ id: 'r', engine: 'redis', name: 'cache', at: 0, data: { host: 'c', port: 6379, tls: true }, secrets: ['password', 'tlsCert', 'tlsKey'] });
  assert.deepEqual(redisConnectPayload(ds, true).keptSecrets, ['password', 'tlsCert', 'tlsKey']);
  assert.deepEqual(redisConnectPayload({ ...ds, useCurrentTls: false }, true).keptSecrets, ['password']);
  assert.equal(redisConnectPayload(ds).keptId, undefined);
});

test('a session is found among the kept', () => {
  const list = [pgSource(pg), pgSource({ ...pg, id: 'two', data: { ...pg.data, database: 'other' } })];
  const session = { host: 'db', port: 5432, user: 'ann' };
  assert.equal(sourceOfSession(list, { ...session, database: 'other' })?.id, 'two');
  assert.equal(sourceOfSession(list, { ...session, database: 'new' })?.id, 'one');
  assert.equal(sourceOfSession(list, { ...session, user: 'bob' }), undefined);
  assert.equal(findKept([pg], 'postgres', { ...session, database: 'new' }), undefined);
});

test('Kafka and NATS from the form', () => {
  const form: KafkaConnectPayload = { brokers: 'k:9092', tls: true, mechanism: 'PLAIN', username: 'u', password: 'p', manage: true, keepSecrets: true };
  const first = keepPayload('kafka', form, undefined);
  assert.equal(first.name, 'k:9092');
  assert.ok(!('keepSecrets' in first.data));
  const before: KeptConnection = { id: 'k', engine: 'kafka', name: 'mine', at: 0, data: {}, secrets: ['password', 'key'] };
  const again = keepPayload('kafka', { ...form, password: '' }, before);
  assert.equal(again.name, 'mine');
  assert.deepEqual(again.keep, ['password'], 'the key of mTLS is not wanted any more');
  assert.deepEqual(keepPayload('kafka', { ...form, password: '', keepSecrets: false }, before).keep, []);

  const nats: NatsConnectPayload = { host: 'n', port: 4222, domain: '', login: 'token', token: '', tls: false, write: true, keepSecrets: true };
  const kept = keepPayload('nats', nats, { ...before, engine: 'nats', secrets: ['token', 'password', 'key'] });
  assert.deepEqual(kept.keep, ['token']);
  assert.equal(kept.data.write, false, 'the permission to change is given anew each time');

  const open = keptPayload({ ...before, data: { brokers: 'k:9092' } });
  assert.deepEqual([open.keptId, open.keptSecrets, open.keepSecrets], ['k', ['password', 'key'], false]);
});

test('the last used first', () => {
  const list = [pg, { ...pg, id: 'two', at: 9 }, { ...pg, id: 'three', engine: 'redis' as const, at: 20 }];
  assert.deepEqual(lastUsedFirst(list, 'postgres').map((k) => k.id), ['two', 'one']);
  assert.equal(lastUsedFirst(list)[0].id, 'three');
});
