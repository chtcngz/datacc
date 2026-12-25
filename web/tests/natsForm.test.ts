import assert from 'node:assert/strict';
import test from 'node:test';
import {
  changeNats,
  EMPTY_NATS,
  endpointName,
  natsConnectProblem,
  natsFieldsOf,
  natsKept,
  natsPayload,
  readEndpoints,
  rememberEndpoint,
} from '../src/natsForm.ts';
import type { NatsSession } from '../src/types.ts';

const session: NatsSession = {
  connected: true, autoConnected: false, host: 'nats.example', port: 4222, domain: '', tls: true, first: false,
  customCa: true, clientCert: false, login: 'user', user: 'u', write: true,
};
const creds = '-----BEGIN NATS USER JWT-----\na\n------END NATS USER JWT------\n-----BEGIN USER NKEY SEED-----\nb\n------END USER NKEY SEED------';

test('only what is on screen is sent', () => {
  const p = natsPayload({ ...EMPTY_NATS, host: ' nats://a.example ', login: 'token', token: 't', user: 'left', password: 'over', ca: 'x' }, null);
  assert.deepEqual(p, { host: 'a.example', port: 4222, domain: '', login: 'token', token: 't', tls: false, write: false, keepSecrets: true });
  const ip6 = natsPayload({ ...EMPTY_NATS, host: '[::1]' }, null);
  assert.equal(typeof ip6 === 'string' ? ip6 : ip6.host, '::1');
});

test('what is wrong with the form is said before anything is sent', () => {
  const bad: [Partial<typeof EMPTY_NATS>, RegExp][] = [
    [{ host: '' }, /Enter a host/], [{ host: 'u:p@a' }, /without a login/], [{ host: 'a:4222' }, /own field/],
    [{ port: '0' }, /Port/], [{ port: '' }, /Port/], [{ domain: 'a.b' }, /domain/],
    [{ login: 'user' }, /user/], [{ login: 'token' }, /token/], [{ login: 'creds' }, /creds/],
    [{ login: 'creds', creds: '/home/a.creds' }, /not the content/], [{ tls: true, cert: 'x' }, /private key/],
  ];
  for (const [patch, want] of bad) assert.match(String(natsPayload({ ...EMPTY_NATS, ...patch }, null)), want);
  assert.equal(typeof natsPayload({ ...EMPTY_NATS, login: 'creds', creds }, null), 'object');
});

test('another server gets neither the login nor the permission typed for this one', () => {
  const f = { ...EMPTY_NATS, host: 'a', login: 'user' as const, user: 'u', password: 'p', ca: 'c', write: true };
  for (const patch of [{ host: 'b' }, { port: '1' }, { domain: 'D' }, { tls: true }]) {
    const next = changeNats(f, patch);
    assert.deepEqual([next.password, next.ca, next.write], ['', '', false]);
  }
  assert.equal(changeNats(f, { user: 'v' }).password, 'p');
  assert.equal(changeNats(f, { host: 'a' }).password, 'p');
});

test('the form of an open connection has no secret and says what the server kept', () => {
  const f = natsFieldsOf(session);
  assert.deepEqual([f.host, f.user, f.password, f.write], ['nats.example', 'u', '', true]);
  assert.deepEqual(natsKept(f, session), { login: true, ca: true, cert: false });
  assert.equal(natsKept({ ...f, user: 'v' }, session).login, false);
  assert.equal(natsKept({ ...f, host: 'other' }, session).ca, false);
  assert.equal(natsKept({ ...f, keep: false }, session).login, false);
  assert.equal(natsFieldsOf({ ...session, host: '' }), EMPTY_NATS);
});

test('a container hears that 127.0.0.1 is the container', () => {
  assert.match(natsConnectProblem('connection', EMPTY_NATS), /host\.docker\.internal/);
  assert.doesNotMatch(natsConnectProblem('connection', { ...EMPTY_NATS, host: 'a' }), /docker/);
  assert.match(natsConnectProblem('auth', EMPTY_NATS), /requires a login/);
});

test('remembered servers hold an address and nothing else', () => {
  let list = rememberEndpoint([], session);
  assert.deepEqual(list, [{ host: 'nats.example', port: 4222, domain: '', tls: true, first: false }]);
  list = rememberEndpoint(list, { ...session, host: 'b', domain: 'D', tls: false });
  list = rememberEndpoint(list, session);
  assert.deepEqual(list.map(endpointName), ['nats.example:4222 TLS', 'b:4222 / D']);
  assert.equal(endpointName({ ...list[0], host: '::1' }), '[::1]:4222 TLS');
  assert.deepEqual(readEndpoints([{ host: 'a', port: 1, password: 'p', tls: 'yes' }, null, { host: 'b' }]), [
    { host: 'a', port: 1, domain: '', tls: false, first: false },
  ]);
  assert.deepEqual(readEndpoints('x'), []);
});
