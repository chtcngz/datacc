import assert from 'node:assert/strict';
import test from 'node:test';
import { connectSession, redisConnectPayload } from '../src/api.ts';
import { findKept, keepPayload, keepRequest, keptDetail, keptSecretsOf, pgConnectPayload, pgSource, sourceOfSession, type KeptConnection } from '../src/keptSources.ts';
import { changeSsh, hostKeyQuestion, keyFileProblem, noSsh, sameWay, sshCopy, sshOf, sshPayload, sshProblem } from '../src/ssh.ts';
import type { ConnectPayload, KafkaConnectPayload, SshFields } from '../src/types.ts';

const byPassword: SshFields = { sshHost: ' bastion ', sshUser: 'ada', sshAuth: 'password', sshPassword: 'pw', sshKey: 'left over' };

test('the tunnel in a request to connect', () => {
  assert.deepEqual(sshPayload({}), {});
  assert.deepEqual(sshPayload({ ...byPassword, ...noSsh() }), {}, 'switched off');
  assert.deepEqual(sshPayload(byPassword), { sshHost: 'bastion', sshPort: 22, sshUser: 'ada', sshAuth: 'password', sshPassword: 'pw' });
  assert.deepEqual(sshPayload({ sshHost: 'b', sshPort: 2222, sshUser: 'ada', sshAuth: 'key', sshKey: 'KEY\n', sshPassphrase: 'p' }), {
    sshHost: 'b', sshPort: 2222, sshUser: 'ada', sshAuth: 'key', sshKey: 'KEY', sshPassphrase: 'p',
  });
  assert.equal(sshPayload({ ...byPassword, useCurrentSsh: true }).useCurrentSsh, undefined, 'a typed password is the one to use');
  assert.equal(sshPayload(sshOf(byPassword)).useCurrentSsh, true);
  assert.equal(sshPayload(sshOf(byPassword)).sshPassword, '');
});

test('what is wrong with the form', () => {
  assert.equal(sshProblem({}), '');
  assert.equal(sshProblem(byPassword), '');
  assert.equal(sshProblem(sshOf(byPassword)), '');
  for (const [patch, said] of [
    [{ sshHost: '' }, /SSH host/], [{ sshHost: 'ada@bastion' }, /field of its own/], [{ sshPort: 70000 }, /port/], [{ sshUser: ' ' }, /user/],
    [{ sshPassword: '' }, /password/], [{ sshAuth: 'key', sshKey: '' }, /private key/],
  ] as [SshFields, RegExp][]) assert.match(sshProblem({ ...byPassword, ...patch }), said);
});

test('another SSH server or user does not get what is remembered', () => {
  const f = sshOf(byPassword);
  assert.equal({ ...f, ...changeSsh(f, { sshHost: 'other' }) }.useCurrentSsh, false);
  assert.equal({ ...f, ...changeSsh(f, { sshUser: 'bob' }) }.useCurrentSsh, false);
  assert.equal({ ...f, ...changeSsh(f, { sshPassword: 'x' }) }.useCurrentSsh, true);
});

test('files chosen as the key', () => {
  assert.equal(keyFileProblem('-----BEGIN OPENSSH PRIVATE KEY-----\nx'), '');
  assert.match(keyFileProblem('PuTTY-User-Key-File-3: ssh-ed25519'), /PuTTYgen/);
  assert.match(keyFileProblem('ssh-ed25519 AAAA ada@pc'), /public key/);
  assert.match(keyFileProblem('hello'), /no private key/);
});

const kept: KeptConnection = {
  id: 'one', engine: 'postgres', name: 'shop', at: 0,
  data: { host: 'db', port: 5432, user: 'ann', database: 'shop', sslMode: 'prefer', sshHost: 'bastion', sshPort: 22, sshUser: 'ada', sshAuth: 'key' },
  secrets: ['password', 'sshKey', 'sshPassphrase'],
};

