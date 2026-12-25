import assert from 'node:assert/strict';
import test from 'node:test';
import { readFound } from '../src/natsCreds.ts';
import { saveFile, savePlace } from '../src/saveFile.ts';

test('files are given only to an address under datacc', () => {
  assert.equal(savePlace('#theme=dark&save=./rihtim-save'), './rihtim-save');
  for (const bad of ['', '#save=', '#save=https://x.test/', '#save=//x.test/a', '#save=./../a', '#save=/a', '#save=.//x.test']) assert.equal(savePlace(bad), '', bad);
});

test('whether a file was saved is what the program says', async (t) => {
  const asked: string[] = [];
  let status = 200;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    asked.push(`${init.method} ${url} ${await (init.body as Blob).text()}`);
    if (!status) throw new TypeError('gone');
    return new Response(null, { status });
  });
  assert.equal(await saveFile(new Blob(['hi']), 'a b.txt', './save'), true);
  status = 409;
  assert.equal(await saveFile(new Blob(['hi']), 'a', './save'), false);
  status = 0;
  assert.equal(await saveFile(new Blob(['hi']), 'a', './save'), false);
  assert.equal(asked[0], 'POST ./save?name=a%20b.txt hi');
});

test('.creds files found by the program around datacc', () => {
  assert.deepEqual(readFound([{ id: '1', name: 'a.creds', user: 'u', expired: true, text: 'secret' }, { id: 2 }, null]), [
    { id: '1', name: 'a.creds', user: 'u', system: false, expired: true },
  ]);
  assert.deepEqual(readFound('x'), []);
});
