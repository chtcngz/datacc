import assert from 'node:assert/strict';
import test from 'node:test';
import { askHost, hostHasEngines, hostSql, serverName, stayEngine } from '../src/engineHost.ts';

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

test('an SQL text of the program around datacc runs by itself only where it reads', () => {
  const ask = (more: object) => hostSql({ type: 'sql-open', id: 'a', sql: 'select 1', ...more });
  assert.deepEqual(ask({ run: true, database: 'shop' }), { id: 'a', sql: 'select 1', database: 'shop', run: true });
  assert.deepEqual(ask({}), { id: 'a', sql: 'select 1', database: '', run: false });
  for (const sql of ['update a set b = 1', 'delete from a', 'insert into a values (1)', 'select 1; drop table a', 'with x as (delete from a returning *) select * from x', 'select * into b from a']) {
    assert.equal(ask({ sql, run: true })?.run, false, sql);
  }
  for (const data of [null, 'x', {}, { type: 'sql-open' }]) assert.equal(hostSql(data), null);
  for (const more of [{ id: '' }, { id: 7 }, { sql: '  ' }, { sql: null }, { type: 'look' }]) assert.equal(ask(more), null);
  assert.equal(ask({ run: 'yes', database: 5 })?.run, false);
});