test('a kept connection with a tunnel', () => {
  const ds = pgSource(kept);
  assert.deepEqual(keptSecretsOf(ds).keptSecrets, ['password', 'sshKey', 'sshPassphrase']);
  assert.equal(pgConnectPayload(ds, true).sshHost, 'bastion');
  assert.match(keptDetail(kept), /via bastion$/);

  const same = keepRequest('postgres', ds);
  assert.deepEqual(same.keep, ['password', 'sshKey', 'sshPassphrase']);
  assert.equal(same.data.sshPort, 22);
  assert.ok(!('useCurrentSsh' in same.data));
  const until = keepRequest('postgres', { ...ds, sshKey: 'KEY', savePassword: false });
  assert.deepEqual([until.keep, 'sshKey' in until.data, until.data.sshHost], [[], false, 'bastion'], 'no secret is saved');
  const off = keepRequest('postgres', { ...ds, ...noSsh() });
  assert.deepEqual([off.keep, 'sshHost' in off.data], [['password'], false]);
});

test('the same address behind an SSH server is another server', () => {
  const ds = pgSource(kept);
  const direct = { host: 'db', port: 5432, user: 'ann', database: 'shop' };
  assert.equal(sourceOfSession([ds], direct), undefined);
  assert.equal(sourceOfSession([ds], { ...direct, sshHost: 'Bastion', sshPort: 22 })?.id, 'one');
  assert.equal(findKept([kept], 'postgres', direct), undefined);
  assert.ok(sameWay({}, { sshHost: '' }));
  assert.ok(!sameWay({ sshHost: 'b' }, { sshHost: 'b', sshPort: 23 }));
});

test('a new data source beside another goes the same way', () => {
  const copy = sshCopy(pgSource(kept));
  assert.deepEqual([copy.sshHost, copy.useCurrentSsh, copy.secretsFrom], ['bastion', true, 'one']);
  assert.deepEqual(sshCopy({ id: 'x' }), {});
});

test('a Kafka through a tunnel is kept with it', () => {
  const payload: KafkaConnectPayload = { brokers: 'k:9092', tls: false, manage: false, keepSecrets: true, ...sshPayload(byPassword) };
  assert.equal(keepPayload('kafka', payload, undefined).data.sshPassword, 'pw');
  const before: KeptConnection = { id: 'k', engine: 'kafka', name: 'k', at: 0, data: { ...payload }, secrets: ['sshPassword'] };
  const again = keepPayload('kafka', { ...payload, keepSecrets: false, ...sshPayload(sshOf(byPassword)) }, before);
  assert.deepEqual(again.keep, ['sshPassword']);
  assert.ok(!('useCurrentSsh' in again.data));
});

test('a Redis goes through it too', () => {
  const base = { id: 'r', name: 'r', color: 'none' as const, host: 'c', port: 6379, username: '', password: '', db: 0, tls: false };
  assert.equal(redisConnectPayload({ ...base, ...byPassword }).sshHost, 'bastion');
  assert.ok(!('sshHost' in redisConnectPayload(base)));
});

test('the user is asked about a server that is not known, and only a yes goes on', async (t) => {
  const sent: ConnectPayload[] = [];
  const key = { host: 'bastion:22', key: 'ssh-ed25519 SHA256:abc' };
  t.mock.method(globalThis, 'fetch', async (_path: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    sent.push(body);
    return body.sshHostKey === key.key
      ? Response.json({ connected: true })
      : Response.json({ error: { code: 'SSH_HOST_KEY', message: 'not known', hostKey: key } }, { status: 400 });
  });
  const asked = async () => { while (!hostKeyQuestion()) await new Promise((r) => setTimeout(r, 1)); return hostKeyQuestion()!; };
  const payload = { host: 'db', port: 5432, user: 'ann', password: '', database: 'shop', sslMode: 'prefer', ...sshPayload(byPassword) };

  const no = assert.rejects(connectSession(payload), /was not accepted/);
  (await asked()).answer(false);
  await no;
  assert.equal(sent.length, 1);

  const yes = connectSession(payload);
  const question = await asked();
  assert.deepEqual(question.key, key);
  question.answer(true);
  assert.equal((await yes).connected, true);
  assert.equal(sent.length, 3);
  assert.equal(hostKeyQuestion(), null);
});
