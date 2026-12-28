// The Redis screen in a real browser: watching commands live, and a new key that is a stream.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const esbuild = require("esbuild");
const { hasBrowser, runPage } = require("./browser-page.cjs");

const entry = `
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { RedisWorkspace } from "./src/components/RedisWorkspace";

const wait = (ms = 80) => new Promise((done) => setTimeout(done, ms));
const json = (x, status = 200) => new Response(JSON.stringify(x), { status, headers: { "Content-Type": "application/json" } });
const saved = [], asked = [];
let feed, stopped = false, busy = false;
window.fetch = async (url, init = {}) => {
  const { pathname } = new URL(url, "http://x/");
  if (pathname.endsWith("/redis/monitor")) {
    asked.push(JSON.parse(init.body));
    if (busy) return json({ error: { code: "REDIS_ERROR", message: "not started, to protect Redis" } }, 400);
    init.signal.addEventListener("abort", () => { stopped = true; feed.error(new DOMException("x", "AbortError")); });
    return new Response(new ReadableStream({ start(c) { feed = c; } }), { headers: { "Content-Type": "text/event-stream" } });
  }
  if (pathname.endsWith("/redis/key") && init.method === "PUT") {
    const body = JSON.parse(init.body); saved.push(body);
    return json({ key: body.key, type: body.type, ttl: -1, streamEntries: [{ id: "1-1", fields: body.hashEntries }] });
  }
  if (pathname.endsWith("/redis/keys")) return json({ cursor: "0", hasMore: false, dbSize: 0, scanned: 0, keys: [] });
  return json({});
};
const send = (batch) => feed.enqueue(new TextEncoder().encode("data: " + JSON.stringify(batch) + "\\n\\n"));
const cmd = (name, args) => ({ time: 1, db: 0, client: "10.0.0.7:5000", name, args });
const type = (el, value) => { Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set.call(el, value); el.dispatchEvent(new Event(el.tagName === "SELECT" ? "change" : "input", { bubbles: true })); };
const button = (text) => [...document.querySelectorAll("button")].find((b) => b.offsetHeight && b.textContent.trim().startsWith(text));
function App() {
  const [session, setSession] = useState({ connected: true, host: "h", port: 6379, db: 0, dbSize: 0, serverVersion: "7" });
  return <div style={{ display: "flex", width: 1000, height: 600 }}><RedisWorkspace session={session} showExplorer dockSide="left" onToggleDockSide={() => {}} onSessionChange={setSession} onAuthError={() => {}} /></div>;
}
(async () => {
  createRoot(document.querySelector("#pane")).render(<App />);
  await wait(200);
  const seen = {};
  const box = () => document.querySelector("[aria-label='Redis live commands']");
  const rows = () => [...box().querySelectorAll(".redis-pubsub-row .redis-pubsub-text")].map((r) => r.textContent.trim());
  button("Live commands").click(); await wait();
  button("Watch").click(); await wait();
  send({ commands: [] });
  send({ commands: [cmd("GET", "a"), cmd("SET", "cart:7 x"), cmd("GET", "b")] }); await wait();
  seen.rows = rows(); seen.foot = box().querySelector(".redis-server-foot").textContent;
  type(box().querySelector("[aria-label='Filter commands']"), "cart"); await wait();
  seen.filtered = rows();
  button("Stop").click(); await wait();
  seen.stopped = stopped; seen.again = !!button("Watch"); seen.noError = !box().querySelector("[role=alert]"); seen.starts = asked.length;
  type(box().querySelector("[aria-label='Filter commands']"), "");
  type(box().querySelector("[aria-label='How long to watch']"), "10"); await wait();
  button("Watch").click(); await wait();
  send({ commands: [] }); send({ commands: [], done: true }); feed.close(); await wait();
  seen.over = box().querySelector(".redis-server-foot").textContent.startsWith("The time is over"); seen.asked = asked;
  busy = true; button("Watch").click(); await wait();
  seen.refused = box().querySelector("[role=alert]").textContent;

  button("New key").click(); await wait();
  type(document.querySelector("#nk-name"), "events"); type(document.querySelector("#nk-type"), "stream"); await wait();
  button("Create Key").click(); await wait();
  seen.empty = document.querySelector(".form-error").textContent;
  button("Add Field").click(); button("Add Field").click(); await wait(); button("Add Field").click(); await wait();
  type(document.querySelector("[aria-label='Field 1']"), "type"); await wait();
  type(document.querySelector("[aria-label='Value 1']"), "order"); await wait();
  type(document.querySelector("[aria-label='Field 2']"), "id"); await wait();
  button("Create Key").click(); await wait();
  seen.saved = saved; seen.closed = !document.querySelector("#nk-name");
  return seen;
})().then((x) => x, (e) => ({ error: String(e && e.stack || e) }))
  .then((x) => { const r = new XMLHttpRequest(); r.open("POST", "/"); r.send(JSON.stringify(x)); });
`;

test("commands are watched, and a stream is made", { skip: !hasBrowser }, async (t) => {
  const web = path.join(__dirname, "..");
  const built = await esbuild.build({
    stdin: { contents: entry, resolveDir: web, loader: "tsx" },
    bundle: true, write: false, format: "iife", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' }, logLevel: "silent",
  });
  const js = built.outputFiles[0].text.replaceAll("</script", "<\\/script");
  const css = fs.readFileSync(path.join(web, "src/theme.css"), "utf8");
  const seen = JSON.parse(await runPage(t, `<!DOCTYPE html><html data-theme="dark"><meta charset="utf-8"><style>${css}</style>
    <div id="pane"></div><script>${fs.readFileSync(path.join(web, "public/panels/json-view.js"), "utf8")}</script><script>${js}</script></html>`));
  assert.equal(seen.error, undefined);
  assert.deepEqual(seen.rows, ["GET a", "SET cart:7 x", "GET b"]);
  assert.equal(seen.foot, "3 commands · GET 2 · SET 1");
  assert.deepEqual(seen.filtered, ["SET cart:7 x"]);
  assert.deepEqual([seen.stopped, seen.again, seen.noError, seen.starts], [true, true, true, 1]);
  assert.equal(seen.over, true);
  assert.deepEqual(seen.asked.map((a) => a.seconds), [60, 10, 10]);
  assert.match(seen.refused, /to protect Redis/);
  assert.match(seen.empty, /at least one field/);
  assert.equal(seen.closed, true);
  assert.deepEqual(seen.saved, [{ key: "events", type: "stream", op: "set", expected: { type: "none" }, hashEntries: [{ field: "type", value: "order" }, { field: "id", value: "" }], field: "" }]);
});
