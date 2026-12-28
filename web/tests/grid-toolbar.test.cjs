// The grid's toolbar and its error box, with the real component in a real browser.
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

const calls = [];
const root = createRoot(document.querySelector("#pane"));
const table = { schema: "public", name: "t", editable: true, primaryKey: ["id"], columns: [], foreignKeys: [], referencedBy: [] };
const result = {
  columns: [{ name: "id", dataType: "int4", editable: true }, { name: "status", dataType: "text", editable: true }],
  rows: [[1, "new"], [2, "paid"]], rowCount: 2, truncated: false, limit: 500, durationMs: 1, commandTag: "SELECT 2", notices: [], statementKind: "select", editable: true, table,
};
const none = { updates: {}, deletes: {}, inserts: [] };
const draw = (more) => flushSync(() => root.render(<ResultsGrid
  result={result} running={false} error={null} mutateError={null} applyNotice={null} exportError={null} pendingChanges={none} page={0} canPaginate isTableTab
  onRefresh={() => {}} onChangePage={() => {}} onApplyWhereOrder={() => {}} onAddRow={() => {}} onDuplicateRows={() => {}}
  onApplyChanges={() => calls.push("save")} onRevertChanges={() => calls.push("revert")} onGoToError={() => calls.push("go")} {...more} />));
const wait = () => new Promise((done) => setTimeout(done, 80));
const text = () => document.querySelector("#pane").innerText;
(async () => {
  const seen = {};
  draw({}); await wait();
  seen.quiet = { save: !!document.querySelector("[title^='Submit changes']"), stop: !!document.querySelector("[title='Stop query']") };
  seen.example = document.querySelector("[aria-label='WHERE filter']").placeholder;
  const names = [...document.querySelectorAll(".view-switch button")];
  seen.views = names.map((b) => b.innerText.trim());
  const chosen = () => names.filter((b) => b.getAttribute("aria-pressed") === "true").map((b) => b.innerText.trim()).join();
  names[2].click(); await wait(); seen.transposed = chosen();
  names[2].click(); await wait(); seen.back = chosen();
  draw({ pendingChanges: { ...none, inserts: [{ tempId: "a", values: { status: "x" } }] } }); await wait();
  const save = document.querySelector("[title^='Submit changes']");
  seen.save = save && save.innerText.trim();
  save?.click(); document.querySelector("[title^='Revert pending']")?.click();
  draw({ running: true, onCancel: () => calls.push("stop") }); await wait();
  document.querySelector("[title='Stop query']")?.click();
  draw({ result: null, isTableTab: false, error: { code: "SQL_ERROR", message: "no such table", position: 15 }, errorPlace: { line: 2, col: 6 } }); await wait();
  seen.error = text();
  document.querySelector(".results-error-go").click();
  draw({ result: null, isTableTab: false, error: { code: "SQL_ERROR", message: "no such table", position: 15 }, errorPlace: null }); await wait();
  seen.unknown = text();
  return { ...seen, calls };
})().then((x) => x, (e) => ({ error: String(e && e.stack || e) }))
  .then((x) => fetch("/", { method: "POST", body: JSON.stringify(x) }));
`;

test("the toolbar shows what can be done now, and an error leads to its place", { skip: !hasBrowser }, async (t) => {
  const web = path.join(__dirname, "..");
  const built = await esbuild.build({
    stdin: { contents: entry, resolveDir: web, loader: "tsx" },
    bundle: true, write: false, format: "iife", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' }, logLevel: "silent",
  });
  const js = built.outputFiles[0].text.replaceAll("</script", "<\\/script");
  const css = fs.readFileSync(path.join(web, "src/theme.css"), "utf8");
  const seen = JSON.parse(await runPage(t, `<!DOCTYPE html><html data-theme="dark"><meta charset="utf-8"><style>${css}</style>
    <div id="pane" style="height:400px;width:1300px"></div><script>
    window.onerror = (m) => fetch("/", { method: "POST", body: JSON.stringify({ error: m }) });</script><script>${js}</script></html>`));
  assert.ok(!seen.error?.includes("Error:"), seen.error);
  assert.deepEqual(seen.quiet, { save: false, stop: false });
  assert.equal(seen.example, "Filter rows, e.g. status = '...'");
  assert.deepEqual(seen.views, ["Grid", "Record", "Transpose", "Chart"]);
  assert.deepEqual([seen.transposed, seen.back], ["Transpose", "Grid"]);
  assert.equal(seen.save, "Save 1 change");
  assert.match(seen.error, /Go to line 2, column 6/);
  assert.doesNotMatch(seen.error, /Position/);
  // Once the text has changed the place is not known: the server's own number is all there is.
  assert.match(seen.unknown, /Position: 15/);
  assert.deepEqual(seen.calls, ["save", "revert", "stop", "go"]);
});
