import assert from 'node:assert/strict';
import test from 'node:test';
import { NameListCache, type NameList } from '../src/nameLists.ts';
import { natsKind, natsProblem } from '../src/natsNames.ts';

test('a list is read once for a while, and again for another connection', async () => {
  let reads = 0;
  let fail = false;
  const cache = new NameListCache(async () => {
    reads++;
    if (fail) throw new Error('timeout');
    return [`list ${reads}`];
  });
  let seen = {} as NameList<string>;
  const show = (list: NameList<string>) => { seen = list; };
  await Promise.all([cache.get('a', show, () => 0), cache.get('a', show, () => 0)]);
  assert.deepEqual([reads, seen.names], [1, ['list 1']]);
  await cache.get('a', show, () => 29_000);
  assert.equal(reads, 1);
  const again = cache.get('a', show, () => 31_000);
  assert.deepEqual([seen.names, seen.loading], [['list 1'], true], 'the old list is gone while it is read again');
  await again;
  assert.deepEqual(seen.names, ['list 2']);

  fail = true;
  const other = cache.get('b', show, () => 32_000);
  assert.deepEqual(seen.names, [], 'names of another server');
  await other;
  assert.deepEqual([seen.error, reads], ['timeout', 3]);
  fail = false;
  await cache.get('b', show, () => 32_001);
  assert.deepEqual([seen.error, seen.names], [null, ['list 4']], 'an error was kept');
});

test('the answer of the connection before is not shown', async () => {
  const answers: ((names: string[]) => void)[] = [];
  const cache = new NameListCache(() => new Promise<string[]>((done) => answers.push(done)));
  const seen: string[][] = [];
  const show = (list: NameList<string>) => { if (!list.loading) seen.push(list.names); };
  const first = cache.get('a', show);
  const second = cache.get('b', show);
  answers[1](['new']);
  answers[0](['old']);
  await Promise.all([first, second]);
  assert.deepEqual(seen, [['new']]);
});

test('buckets are named as on the NATS screen', () => {
  assert.deepEqual(natsKind('KV_config'), { label: 'config', detail: 'KV bucket' });
  assert.deepEqual(natsKind('OBJ_files'), { label: 'files', detail: 'object store' });
  assert.deepEqual(natsKind('ORDERS'), { label: 'ORDERS', detail: 'stream' });
  assert.match(natsProblem('denied'), /may not/);
  assert.match(natsProblem('something'), /could not be read/);
});
