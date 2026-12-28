// Comparing or changing a table that was locked when the tree was read, in a real browser.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const esbuild = require("esbuild");
const { hasBrowser, runPage } = require("./browser-page.cjs");

const entry = `
import React from "react";
import { createRoot } from "react-dom/client";
import { CompareDialog } from "./src/components/CompareDialog";
import { StructureDialog } from "./src/components/StructureDialog";

const wait = (ms = 80) => new Promise((done) => setTimeout(done, ms));
const t = (name, locked) => ({ name, kind: "table", estimatedRows: 1, primaryKey: ["id"], keys: [], indexes: [], locked,
  columns: [{ name: "id", type: "integer", nullable: false, default: null, isPrimaryKey: true }] });
const schemas = [{ name: "a", isSystem: false, tables: [t("held", true), t("free")] }, { name: "b", isSystem: false, tables: [t("held"), t("free")] }];
const errors = []; addEventListener("error", (e) => errors.push(e.message));
(async () => {
  const root = createRoot(document.querySelector("#pane"));
  const out = {};
  for (const table of ["held", "free", ""]) {
    root.render(<CompareDialog key={"c" + table} start={{ database: "shop", schema: "a", table }} databases={["shop"]} schemasOf={() => schemas} loadError={() => null} onNeedDatabase={() => {}} onOpenScript={() => {}} onClose={() => {}} />);
    await wait();
    if (!table) { const pick = [...document.querySelectorAll(".compare-side select")].pop(); if (pick) { pick.value = "b"; pick.dispatchEvent(new Event("change", { bubbles: true })); await wait(); } }
    out["compare " + table] = document.querySelector(".compare-modal").innerText;
  }
  for (const table of schemas[0].tables) {
    root.render(<StructureDialog key={"s" + table.name} change={{ kind: "table", schema: "a", table }} typeNames={[]} live={false} onRun={async () => {}} onClose={() => {}} />);
    await wait();
    out["modify " + table.name] = !!document.querySelector(".structure-note");
  }
  out.errors = errors;
  return out;
})().then((x) => x, (e) => ({ error: String(e && e.stack || e) }))
  .then((x) => { const r = new XMLHttpRequest(); r.open("POST", "/"); r.send(JSON.stringify(x)); });
`;

test("a locked table is said to be locked, and no script is made from it", { skip: !hasBrowser }, async (t) => {
  const web = path.join(__dirname, "..");
  const built = await esbuild.build({
    stdin: { contents: entry, resolveDir: web, loader: "tsx" },
    bundle: true, write: false, format: "iife", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' }, logLevel: "silent",
  });
  const js = built.outputFiles[0].text.replaceAll("</script", "<\\/script");
  const css = fs.readFileSync(path.join(web, "src/theme.css"), "utf8");
  const seen = JSON.parse(await runPage(t, `<!DOCTYPE html><html data-theme="dark"><meta charset="utf-8"><style>${css}</style><div id="pane"></div><script>${js}</script></html>`));
  assert.equal(seen.error, undefined);
  assert.deepEqual(seen.errors, []);
  assert.match(seen["compare held"], /Locked by another connection.*: a\.held\. Refresh/);
  assert.match(seen["compare free"], /The structure is the same/);
  assert.match(seen["compare "], /Locked by another connection.*: a\.held\. Refresh/);
  assert.deepEqual([seen["modify held"], seen["modify free"]], [true, false]);
});
