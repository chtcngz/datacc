// A table's row in the PostgreSQL tree, in a real browser: a click selects it, its arrow shows the columns, a double
// click opens the rows.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const esbuild = require("esbuild");
const { hasBrowser, runPage } = require("./browser-page.cjs");

const entry = `
import React from "react";
import { createRoot } from "react-dom/client";
import { SchemaExplorer } from "./src/components/SchemaExplorer";

const wait = (ms = 80) => new Promise((done) => setTimeout(done, ms));
const t = (name, kind) => ({ name, kind, estimatedRows: 1, primaryKey: ["id"], keys: [], indexes: [],
  columns: [{ name: name + "_id", type: "integer", nullable: false, default: null, isPrimaryKey: true }] });
const schema = { database: "shop", serverVersion: "16", databases: [{ name: "shop", connectable: true }],
  schemas: [{ name: "public", isSystem: false, tables: [t("orders", "table"), t("totals", "view")] }] };
const source = { id: "a", name: "source", host: "db", port: 5432, database: "shop", user: "u" };
const opened = [], none = () => {};
// As the browser sends them: a double click is two clicks, then dblclick.
const click = (el, n = 1) => { for (let i = 1; i <= n; i++) el.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: i })); if (n === 2) el.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, detail: 2 })); return wait(); };
const row = (name) => [...document.querySelectorAll(".tree-row")].find((e) => e.querySelector(".tree-label")?.textContent === name);
const open = (name) => !!row(name + "_id");
(async () => {
  createRoot(document.querySelector("#pane")).render(<SchemaExplorer schema={schema} otherSchemas={{}} currentDatabase="shop" onLoadDatabase={none} dataSources={[source]} activeDataSourceId="a"
    hasCopiedDataSource={false} loading={false} error={null} includeSystem={false} dockSide="left" onToggleDockSide={none} onToggleSystem={none} onRefresh={none}
    onOpenTable={(...a) => opened.push(a.join("."))} onOpenCustomSQL={none} onQuickDoc={none} onChangeStructure={none} onOpenRoutine={none} onImport={none} onShowDiagram={none} onCompare={none}
    onServer={none} onOpenProperties={none} onAddDataSource={none} onActivateDataSource={none} onCopyDataSource={none} onPasteDataSource={none} onDuplicateDataSource={none} onRemoveDataSource={none} />);
  await wait(200);
  // The folders above the tables, as far as they are not open from the start.
  for (const [folder, inside] of [["shop", "public"], ["public", "tables"], ["tables", "orders"], ["views", "totals"]]) if (!row(inside)) await click(row(folder));
  const out = { rows: [!!row("orders"), !!row("totals")] };
  for (const name of ["orders", "totals"]) {
    const r = {}, arrow = () => row(name).querySelector(".chevron-btn");
    await click(row(name)); r.click = [open(name), row(name).classList.contains("selected-node"), opened.length];
    await click(row(name), 2); r.double = [open(name), opened.splice(0).join()];
    await click(arrow()); r.arrow = [open(name), opened.length];
    await click(row(name)); r.stays = open(name);
    await click(arrow(), 2); r.arrowTwice = [open(name), opened.length];
    row(name).dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })); await wait(); r.left = open(name);
    row(name).dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })); await wait(); r.right = open(name);
    out[name] = r;
  }
  await click(row("public")); out.schemaCloses = !row("orders");
  return out;
})().then((x) => x, (e) => ({ error: String(e && e.stack || e) }))
  .then((x) => { const r = new XMLHttpRequest(); r.open("POST", "/"); r.send(JSON.stringify(x)); });
`;

test("a click on a table only selects it; the arrow shows its columns, a double click opens its rows", { skip: !hasBrowser }, async (t) => {
  const built = await esbuild.build({
    stdin: { contents: entry, resolveDir: path.join(__dirname, ".."), loader: "tsx" },
    bundle: true, write: false, format: "iife", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' }, logLevel: "silent",
  });
  const js = built.outputFiles[0].text.replaceAll("</script", "<\\/script");
  const css = fs.readFileSync(path.join(__dirname, "../src/theme.css"), "utf8");
  const seen = JSON.parse(await runPage(t, `<!DOCTYPE html><html data-theme="dark"><meta charset="utf-8"><style>${css}</style><div id="pane"></div><script>${js}</script></html>`));
  const as = (name) => ({ click: [false, true, 0], double: [false, `public.${name}.shop`], arrow: [true, 0], stays: true, arrowTwice: [true, 0], left: false, right: true });
  assert.deepEqual(seen, { rows: [true, true], orders: as("orders"), totals: as("totals"), schemaCloses: true });
});
