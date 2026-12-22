// The UI under load, in a real browser: node ui.cjs [test...]. Needs Playwright and a running datacc
// on the seeded test servers. DATACC_PORT and OUT (the results file) can be set.
const { chromium } = require('playwright');
const fs = require('fs');
const URL_ = `http://127.0.0.1:${process.env.DATACC_PORT || 18080}/`;
const OUT = process.env.OUT || 'results.jsonl';
const want = process.argv.slice(2);
const rec = (name, v) => { const l = JSON.stringify({ group: 'ui', name, values: v }); console.log(l); fs.appendFileSync(OUT, l + '\n'); };
(async () => {
  const b = await chromium.launch({ args: ['--enable-precise-memory-info'] });
  const page0 = async () => {
    const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
    p.errors = []; p.on('pageerror', e => p.errors.push(String(e).slice(0, 120))); p.on('crash', () => p.errors.push('PAGE CRASHED'));
    await p.addInitScript(() => { window.__long = []; new PerformanceObserver(l => l.getEntries().forEach(e => window.__long.push(Math.round(e.duration)))).observe({ type: 'longtask', buffered: true }); });
    const t = Date.now(); await p.goto(URL_); await p.waitForSelector('.explorer-tree .tree-row'); p.loadMs = Date.now() - t; return p;
  };
  const reset = p => p.evaluate(() => { window.__long = []; });
  const state = p => p.evaluate(() => ({ longestTaskMs: Math.max(0, ...window.__long), tasksOver1s: window.__long.filter(x => x > 1000).length, domNodes: document.querySelectorAll('*').length, heapMB: Math.round(performance.memory.usedJSHeapSize / 1048576) }));
  const scroll = async p => {
    await p.mouse.move(900, 600);
    await p.evaluate(() => { window.__gaps = []; let last = performance.now(); const f = n => { window.__gaps.push(n - last); last = n; window.__raf = requestAnimationFrame(f); }; window.__raf = requestAnimationFrame(f); });
    for (let i = 0; i < 100; i++) await p.mouse.wheel(0, 700);
    await p.waitForTimeout(300);
    return p.evaluate(() => { cancelAnimationFrame(window.__raf); const g = window.__gaps.slice(1).sort((a, b) => a - b); const at = q => Math.round(g[Math.min(g.length - 1, Math.floor(q * g.length))]);
      const rowNo = Math.max(...[...document.elementsFromPoint(360, 700)].map(e => parseInt(e.textContent) || 0).slice(0, 1));
      return { frames: g.length, frameP50: at(0.5), frameP95: at(0.95), frameMax: at(1), rowReached: rowNo }; });
  };
  const tests = {
    async load() { const p = await page0(); rec('open the page', { ms: p.loadMs, ...(await state(p)) }); await p.close(); },
    async grid() {
      for (const [table, label] of [['big1', '5 columns'], ['cols200', '200 columns']]) {
        const p = await page0();
        const row = p.locator(`[title*='"${table}"']`).first();
        await row.dblclick();
        const size = p.locator('[title="Change page size"]'); await size.waitFor();
        await p.waitForTimeout(1000); await reset(p);
        const t = Date.now();
        const done = p.waitForResponse(r => r.url().includes('/api/query') && r.request().postData()?.includes('LIMIT 5001'), { timeout: 60000 });
        await size.click(); await p.getByText('5000 rows / page').click();
        const r = await done; await r.finished(); const net = Date.now() - t;
        await p.waitForTimeout(100); await p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
        rec(`5,000 rows, ${label}: show`, { ms: Date.now() - t - 100, untilAnswerMs: net, ...(await state(p)), errors: p.errors });
        await reset(p);
        const f = await scroll(p);
        rec(`5,000 rows, ${label}: scroll`, { ...f, ...(await state(p)) }); await p.close();
      }
    },
    async console() {
      for (const [sql, label] of [['select * from big1', '5 columns'], ['select * from cols200', '200 columns']]) {
        const p = await page0(); await p.locator('[title="Open SQL Console"]').click();
        await p.locator('[title="Max rows returned"]').selectOption('10000'); await p.locator('.cm-content').first().click();
        await p.keyboard.press('Control+a'); await p.keyboard.type(sql); await p.keyboard.press('Escape'); await reset(p); const t = Date.now();
        const done = p.waitForResponse(r => r.url().includes('/api/query')); await p.keyboard.press('Control+Enter'); const r = await done; await r.finished(); const net = Date.now() - t;
        await p.waitForFunction(() => [...document.querySelectorAll('*')].some(e => e.scrollHeight > 200000 && e.clientHeight > 100), null, { timeout: 60000 }); const ms = Date.now() - t; await p.waitForTimeout(500);
        rec(`console, 10,000 rows, ${label}: show`, { ms, untilAnswerMs: net, ...(await state(p)), errors: p.errors }); await reset(p);
        const f = await scroll(p);
        rec(`console, 10,000 rows, ${label}: scroll`, { ...f, ...(await state(p)) }); await p.close();
      }
    },
    async tree() {
      const p = await page0(); await reset(p); let t = Date.now();
      await p.locator('.tree-row', { hasText: /^many/ }).first().click();
      await p.waitForResponse(r => r.url().includes('/api/schema') && r.url().includes('many')).then(r => r.finished()).catch(() => {});
      await p.waitForTimeout(500); rec('5,000 tables: read database', { ms: Date.now() - t - 500, ...(await state(p)) }); await reset(p);
      const row = p.locator('.tree-row-section', { hasText: '5000' }).or(p.locator('.tree-row-section', { hasText: '5,000' })).first();
      await row.click(); await p.waitForTimeout(500); await reset(p); t = Date.now(); await row.click();
      await p.waitForFunction(() => document.querySelectorAll('.tree-row').length > 4000, null, { timeout: 20000 }).catch(() => {});
      const group = p.locator('.tree-row-schema').last();
      rec('5,000 tables: open list', { ms: Date.now() - t, rows: await p.locator('.tree-row').count(), ...(await state(p)), errors: p.errors });
      await p.locator('[title="Filter objects"]').click(); await reset(p); t = Date.now(); await p.locator('.explorer-controls input').first().pressSequentially('t49', { delay: 50 }); await p.waitForTimeout(300);
      rec('5,000 tables: filter', { ms: Date.now() - t - 300, ...(await state(p)) });
      await p.locator('.explorer-controls input').first().fill(''); await p.waitForTimeout(1500);
      await reset(p); t = Date.now(); await group.click({ button: 'right', timeout: 20000 }); const item = p.getByText('Show Diagram').first();
      if (await item.isVisible().catch(() => false)) { await item.click(); await p.locator('[title="Zoom out"]').waitFor({ timeout: 60000 }); await p.waitForTimeout(500);
        rec('5,000 tables: diagram', { ms: Date.now() - t - 500, ...(await state(p)), errors: p.errors }); } else rec('5,000 tables: diagram', { skipped: 'menu not found' });
      await p.close();
    },
    async compare() {
      const p = await page0(); await reset(p);
      const row = p.locator(`[title*='"cmpa"']`).first(); await row.click({ button: 'right' }); await p.getByText('Compare With…').click(); await p.waitForTimeout(500);
      const sel = p.locator('[role=dialog] select, .modal select'); const n = await sel.count();
      for (let i = n - 1; i >= 0; i--) if (await sel.nth(i).evaluate(s => [...s.options].some(o => o.text === 'cmpb'))) { await sel.nth(i).selectOption({ label: 'cmpb' }); break; }
      const data = p.locator('[role=dialog], .modal').getByText('Data', { exact: true }); if (await data.count()) await data.first().click();
      const t = Date.now(); await p.locator('[role=dialog] button, .modal button').filter({ hasText: /^Compare$/ }).first().click();
      await p.getByText(/rows are the same/).waitFor({ timeout: 90000 }); const ms = Date.now() - t;
      rec('compare 2 x 200,000 rows', { ms, ...(await state(p)), errors: p.errors });
      await p.close();
    },
    async redis() {
      const p = await page0();
      await p.getByRole('button', { name: /redis/i }).first().click(); await p.locator('[title="Refresh keys (SCAN)"]').waitFor();
      await reset(p); let n = 0; const t = Date.now(); const marks = {};
      while (n < 250) { const more = p.getByText(/Load More/i).first(); if (!(await more.isVisible().catch(() => false))) { if (n === 0) { await p.waitForTimeout(1000); if (!(await more.isVisible().catch(() => false))) break; } }
        await Promise.all([p.waitForResponse(r => r.url().includes('/redis/keys')), more.click()]); n++; if (n % 50 === 0) marks[`s${n}`] = Math.round((Date.now() - t) / 100) / 10; }
      rec('250 x Load More (50,000 keys)', { clicks: n, seconds: (Date.now() - t) / 1000, ...marks, ...(await state(p)), errors: p.errors }); await p.close();
    },
  };
  for (const n of want.length ? want : Object.keys(tests)) { try { await tests[n](); } catch (e) { console.log('FAILED', n, String(e).slice(0, 400)); } }
  await b.close();
})();
