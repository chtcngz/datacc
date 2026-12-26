import { chromium } from 'playwright-core';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const HOME = path.resolve('home');
const out = path.resolve('out');
fs.mkdirSync(out, { recursive: true });
const env = { ...process.env, DATACC_HOME: HOME, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=9333' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let bad = 0;
const lines = [];
const ok = (n, v, x = '') => {
  const l = `${v ? 'ok  ' : 'FAIL'} ${n} ${v ? '' : x}`;
  console.log(l);
  lines.push(l);
  if (!v) bad++;
};
const ps = (s) => execFileSync('pwsh', ['-NoProfile', '-Command', s], { encoding: 'utf8' }).trim();
const shot = (n) => {
  try {
    ps(`Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $i=New-Object Drawing.Bitmap $b.Width,$b.Height; [Drawing.Graphics]::FromImage($i).CopyFromScreen(0,0,0,0,$i.Size); $i.Save('${out}\\${n}.png')`);
  } catch (e) {
    console.log('shot', e.message);
  }
};
const start = (exe) => spawn(path.resolve('../apps', exe), [], { env, stdio: 'ignore' });
const until = async (f, ms = 15000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) {
    try {
      const v = await f();
      if (v) return v;
    } catch {}
  }
  return null;
};
const exited = (p, ms = 8000) => until(() => p.exitCode !== null, ms);
const cdp = () => until(async () => (await (await fetch('http://127.0.0.1:9333/json')).json()).find((t) => t.type === 'page' && t.url.startsWith('http://127.0.0.1')));
const title = (p) => ps(`(Get-Process -Id ${p.pid}).MainWindowTitle`);
const closeWindow = (p) => ps(`(Get-Process -Id ${p.pid}).CloseMainWindow()`);
const attach = async () => {
  await cdp();
  const b = await chromium.connectOverCDP('http://127.0.0.1:9333');
  const page = b.contexts()[0].pages()[0];
  page.setDefaultTimeout(10000);
  return { b, page };
};

