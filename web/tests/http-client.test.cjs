// The API client's screen in a real browser: what a click or a typed character does.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const esbuild = require("esbuild");
const { hasBrowser, runPage } = require("./browser-page.cjs");

const entry = `
import React from "react";
import { createRoot } from "react-dom/client";
import { HttpWorkspace } from "./src/components/HttpWorkspace";

const wait = (ms = 60) => new Promise((done) => setTimeout(done, ms));
const $ = (q) => document.querySelector(q);
const all = (q) => [...document.querySelectorAll(q)];
const named = (label) => { const e = $('[aria-label="' + label + '"]'); if (!e) throw Error("not there: " + label); return e; };
const button = (text) => { const e = all("button").find((b) => b.textContent.trim() === text); if (!e) throw Error("no button " + text); return e; };
const click = async (e) => { e.click(); await wait(); };
const type = async (e, text) => {
  const proto = e.tagName === "TEXTAREA" ? HTMLTextAreaElement : HTMLInputElement;
  Object.getOwnPropertyDescriptor(proto.prototype, "value").set.call(e, text);
  e.dispatchEvent(new Event("input", { bubbles: true })); await wait();
};
const key = async (e, k, more = {}) => { e.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...more })); await wait(); };
const errors = []; addEventListener("error", (e) => errors.push(e.message));

const sent = [];
const saved = { collections: [{ id: "c", name: "Shop", requests: [{ id: "1", name: "Orders / Create", method: "GET", url: "http://a.test/orders?x=1" }, { id: "2", name: "Health", method: "GET", url: "http://a.test/health" }] }],
  environments: [], open: [{ id: "1", name: "Orders / Create", method: "GET", url: "http://a.test/orders?x=1" }], active: "1" };
const answer = { status: 200, statusText: "OK", proto: "HTTP/1.1", url: "http://a.test/orders", redirects: 0, headers: [{ name: "Content-Type", value: "application/json" }, { name: "Set-Cookie", value: "sid=1; Path=/" }],
  text: '{"items":[{"sku":"A"},{"sku":"B"}]}', data: "", size: 35, durationMs: 4 };
window.fetch = async (url, init) => {
  const send = String(url).includes("/http/send");
  if (send) sent.push(JSON.parse(init.body));
  const body = send ? answer : init?.method === "PUT" ? {} : saved;
  return new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
};

(async () => {
  const out = {};
  createRoot($("#pane")).render(<HttpWorkspace hidden={false} showExplorer />);
  await wait(200);
  out.tree = all(".http-items .http-item-name").map((e) => e.textContent);
  out.path = $(".http-path").textContent;

  await click(named("Method: GET"));
  out.methods = all("[role=option]").map((e) => e.textContent);
  await key(document.activeElement, "p");
  out.byLetter = document.activeElement.textContent;
  await click(document.activeElement);
  out.method = $(".http-method-button").textContent;
  await click(named("Method: POST"));
  await click(button("Another method…"));
  await type(named("Method"), "propfind");
  await key(named("Method"), "Enter");
  out.other = $(".http-method-button").textContent;

  await click(button("Params1"));
  const address = named("Address");
  await type(address, "http://a.test/orders?x=1&limit=20");
  out.limit = named("Params: value 2").value;
  await type(named("Params: value 2"), "3 0");
  out.address = address.value;
  await click(named("Use x"));
  out.withoutX = address.value;
  await click(button("Bulk edit"));
  out.bulk = named("Params as text").value;
  await type(named("Params as text"), "x: 2");
  await click(button("Edit as a table"));
  out.afterBulk = address.value;

  await click(button("Send"));
  await wait(150);
  out.sent = [sent[0]?.method, sent[0]?.url];
  out.tabs = all(".http-answer [role=tab]").map((e) => e.textContent);
  await click(named("Search in the answer"));
  await type($(".http-find input"), "sku");
  await key($(".http-find input"), "Enter");
  out.search = [$(".http-find [role=status]").textContent, all(".http-body mark").length];
  await key($(".http-find input"), "Escape");
  await click(named("Filter with a path, such as $.items[*].id"));
  await type(named("Filter"), "$..sku");
  out.filter = [$(".http-find [role=status]").textContent, $(".http-json").textContent.replace(/\\s+/g, "")];
  await click(button("Preview"));
  out.table = all(".http-table td").map((e) => e.textContent);
  await click(button("Cookies1"));
  out.cookie = all(".http-table td").slice(0, 2).map((e) => e.textContent);

  await click(button("Code"));
  out.code = $(".http-code pre").textContent;
  await click(named("Show the answer beside the request"));
  out.beside = !!$(".http-split.beside .http-answer");
  await click(all('[role=tab]').find((e) => e.textContent === "Body"));
  await click(all('.http-kind-radios label').find((e) => e.textContent === "GraphQL").querySelector("input"));
  out.graphql = !!named("GraphQL query");

  await click(named("Folder Orders: more"));
  await click(button("Rename…"));
  await type(named("Name"), "Sales");
  await click(button("OK"));
  out.renamed = [$(".http-path").textContent, all(".http-group .http-item-name").map((e) => e.textContent)];
  await click($('.http-group [title="Sales"]'));
  out.closed = all(".http-items .http-item-name").map((e) => e.textContent);
  out.errors = errors;
  return out;
})().then((x) => x, (e) => ({ error: String(e && e.stack || e), errors }))
  .then((x) => { const r = new XMLHttpRequest(); r.open("POST", "/"); r.send(JSON.stringify(x)); });
`;

