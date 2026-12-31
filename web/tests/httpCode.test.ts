import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import vm from 'node:vm';
import { CODE, codeOf } from '../src/httpCode.ts';
import { newDraft, NO_AUTH, type HttpDraft, type HttpRow } from '../src/httpRequest.ts';

const row = (key: string, value: string, more: Partial<HttpRow> = {}): HttpRow => ({ on: true, key, value, ...more });
const make = (d: Partial<HttpDraft>, language: string, masked = false, vars: HttpRow[] = []) => {
  const got = codeOf(newDraft(d), vars, language, masked);
  assert.ok('code' in got, JSON.stringify(got));
  return got.code;
};
const text = 'it\'s "ş" \\ $x\n’';
const post: Partial<HttpDraft> = { method: 'POST', url: 'http://a.test/x?q=1', headers: [row('X-A', 'b'), row('x-a', 'c')], bodyType: 'json', text, noRedirects: true, skipVerify: true };
const form: Partial<HttpDraft> = { method: 'POST', url: 'a.test', bodyType: 'multipart', form: [row('n', '1'), row('f', '', { file: { name: 'a.txt', type: '', data: 'aGk=' } })] };

test('no login is on the screen, all of it is in the copy', () => {
  const vars = [row('key', 'hunter2', { secret: true }), row('off', 'x', { on: false })];
  const drafts: Partial<HttpDraft>[] = [
    { auth: { ...NO_AUTH, type: 'bearer', token: 'hunter2' } },
    { auth: { ...NO_AUTH, type: 'basic', user: 'a', password: 'hunter2' } },
    { auth: { ...NO_AUTH, type: 'key', keyName: 'k', keyValue: 'hunter2', keyIn: 'query' } },
    { headers: [row('X-Other', '{{key}}')] },
    { params: [row('token', 'hunter2', { raw: 'token=hunter2' })] },
  ];
  const secret = new RegExp(`hunter2|${btoa('a:hunter2')}`);
  for (const d of drafts) {
    for (const { id } of CODE) {
      assert.doesNotMatch(make({ url: 'a.test', ...d }, id, true, vars), secret, id);
      assert.match(make({ url: 'a.test', ...d }, id, false, vars), secret, id);
    }
  }
  assert.deepEqual(codeOf(newDraft(), [], 'curl'), { problem: 'Enter an address.' });
});

test('the JavaScript sends the same request', async () => {
  let sent: [string, { method: string; body: string; redirect: string; headers: object }] | undefined;
  const fetch = async (...args: NonNullable<typeof sent>) => {
    sent = args;
    return { status: 200, text: async () => '' };
  };
  await vm.runInNewContext(`(async () => {${make(post, 'fetch')}})()`, { fetch, console: { log() {} } });
  assert.ok(sent);
  assert.deepEqual([sent[0], sent[1].method, sent[1].body, sent[1].redirect], ['http://a.test/x?q=1', 'POST', text, 'manual']);
  assert.deepEqual({ ...sent[1].headers }, { 'X-A': 'b, c', 'Content-Type': 'application/json' });
});

const has = (cmd: string, arg: string) => spawnSync(cmd, [arg]).status === 0;

test('the Python sends the same request', { skip: !has('python3', '--version') }, () => {
  const run = (d: Partial<HttpDraft>) => {
    const fake = 'import sys, types, json\nm = types.ModuleType("requests")\nclass R: status_code = 1; text = ""\ndef request(*a, **k):\n  print(json.dumps([a, k], default=lambda b: b.decode() if isinstance(b, bytes) else "file"))\n  return R\nm.request = request\nsys.modules["requests"] = m\nopen = lambda *a: object()\n';
    const got = spawnSync('python3', ['-I', '-'], { input: fake + make(d, 'python'), encoding: 'utf8', env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
    assert.equal(got.status, 0, got.stderr);
    return JSON.parse(got.stdout.split('\n')[0]);
  };
  assert.deepEqual(run(post), [['POST', 'http://a.test/x?q=1'], { headers: { 'X-A': 'b, c', 'Content-Type': 'application/json' }, data: text, timeout: 30, allow_redirects: false, verify: false }]);
  assert.deepEqual(run(form)[1].files, [['n', [null, '1']], ['f', 'file']]);
});

test('the Go is formatted Go, with no import too many', { skip: !has('go', 'version') }, () => {
  for (const d of [post, form, { url: 'a.test' }, { url: 'a.test', bodyType: 'file' as const, file: { name: 'a', type: '', data: 'aGk=' } }]) {
    const code = make(d, 'go');
    const got = spawnSync('gofmt', ['-l'], { input: `${code}\n`, encoding: 'utf8' });
    assert.equal(got.stdout + got.stderr, '', code);
    for (const [, path] of code.matchAll(/^\t"([^"]+)"$/gm)) assert.match(code, new RegExp(`\\b${path.split('/').pop()}\\.`), path);
  }
});

test('PowerShell: quotes, methods it does not know, headers with a place of their own', () => {
  const code = make(post, 'powershell');
  assert.match(code, /-Body \(\[Text\.Encoding\]::UTF8\.GetBytes\('it''s "ş" \\ \$x\n’’'\)\)/);
  assert.match(code, /-ContentType 'application\/json'/);
  assert.doesNotMatch(code.slice(code.indexOf('@{')), /Content-Type/);
  assert.match(make({ url: 'a.test', method: 'PROPFIND' }, 'powershell'), /-CustomMethod 'PROPFIND'/);
  assert.match(make(form, 'powershell'), /'f' = Get-Item 'a\.txt'/);
});
