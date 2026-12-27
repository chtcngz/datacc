// A table whose filter fails, a failed connection test and rows of tabs, in a real browser with the real components.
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
import { DataSourcesModal } from "./src/components/DataSourcesModal";
import { useTabInView } from "./src/useTabInView";

const nothing = () => {}, wait = (ms = 60) => new Promise((done) => setTimeout(done, ms));
const pane = document.querySelector("#pane");
let root = createRoot(pane);
const draw = (x) => flushSync(() => root.render(x));
const result = { columns: [{ name: "id", dataType: "int4" }], rows: [[1], [2]], rowCount: 2, truncated: false, limit: 500, durationMs: 1, commandTag: "SELECT 2", notices: [], statementKind: "select" };
const error = { code: "QUERY_ERROR", sqlState: "42703", message: 'column "yok_kolon" does not exist' };
const asked = [];
const grid = (more) => <ResultsGrid result={result} error={null} running={false} mutateError={null} applyNotice={null} exportError={null}
  pendingChanges={{ updates: {}, deletes: {}, inserts: [] }} page={0} canPaginate onChangePage={nothing} onChangePageSize={nothing} onCountRows={nothing}
  onRefresh={nothing} isTableTab onApplyWhereOrder={(w, o) => asked.push([w, o])} {...more} />;
const box = () => document.querySelector("[aria-label='WHERE filter']");
const type = (el, text) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, text);
  el.dispatchEvent(new Event("input", { bubbles: true }));
};
const enter = (el) => el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
function Tabs({ at, count }) {
  const row = useTabInView(at, count);
  return <div className="tab-bar dg-tab-bar" role="tablist" ref={row} style={{ width: 300 }}>
    {Array.from({ length: count }, (_, i) => <div key={i} role="tab" aria-selected={i === at} className="tab-item">table_number_{i}</div>)}
  </div>;
}

(async () => {
  const seen = {};
  draw(grid());
  type(box(), "yok_kolon = 1"); enter(box());
  draw(grid({ running: true }));
  draw(grid({ error }));
  await wait();
  seen.kept = { box: box()?.value, rows: document.querySelectorAll(".grid-td-rownum").length, toolbar: !!document.querySelector(".dg-grid-toolbar"), told: pane.innerText.includes(error.message) };
  type(box(), "id = 1"); enter(box());
  seen.asked = asked;
  // Nothing was read yet: there are no rows to keep, but the filter can be corrected.
  draw(grid({ result: null, error, whereClause: "gone = 1" }));
  await wait();
  seen.first = { box: box()?.value, told: pane.innerText.includes(error.message), again: pane.innerText.includes("Try again") };
  // A console has no filter: its error stands alone.
  draw(grid({ isTableTab: false, error }));
  seen.console = { box: !!box(), rows: document.querySelectorAll(".grid-td-rownum").length };

  draw(<Tabs at={0} count={12} />);
  const tabs = () => { const row = pane.querySelector("[role=tablist]").getBoundingClientRect(), t = pane.querySelector("[aria-selected=true]").getBoundingClientRect(); return t.left >= row.left - 1 && t.right <= row.right + 1; };
  draw(<Tabs at={11} count={12} />); await wait();
  seen.last = tabs();
  draw(<Tabs at={0} count={12} />); await wait();
  seen.back = tabs();

  const long = "failed to connect to host=db.internal user=app database=shop: " + "dial tcp 10.0.0.1:5432: connection refused; ".repeat(4) + "THE END";
  window.fetch = ((real) => (url, o) => String(url).includes("api/") ? Promise.resolve(new Response(JSON.stringify({ error: { code: "CONNECT_FAILED", message: long } }), { status: 400, headers: { "Content-Type": "application/json" } })) : real(url, o))(window.fetch);
  draw(<DataSourcesModal dataSources={[{ id: "a", name: "a", color: "none", host: "h", port: 5432, user: "u", password: "", database: "d", sslMode: "disable" }]} activeDataSourceId="a" includeSystem={false} schema={null} onToggleSystem={nothing} onSave={nothing} onClose={nothing} />);
  document.querySelector(".ds-test-btn").click(); await wait(200);
  const why = document.querySelector(".ds-test-error"), foot = document.querySelector(".ds-footer").getBoundingClientRect(), at = why.getBoundingClientRect();
  seen.why = { whole: why.innerText.endsWith("THE END"), cut: why.scrollWidth > why.clientWidth || why.scrollHeight > why.clientHeight, aboveFooter: at.bottom <= foot.top + 1 };
  return seen;
})().then((x) => x, (e) => ({ error: String(e && e.stack || e) }))
  .then((x) => { const r = new XMLHttpRequest(); r.open("POST", "/"); r.send(JSON.stringify(x)); });
`;

test("a failed filter keeps the rows, a failed connection says why, and the open tab is in view", { skip: !hasBrowser }, async (t) => {
  const web = path.join(__dirname, "..");
  const built = await esbuild.build({
    stdin: { contents: entry, resolveDir: web, loader: "tsx" },
    bundle: true, write: false, format: "iife", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' }, logLevel: "silent",
  });
  const js = built.outputFiles[0].text.replaceAll("</script", "<\\/script");
  const css = fs.readFileSync(path.join(web, "src/theme.css"), "utf8");
  const seen = JSON.parse(await runPage(t, `<!DOCTYPE html><html data-theme="dark"><meta charset="utf-8"><style>${css}</style>
    <div id="pane" style="height:400px;width:900px"></div><script>${js}</script></html>`));
  assert.equal(seen.error, undefined);
  assert.deepEqual(seen.kept, { box: "yok_kolon = 1", rows: 2, toolbar: true, told: true });
  assert.deepEqual(seen.asked, [["yok_kolon = 1", ""], ["id = 1", ""]]);
  assert.deepEqual(seen.first, { box: "gone = 1", told: true, again: true });
  assert.deepEqual(seen.console, { box: false, rows: 0 });
  assert.deepEqual([seen.last, seen.back], [true, true]);
  assert.deepEqual(seen.why, { whole: true, cut: false, aboveFooter: true });
});
