import assert from 'node:assert/strict';
import test from 'node:test';
import { brokersProblem, EMPTY_KAFKA, kafkaFieldsOf, kafkaPayload } from '../src/kafkaForm.ts';
import type { KafkaFields, KafkaSession } from '../src/types.ts';

const cert = '-----BEGIN CERTIFICATE-----\nMII\n-----END CERTIFICATE-----';
const key = '-----BEGIN PRIVATE KEY-----\nMII\n-----END PRIVATE KEY-----';
const form = (patch: Partial<KafkaFields>): KafkaFields => ({ ...EMPTY_KAFKA, brokers: 'a:9092', ...patch });
const open: KafkaSession = {
  connected: true, autoConnected: false, brokers: 'a:9092', tls: true, customCa: true, clientCert: true,
  mechanism: 'PLAIN', username: 'u', registry: 'https://r', registryUser: 'ru', manage: true,
};

test('a broker is host:port, and nothing else', () => {
  for (const ok of ['a:9092', 'a:9092, b.example.org:1 ,', '[::1]:9092', 'localhost:9092']) assert.equal(brokersProblem(ok), '', ok);
  for (const bad of ['', ' , ', 'a', 'a:0', 'a:70000', 'http://a:1', 'u@a:1', 'a:1/x']) assert.notEqual(brokersProblem(bad), '', bad);
});

test('only what the chosen connection uses is sent', () => {
  const typed = { ca: cert, cert, key, username: 'u', password: 'p', registryUser: 'ru', registryPassword: 'rp' };
  assert.deepEqual(kafkaPayload(form(typed), null), { brokers: 'a:9092', tls: false, manage: false, keepSecrets: true });
  assert.deepEqual(kafkaPayload(form({ ...typed, security: 'tls', mechanism: 'PLAIN' }), null), {
    brokers: 'a:9092', tls: true, ca: cert, mechanism: 'PLAIN', username: 'u', password: 'p', manage: false, keepSecrets: true, noClientCert: true,
  });
  assert.deepEqual(kafkaPayload(form({ ...typed, registry: 'http://r:8081/' }), null), {
    brokers: 'a:9092', tls: false, registry: 'http://r:8081', registryUser: 'ru', registryPassword: 'rp', registryCa: '', manage: false, keepSecrets: true,
  });
});

test('what is missing or malformed is named', () => {
  const problem = (patch: Partial<KafkaFields>, session: KafkaSession | null = null) => String(kafkaPayload(form(patch), session));
  assert.match(problem({ security: 'tls', ca: 'x' }), /certificate is not in PEM/);
  assert.match(problem({ security: 'mtls', cert }), /mTLS needs/);
  assert.match(problem({ security: 'mtls', cert, key: key.replaceAll('PRIVATE', 'ENCRYPTED PRIVATE') }), /passphrase/);
  assert.match(problem({ mechanism: 'PLAIN' }), /user/);
  assert.match(problem({ registry: 'http://u:p@r' }), /without a login/);
  assert.match(problem({ registry: 'r:8081' }), /http or https/);
});

test('the form of an open connection keeps its certificate unless it is told to forget', () => {
  const fields = kafkaFieldsOf(open);
  assert.equal(fields.security, 'mtls');
  assert.equal(fields.password, '');
  assert.equal(typeof kafkaPayload(fields, open), 'object');
  assert.match(String(kafkaPayload({ ...fields, keep: false }, open)), /mTLS needs/);
  assert.match(String(kafkaPayload({ ...fields, brokers: 'b:1' }, open)), /mTLS needs/);
  assert.deepEqual(kafkaFieldsOf(null), EMPTY_KAFKA);
});
