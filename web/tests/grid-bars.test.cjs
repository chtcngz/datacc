// The bars around the data grid, laid out by a real browser with the real component and stylesheet.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const esbuild = require("esbuild");
const { hasBrowser, runPage } = require("./browser-page.cjs");

const entry = `
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { ResultsGrid } from "./src/components/ResultsGrid";

const nothing = () => {};
const root = createRoot(document.querySelector("#pane"));
function show(count, more) {
  const result = {
    columns: [{ name: "id", dataType: "int4" }, { name: "name", dataType: "text" }],
    rows: Array.from({ length: count }, (_, i) => [i + 1, "row " + (i + 1)]),
    rowCount: count, truncated: more, limit: 500, durationMs: 1, commandTag: "SELECT " + count, notices: [], statementKind: "select",
  };
  flushSync(() => root.render(<ResultsGrid
    result={result} running={false} queryError={null} mutateError={null} applyNotice={null} exportError={null}
    pendingChanges={{ updates: {}, deletes: {}, inserts: [] }} pageSize={500} page={0} canPaginate
    onChangePage={nothing} onChangePageSize={nothing} onCountRows={nothing} onRefresh={nothing} isTableTab onApplyWhereOrder={nothing} />));
}
const frame = () => new Promise((done) => setTimeout(done, 100));
const box = (q) => { const r = document.querySelector(q).getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };

(async () => {
  const seen = {};
  for (const [name, count, more, width] of [["few", 4, false, 900], ["many", 500, true, 900], ["narrow", 500, true, 420]]) {
    document.querySelector("#pane").style.width = width + "px";
    show(count, more);
    await frame();
    const at = { pager: box("[aria-label=Pagination]"), grid: box(".grid-container"), pane: box("#pane"), filter: box(".grid-sql-filter-bar"),
      lowestButton: Math.max(...[...document.querySelectorAll(".dg-grid-toolbar button")].map((b) => b.getBoundingClientRect().bottom)), text: document.querySelector("[aria-label=Pagination]").textContent };
    document.querySelector("[title='Change page size']").click();
    await frame();
    const menu = document.querySelector(".pg-pill-popover").getBoundingClientRect();
    // What is hit at each end of the menu is the menu itself: nothing cuts it off.
    at.menuSeen = [[menu.left + 3, menu.top + 3], [menu.right - 3, menu.bottom - 3]]
      .every(([x, y]) => document.elementFromPoint(x, y)?.closest(".pg-pill-popover") != null);
    document.querySelector("[title='Change page size']").click();
    seen[name] = at;
  }
  return seen;
})().then((x) => x, (e) => ({ error: String(e && e.stack || e) }))
  .then((x) => fetch("/", { method: "POST", body: JSON.stringify(x) }));
`;

test("the bars cover neither rows nor fields, and the pager stays in one place", { skip: !hasBrowser }, async (t) => {
  const web = path.join(__dirname, "..");
  const built = await esbuild.build({
    stdin: { contents: entry, resolveDir: web, loader: "tsx" },
    bundle: true, write: false, format: "iife", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' }, logLevel: "silent",
  });
  const js = built.outputFiles[0].text.replaceAll("</script", "<\\/script");
  const css = fs.readFileSync(path.join(web, "src/theme.css"), "utf8");
  const page = `<!DOCTYPE html><html data-theme="dark"><meta charset="utf-8"><style>${css}</style>
    <div id="pane" style="height:400px"></div><script>
    window.onerror = (m) => fetch("/", { method: "POST", body: JSON.stringify({ error: m }) });</script><script>${js}</script></html>`;
  const seen = JSON.parse(await runPage(t, page));
  assert.equal(seen.error, undefined);

  for (const name of ["few", "many", "narrow"]) {
    const { pager, grid, pane, menuSeen, filter, lowestButton } = seen[name];
    assert.ok(pager.top >= grid.bottom, `${name}: the pager (${pager.top}) starts below the rows (${grid.bottom})`);
    assert.ok(pager.bottom <= pane.bottom && pager.right <= pane.right, `${name}: the pager is inside the pane`);
    assert.ok(lowestButton <= filter.top, `${name}: the toolbar's buttons (${lowestButton}) end above WHERE / ORDER BY (${filter.top})`);
    assert.ok(menuSeen, `${name}: the page size menu is seen whole`);
  }
  assert.deepEqual([seen.few.pager.left, seen.few.pager.top], [seen.many.pager.left, seen.many.pager.top]);
  assert.match(seen.few.text, /1-4of 4/);
  assert.match(seen.many.text, /1-500of 501\+/);
});

test("the explorer's toolbar is one line at its usual width and cuts no button off in a narrow panel", { skip: !hasBrowser }, async (t) => {
  const css = fs.readFileSync(path.join(__dirname, "../src/theme.css"), "utf8");
  const icon = (n) => '<button class="btn btn-icon btn-ghost dg-tb-btn"></button>'.repeat(n);
  const page = `<!DOCTYPE html><html data-theme="dark"><meta charset="utf-8"><style>${css}</style>
    <div id="panel" style="overflow:hidden"><div class="dg-explorer-toolbar">${icon(5)}</div></div><script>
    const seen = {};
    for (const width of [254, 80]) {
      document.querySelector("#panel").style.width = width + "px";
      const bar = document.querySelector(".dg-explorer-toolbar").getBoundingClientRect();
      const buttons = [...document.querySelectorAll("button")].map((b) => b.getBoundingClientRect());
      seen[width] = { lines: new Set(buttons.map((b) => b.top)).size, cut: buttons.filter((b) => b.right > bar.right || b.bottom > bar.bottom).length };
    }
    fetch("/", { method: "POST", body: JSON.stringify(seen) });</script></html>`;
  assert.deepEqual(JSON.parse(await runPage(t, page)), { 254: { lines: 1, cut: 0 }, 80: { lines: 3, cut: 0 } });
});

test("the console's toolbar cuts no selector off in a narrow window", { skip: !hasBrowser }, async (t) => {
  const css = fs.readFileSync(path.join(__dirname, "../src/theme.css"), "utf8");
  const page = `<!DOCTYPE html><html data-theme="dark"><meta charset="utf-8"><style>${css}</style>
    <div id="pane" style="overflow:hidden"><div class="editor-toolbar dg-console-toolbar">
      <div class="editor-toolbar-left"><i style="width:360px;height:24px"></i></div>
      <div class="editor-toolbar-right"><i style="width:300px;height:24px"></i></div></div></div><script>
    const seen = {};
    for (const width of [900, 580]) {
      document.querySelector("#pane").style.width = width + "px";
      const bar = document.querySelector(".dg-console-toolbar").getBoundingClientRect();
      const [left, right] = [...document.querySelectorAll("i")].map((x) => x.getBoundingClientRect());
      seen[width] = { oneLine: left.top === right.top, inside: right.right <= bar.right && right.bottom <= bar.bottom };
    }
    fetch("/", { method: "POST", body: JSON.stringify(seen) });</script></html>`;
  assert.deepEqual(JSON.parse(await runPage(t, page)), { 900: { oneLine: true, inside: true }, 580: { oneLine: false, inside: true } });
});