try {
  const t0 = Date.now();
  let p = start('datacc-desktop.exe');
  const target = await cdp();
  ok('window opens', !!target);
  if (!target) {
    shot('0-no-cdp');
    console.log(ps("Get-CimInstance Win32_Process -Filter \"name='msedgewebview2.exe'\" | Select-Object -First 2 -ExpandProperty CommandLine"));
    console.log(await fetch('http://127.0.0.1:9333/json').then((r) => r.text(), String));
  }
  console.log('ms', Date.now() - t0, 'title', title(p));
  // A download as WebView2 itself does it, before Playwright changes that.
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => { ws.onopen = r; });
  ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: "(()=>{const a=document.createElement('a');a.href=URL.createObjectURL(new Blob(['x']));a.download='datacc-try.csv';document.body.append(a);a.click()})()", userGesture: true } }));
  ok('download', await until(() => fs.existsSync(path.join(os.homedir(), 'Downloads', 'datacc-try.csv')), 6000));
  ws.close();
  shot('1-start');

  const r = JSON.parse(ps(`Add-Type 'using System;using System.Runtime.InteropServices;public class R{[StructLayout(LayoutKind.Sequential)]public struct T{public int L,U,R,B;}[DllImport("user32.dll")]public static extern bool GetWindowRect(IntPtr h,out T r);}' -IgnoreWarnings 3>$null; $t=New-Object R+T; [void][R]::GetWindowRect((Get-Process -Id ${p.pid}).MainWindowHandle,[ref]$t); "[$($t.L),$($t.U),$($t.R),$($t.B)]"`).split('\n').pop());
  ok('whole window on the screen', r[0] >= 0 && r[1] >= 0 && r[2] <= 1024 && r[3] <= 768 && r[2] > r[0], r);
  let { b, page } = await attach();
  await page.fill('#pg-password', 'root');
  await page.click('text="Connect"');
  await page.waitForSelector('.ide-shell');
  ok('connected', true);
  await page.click('.cm-content');
  await page.keyboard.type("select 'şğıİ' as türkçe, version();");
  await page.keyboard.press('Control+Enter');
  await sleep(1500);
  shot('2-query');
  await page.click('[aria-label="Toggle theme"]');
  await sleep(400);
  shot('3-light');
  await page.click('[aria-label="Toggle theme"]');
  ok('no quit button in the window', (await page.$$('[aria-label="Quit datacc"]')).length === 0);
  let q = start('datacc-desktop.exe');
  ok('second start ends', await exited(q));
  ok('first goes on', p.exitCode === null);
  ps(`Add-Type 'using System;using System.Runtime.InteropServices;public class W{[DllImport("user32.dll")]public static extern bool MoveWindow(IntPtr h,int x,int y,int w,int g,bool r);}'; [W]::MoveWindow((Get-Process -Id ${p.pid}).MainWindowHandle,20,30,950,650,$true)`);
  await sleep(1000);
  await b.close();
  closeWindow(p);
  ok('closes', await exited(p));
  ok('exit code 0', p.exitCode === 0, p.exitCode);
  console.log(fs.readdirSync(HOME).join(' '));
  ok('no clear password', !fs.readFileSync(path.join(HOME, 'datacc.data'), 'utf8').includes('root"'));

  p = start('datacc-desktop.exe');
  ({ b, page } = await attach());
  await page.waitForSelector('.kept-row');
  await sleep(600);
  shot('4-again');
  const w = await page.evaluate(() => innerWidth);
  ok('size kept', w > 850 && w < 960, w);
  await page.click('.kept-open');
  await page.waitForSelector('.ide-shell');
  await sleep(1500);
  ok('tabs back', (await page.textContent('.cm-content')).includes('türkçe'));
  await page.click('.cm-content');
  await page.keyboard.press('Control+a');
  await page.keyboard.type('begin; select 1;');
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+Enter');
  await sleep(1500);
  closeWindow(p);
  await page.waitForSelector('text="Close anyway"');
  shot('5-asks');
  await sleep(4000);
  ok('waits for the answer', p.exitCode === null);
  await page.click('text="Cancel"');
  await sleep(500);
  ok('stays', p.exitCode === null);
  closeWindow(p);
  await page.click('text="Close anyway"');
  ok('closes after the answer', await exited(p));
  await b.close().catch(() => {});

  p = start('datacc-browser.exe');
  const run = await until(() => JSON.parse(fs.readFileSync(path.join(HOME, 'running.json'), 'utf8')));
  await sleep(6000);
  shot('6-browser');
  ok('browser edition runs', (await fetch(run.url + 'api/health')).ok);
  ok('secret needed', (await fetch(new URL('/api/health', run.url))).status === 404);
  q = start('datacc-desktop.exe');
  ok('desktop start hands over', await exited(q));
  ({ b, page } = await attach());
  await page.waitForSelector('.gate-card, .ide-shell');
  ok('window of the browser edition', !!title(p));
  shot('7-both');
  await b.close().catch(() => {});
  closeWindow(p);
  await sleep(3000);
  ok('goes on without the window', p.exitCode === null && (await fetch(run.url + 'api/health')).ok);
  q = start('datacc-desktop.exe');
  await exited(q);
  ok('window opens again', !!(await cdp()));
  await until(() => title(p));
  shot('8-again');
  await fetch(run.url + 'api/app/quit', { method: 'POST' });
  ok('quits with a window open', await exited(p));
  ok('running.json gone', !fs.existsSync(path.join(HOME, 'running.json')));
} catch (e) {
  ok('script', false, e.stack);
  shot('error');
}
try {
  const log = fs.readFileSync(path.join(HOME, 'datacc.log'), 'utf8');
  console.log(log);
  fs.writeFileSync(path.join(out, 'datacc.log'), log);
} catch {}
fs.writeFileSync(path.join(out, 'result.txt'), lines.join('\n'));
process.exit(bad ? 1 : 0);
