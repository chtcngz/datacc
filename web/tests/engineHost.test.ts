import assert from 'node:assert/strict';
import test from 'node:test';
import { askHost, hostHasEngines, serverName, stayEngine } from '../src/engineHost.ts';

test('the program around datacc is asked only where it says so', () => {
  assert.equal(hostHasEngines('#lang=tr&engines=host'), true);
  for (const hash of ['', '#', '#engines=', '#engines=1', '#lang=tr']) assert.equal(hostHasEngines(hash), false, hash);
  assert.equal(askHost('redis', 'cache'), false, 'alone, datacc switches by itself');
});

test('a server is named without its port', () => {
  const cases: Record<string, string> = { 'shop-kafka-1:9092,b:9092': 'shop-kafka-1', 'shop-db-1': 'shop-db-1', '[fe80::1]:9092': 'fe80::1', 'fe80::1': 'fe80::1', '': '' };
  for (const [address, name] of Object.entries(cases)) assert.equal(serverName(address), name, address);
  assert.equal(serverName(undefined), '');
});

test('only an answer that names an engine is taken', () => {
  assert.equal(stayEngine({ type: 'engine-stay', engine: 'kafka' }), 'kafka');
  for (const data of [null, 'x', {}, { type: 'engine-stay' }, { type: 'engine-stay', engine: 'http' }, { type: 'nats-creds', engine: 'kafka' }]) assert.equal(stayEngine(data), null);
});