async function pageOf(contents) {
  const web = path.join(__dirname, "..");
  const built = await esbuild.build({
    stdin: { contents, resolveDir: web, loader: "tsx" },
    bundle: true, write: false, format: "iife", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' }, logLevel: "silent",
  });
  const js = built.outputFiles[0].text.replaceAll("</script", "<\\/script");
  const css = fs.readFileSync(path.join(web, "src/theme.css"), "utf8");
  const view = fs.readFileSync(path.join(web, "public/panels/json-view.js"), "utf8");
  return `<!DOCTYPE html><html data-theme="dark"><meta charset="utf-8"><style>${css}</style><div id="pane" style="height:700px"></div><script>${view}</script><script>${js}</script></html>`;
}
const show = async (t, contents) => JSON.parse(await runPage(t, await pageOf(contents)));

test("the API client's screen", { skip: !hasBrowser }, async (t) => {
  const seen = await show(t, entry);
  assert.equal(seen.error, undefined);
  assert.deepEqual(seen.errors, []);
  assert.deepEqual(seen.tree, ["Shop", "Orders", "Create", "Health"]);
  assert.equal(seen.path, "Shop / Orders / Create");
  // Until 0.25 the field with GET in it offered GET alone.
  assert.deepEqual(seen.methods, ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS", "Another method…"]);
  assert.deepEqual([seen.byLetter, seen.method, seen.other], ["POST", "POST", "PROPFIND"]);
  assert.equal(seen.limit, "20");
  assert.equal(seen.address, "http://a.test/orders?x=1&limit=3%200");
  assert.equal(seen.withoutX, "http://a.test/orders?limit=3%200");
  assert.equal(seen.bulk, "// x: 1\nlimit: 3 0");
  assert.equal(seen.afterBulk, "http://a.test/orders?x=2");
  assert.deepEqual(seen.sent, ["PROPFIND", "http://a.test/orders?x=2"]);
  assert.deepEqual(seen.tabs, ["Body", "Cookies1", "Headers2"]);
  assert.deepEqual(seen.search, ["2 of 2", 2]);
  assert.deepEqual(seen.filter, ["2 found", '["A","B"]']);
  assert.deepEqual(seen.table, ["A", "B"]);
  assert.deepEqual(seen.cookie, ["sid", "1"]);
  assert.match(seen.code, /^curl -X PROPFIND 'http:\/\/a\.test\/orders\?x=2'/);
  assert.deepEqual([seen.beside, seen.graphql], [true, true]);
  assert.deepEqual(seen.renamed, ["Shop / Sales / Create", ["Shop", "Sales"]]);
  assert.deepEqual(seen.closed, ["Shop", "Sales", "Health"]);
});

// The API client lies over the PostgreSQL or Redis screen that was open before it: a click where that one has
// its splitter went to the splitter, and what was typed next went into the address.
const behind = `
import React from "react";
import { createRoot } from "react-dom/client";
import { Panel, PanelGroup, PanelResizeHandle } from "react-resizable-panels";

const Screen = ({ hidden }) => <div className="ide-body" style={{ width: 600, height: 400 }}>
  <textarea style={{ width: "100%", height: "100%" }} />
  <div className="engine-pane" hidden={hidden}><PanelGroup direction="vertical"><Panel /><PanelResizeHandle className="resize-handle-v" /><Panel /></PanelGroup></div>
</div>;
(async () => {
  const root = createRoot(document.querySelector("#pane")), out = [];
  for (const hidden of [false, true]) {
    root.render(<Screen hidden={hidden} />);
    await new Promise((done) => setTimeout(done, 150));
    const pane = document.querySelector(".engine-pane").getBoundingClientRect();
    const at = { clientX: pane.x + pane.width / 2, clientY: pane.y + pane.height / 2 };
    const down = new PointerEvent("pointerdown", { bubbles: true, cancelable: true, isPrimary: true, ...at });
    (hidden ? document.querySelector("textarea") : document.querySelector("[data-resize-handle]")).dispatchEvent(down);
    document.body.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, isPrimary: true, ...at }));
    out.push(down.defaultPrevented);
  }
  return out;
})().then((x) => x, (e) => String(e && e.stack || e))
  .then((x) => { const r = new XMLHttpRequest(); r.open("POST", "/"); r.send(JSON.stringify(x)); });
`;

test("a splitter of the screen behind takes no clicks", { skip: !hasBrowser }, async (t) => {
  assert.deepEqual(await show(t, behind), [true, false]);
});

// Rıhtım around datacc: it gives a service, which waits for the requests kept there, and is asked for it again.
const inside = `
import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { HttpWorkspace } from "./src/components/HttpWorkspace";
import { onHostService } from "./src/engineHost";
window.fetch = async (url, init) => {
  if (String(url).includes("/http/send")) { parent.postMessage({ type: "test-sent", sent: JSON.parse(init.body) }, "*"); }
  return new Response(JSON.stringify(String(url).includes("/http/send") ? { status: 200, headers: [], text: "{}", data: "", url: "", proto: "", size: 2, durationMs: 1 } : null), { headers: { "Content-Type": "application/json" } });
};
function Page() {
  const [service, setService] = useState(null);
  useEffect(() => onHostService((s) => { setService(s); return true; }), []);
  return <HttpWorkspace hidden={false} showExplorer service={service} />;
}
createRoot(document.querySelector("#pane")).render(<Page />);
`;
test("a service given by the program around datacc", { skip: !hasBrowser }, async (t) => {
  const page = await pageOf(inside);
  const seen = await show(t, `
const wait = (ms = 80) => new Promise((done) => setTimeout(done, ms));
(async () => {
  const frame = document.createElement("iframe"), heard = [];
  frame.style.cssText = "width:1200px;height:700px";
  const document_ = { openapi: "3.0.1", paths: { "/orders/{id}": { get: { tags: ["orders"], parameters: [{ name: "id", in: "path", required: true, schema: { type: "integer" } }] } } } };
  const give = (id, paths = document_.paths) => frame.contentWindow.postMessage({ type: "http-open", id, source: "shop/orders", name: "orders", base: "http://orders:8080", document: { openapi: "3.0.1", paths } }, "*");
  const keptStore = { collections: [{ id: "k", name: "Kept", requests: [] }], environments: [], history: [] };
  addEventListener("message", async (e) => {
    heard.push(e.data);
    // The service is given before the kept requests are: it must not be lost with them.
    if (e.data.type === "http-load") { give("1"); await wait(300); frame.contentWindow.postMessage({ type: "http-store", store: keptStore }, "*"); }
  });
  frame.src = URL.createObjectURL(new Blob([${JSON.stringify(page).replaceAll("</script", "<\\/script")}], { type: "text/html" })) + "#engines=host";
  document.querySelector("#pane").append(frame);
  for (let i = 0; i < 60 && !heard.some((m) => m.type === "http-opened"); i++) await wait();
  await wait();
  const $ = (q) => frame.contentDocument.querySelector(q), all = (q) => [...frame.contentDocument.querySelectorAll(q)];
  const click = async (e) => { e.click(); await wait(); };
  const button = (text) => all("button").find((b) => b.textContent.trim() === text);
  const out = { tree: all(".http-items .http-item-name").map((e) => e.textContent), notice: $(".http-note").textContent.trim() };
  await click($('.http-item-open[title="http://orders:8080/orders/{id}"]'));
  await click(button("Send"));
  out.refused = $(".http-answer").textContent;
  const field = $('[aria-label="Path: id"]');
  Object.getOwnPropertyDescriptor(frame.contentWindow.HTMLInputElement.prototype, "value").set.call(field, "42");
  field.dispatchEvent(new frame.contentWindow.Event("input", { bubbles: true })); await wait();
  await click(button("Send"));
  out.sent = heard.filter((m) => m.type === "test-sent").map((m) => m.sent.url);
  await click($('[aria-label="Collection orders: more"]'));
  await click(button("Update from the service"));
  out.refresh = heard.find((m) => m.type === "http-refresh");
  give("2", { ...document_.paths, "/health": { get: {} } });
  await wait(900);
  out.opened = heard.filter((m) => m.type === "http-opened");
  out.saved = heard.filter((m) => m.type === "http-save").at(-1)?.store.collections.map((c) => [c.name, c.source, c.requests.length]);
  return out;
})().then((x) => x, (e) => ({ error: String(e && e.stack || e) }))
  .then((x) => { const r = new XMLHttpRequest(); r.open("POST", "/"); r.send(JSON.stringify(x)); });
`);
  assert.equal(seen.error, undefined);
  assert.deepEqual(seen.tree, ["Kept", "orders", "orders", "/orders/{id}"]);
  assert.match(seen.notice, /^orders: 1 request from the service\./);
  assert.match(seen.refused, /Give id a value under Params/);
  assert.deepEqual(seen.sent, ["http://orders:8080/orders/42"]);
  assert.deepEqual(seen.refresh, { type: "http-refresh", source: "shop/orders" });
  assert.deepEqual(seen.opened.map((m) => [m.id, m.requests, m.added, m.fresh]), [["1", 1, 1, true], ["2", 2, 1, false]]);
  assert.deepEqual(seen.saved, [["Kept", null, 0], ["orders", "shop/orders", 2]]);
});
