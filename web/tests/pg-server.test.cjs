// The PostgreSQL server dialog in a real browser: a stop takes two clicks and names what was shown, the list
// goes on while it is open, and the sizes are asked for once.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const esbuild = require("esbuild");
const { hasBrowser, runPage } = require("./browser-page.cjs");

const entry = `
import React from "react";
import { createRoot } from "react-dom/client";
import { PgServerDialog } from "./src/components/PgServerDialog";

const wait = (ms = 80) => new Promise((done) => setTimeout(done, ms));
const asked = [], opened = [];
let looks = 0;
const b = (pid, more) => ({ pid, started: pid * 10, queryStarted: pid * 100, user: "app", database: "shop", app: "api" + pid, client: "", kind: "client", state: "active", query: "select " + pid + " " + "x".repeat(400), queryMs: 5000, txMs: 5000, stateMs: 5000, mayStop: true, ...more });
const answer = (x) => new Response(JSON.stringify(x), { headers: { "Content-Type": "application/json" } });
window.fetch = async (url, init) => {
  if (String(url).endsWith("/activity/stop")) { asked.push(JSON.parse(init.body)); return answer({ stopped: asked.length === 1 }); }
  if (String(url).endsWith("/activity")) { looks++; return answer({ user: "me", hidden: 1, connections: 95, maxConnections: 100, prepared: 0, backends: [
    b(1, { state: "idle in transaction" }), b(2, { blockedBy: [1], lockOn: "orders", lockRow: true }), b(3, { mayStop: false }), b(4, { state: "idle" }) ] }); }
  asked.push(String(url));
  return answer({ database: new URL(url, "http://x/").searchParams.get("database"), bytes: 1e6, countedSince: new Date().toISOString(), replica: false,
    tables: [{ schema: "public", name: "orders", kind: "table", rows: 5, deadRows: 0, totalBytes: 9e5, tableBytes: 5e5, toastBytes: 0, indexBytes: 4e5, seqScans: 1, indexScans: 0, vacuumed: null }],
    indexes: [{ schema: "public", table: "orders", name: "orders_pkey", definition: "CREATE UNIQUE INDEX orders_pkey ON public.orders USING btree (id)", bytes: 1e5, scans: 0, needed: "primary" },
      { schema: "public", table: "orders", name: "orders_note", definition: "CREATE INDEX orders_note ON public.orders USING btree (note)", bytes: 3e5, scans: 0 }] });
};
const errors = []; addEventListener("error", (e) => errors.push(e.message));
const button = (text, from = document) => [...from.querySelectorAll("button")].find((x) => x.textContent.trim() === text);
(async () => {
  const pane = document.querySelector("#pane");
  createRoot(pane).render(<PgServerDialog view="activity" database="shop" databases={["shop", "other"]} onOpenSql={(...a) => opened.push(a)} onOpenTable={(...a) => opened.push(a)} onAuthError={() => {}} onClose={() => {}} />);
  await wait(200);
  const rows = () => [...document.querySelectorAll(".pg-row")];
  const out = { rows: rows().map((r) => r.children[2].textContent), heights: rows().map((r) => r.offsetHeight) };
  const waiting = rows()[1].querySelector(".pg-wait").getBoundingClientRect(), action = rows()[1].querySelector(".pg-action").getBoundingClientRect();
  out.waitSeen = waiting.width > 40 && waiting.right <= action.left;
  out.mayNot = rows()[2].querySelector(".pg-action button").disabled;
  const stop = rows()[1].querySelector(".pg-action button");
  stop.focus(); stop.click(); await wait();
  out.sure = stop.textContent; out.askedAfterOne = asked.length;
  stop.click(); await wait(150);
  out.stop = asked.splice(0);
  out.stopping = rows()[1].querySelector(".pg-action").textContent;
  rows()[0].click(); await wait();
  out.detail = document.querySelector(".pg-detail").textContent;
  await wait(2300);
  out.looks = looks;
  button("Pause").click(); await wait(); const at = looks; await wait(2300);
  out.pausedLooks = looks - at;
  button("Table sizes").click(); await wait(150);
  out.table = document.querySelector(".redis-key-link").textContent;
  button("Indexes").click(); await wait(150);
  out.sizes = asked.splice(0);
  out.warned = document.querySelector(".inline-banner.warning")?.textContent;
  out.drops = [...document.querySelectorAll("tbody tr")].map((r) => [r.children[0].textContent, r.querySelectorAll(".pg-action button").length]);
  button("Drop…").click(); out.opened = opened;
  out.errors = errors;
  return out;
})().then((x) => x, (e) => ({ error: String(e && e.stack || e) }))
  .then((x) => { const r = new XMLHttpRequest(); r.open("POST", "/"); r.send(JSON.stringify(x)); });
`;

test("the server dialog shows who holds up whom and stops only what was meant", { skip: !hasBrowser }, async (t) => {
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
  assert.deepEqual(seen.rows, ["1", "2", "3"]);
  assert.ok(seen.heights.every((h) => h === seen.heights[0] && h <= 28), String(seen.heights));
  assert.ok(seen.waitSeen, "a long query hides what it waits for");
  assert.equal(seen.mayNot, true);
  assert.deepEqual([seen.sure, seen.askedAfterOne], ["Stop it?", 0]);
  assert.deepEqual(seen.stop, [{ pid: 2, started: 20, queryStarted: 200, how: "cancel" }]);
  assert.equal(seen.stopping, "Stopping…");
  assert.match(seen.detail, /select 1 x/);
  assert.ok(seen.looks >= 3, String(seen.looks));
  assert.equal(seen.pausedLooks, 0);
  assert.equal(seen.table, "orders");
  assert.deepEqual(seen.sizes, ["./api/sizes?database=shop"]);
  assert.match(seen.warned, /short time/);
  assert.deepEqual(seen.drops, [["orders_note", 1], ["orders_pkey", 0]]);
  assert.match(seen.opened[0][1], /^-- To have it back: .*\ndrop index concurrently public\.orders_note;$/);
});
