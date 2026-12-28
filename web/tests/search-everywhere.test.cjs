// Search everywhere in a real browser: tables, Redis keys, Kafka topics and NATS streams in one list.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const esbuild = require("esbuild");
const { hasBrowser, runPage } = require("./browser-page.cjs");

const entry = `
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { SearchEverywhere } from "./src/components/SearchEverywhere";

const wait = (ms = 60) => new Promise((done) => setTimeout(done, ms));
const asked = [], opened = [];
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
window.fetch = async (url) => {
  const u = new URL(url, "http://x/"), name = u.pathname.split("/api/")[1];
  asked.push(name + u.search);
  if (name === "kafka/topics") return json([{ name: "__order_state", partitions: 50 }, { name: "orders", partitions: 1 }, ...Array.from({ length: 9 }, (_, i) => ({ name: "order-" + i, partitions: 3 }))]);
  if (name === "nats/streams") return json({ error: { code: "BAD_REQUEST", message: "denied" } }, 400);
  return json({ cursor: "0", hasMore: false, dbSize: 40, scanned: 40, keys: [{ key: "order:10", type: "hash", ttl: -1 }, { key: "order:9", type: "string", ttl: -1 }] });
};
const item = (label, more) => ({ id: label, label, detail: "shop.public", icon: <i />, run: () => opened.push("table " + label), ...more });
const items = [item("orders"), item("customers"), item("Reorder", { action: true })];
const kafka = {}, nats = {}, open = (engine, name) => opened.push(engine + " " + name);
let set;
function App() {
  const [show, setShow] = useState("all");
  set = setShow;
  const servers = { current: "kafka", postgres: true, redis: { db: 2 }, kafka, nats, open };
  return show && <SearchEverywhere key={show} title="Search" placeholder="Search" items={items} servers={show === "all" ? servers : undefined} onClose={() => setShow("")} />;
}
const errors = []; addEventListener("error", (e) => errors.push(e.message));
const input = () => document.querySelector(".search-everywhere input");
const type = (text) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input(), text); input().dispatchEvent(new Event("input", { bubbles: true })); };
const press = async (key, more) => { input().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more })); await wait(); };
const list = () => [...document.querySelectorAll(".se-head, .search-everywhere-item, .results-empty")].map((e) => (e.classList.contains("active") ? "> " : "") + [...e.children].map((c) => c.textContent).filter(Boolean).join(" · ") || e.textContent);
(async () => {
  createRoot(document.querySelector("#pane")).render(<App />);
  await wait();
  const out = { empty: list(), askedAtOnce: [...asked] };
  type("o"); await wait(20); type("or"); await wait(20); type("order"); await wait(400);
  out.order = list();
  out.asked = [...asked];
  await press("ArrowDown"); await press("ArrowDown");
  out.moved = list().find((l) => l.startsWith("> "));
  const box = document.querySelector(".search-everywhere").getBoundingClientRect();
  out.outside = [...document.querySelectorAll(".search-everywhere *")].filter((e) => e.getBoundingClientRect().right > box.right + 1).length;
  for (let i = 0; i < 20 && !out.more; i++) { await press("ArrowDown"); if (document.querySelector(".se-more.active")) out.more = document.querySelector(".se-more.active").textContent; }
  await press("Enter");
  out.kafkaTab = [document.querySelector(".se-tab.active").textContent, document.querySelectorAll(".search-everywhere-item").length, document.activeElement === input()];
  await press("Tab", { shiftKey: true });
  out.redisTab = [document.querySelector(".se-tab.active").textContent, ...list()];
  await press("ArrowDown"); await press("Enter");
  out.closed = !input();
  set("recent"); await wait(); type("order"); await wait(300);
  out.recent = [...list(), document.querySelectorAll(".se-tab").length];
  out.opened = opened; out.errors = errors; out.askedInAll = asked.length;
  return out;
})().then((x) => x, (e) => ({ error: String(e && e.stack || e) }))
  .then((x) => { const r = new XMLHttpRequest(); r.open("POST", "/"); r.send(JSON.stringify(x)); });
`;

test("names of every server are found while one types, and opened with the keyboard", { skip: !hasBrowser }, async (t) => {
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
  // Nothing typed: no server is asked.
  assert.deepEqual(seen.askedAtOnce, []);
  assert.deepEqual(seen.empty, ["PostgreSQL", "> orders · shop.public", "customers · shop.public", "Actions", "Reorder · shop.public"]);
  // A word typed in one go is one search, and the screen in view (Kafka) comes first.
  assert.deepEqual(seen.asked.sort(), ["kafka/topics", "nats/streams", "redis/find?text=order&cursor=0"]);
  assert.deepEqual(seen.order, [
    "Kafka topics", "> orders · 1 partition", "order-0 · 3 partitions", "order-1 · 3 partitions", "order-2 · 3 partitions", "7 more",
    "PostgreSQL", "orders · shop.public",
    "Redis keys", "order:9 · string in db2", "order:10 · hash in db2",
    "Actions", "Reorder · shop.public",
    "NATS streams · This login may not list the streams.",
  ]);
  assert.equal(seen.moved, "> order-1 · 3 partitions");
  assert.equal(seen.outside, 0);
  assert.equal(seen.more, "7 more");
  assert.deepEqual(seen.kafkaTab, ["Kafka topics", 11, true]);
  assert.deepEqual(seen.redisTab, ["Redis keys", "Redis keys · All 40 keys looked at", "> order:9 · string in db2", "order:10 · hash in db2"]);
  assert.equal(seen.closed, true);
  assert.deepEqual(seen.recent, ["> orders · shop.public", "Reorder · shop.public", 0]);
  assert.deepEqual(seen.opened, ["redis order:10"]);
  assert.equal(seen.askedInAll, 3);
});
