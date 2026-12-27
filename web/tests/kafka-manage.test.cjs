// Kafka's Manage dialog and search row in a real browser, with the page's own files.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { hasBrowser, runPage } = require("./browser-page.cjs");
const load = name => fs.readFileSync(path.join(__dirname, "../public/panels/kafka", name), "utf8");

test("a topic is made without typing a code, deleting one asks for it; the search row holds together", {skip: !hasBrowser}, async t => {
  const html = load("index.html"), body = html.slice(html.indexOf("<header>"), html.indexOf("<script"));
  const page = `<!DOCTYPE html><meta charset="utf-8"><style>${load("ui.css")}</style>${body}<script>
    const $ = id => document.getElementById(id), T = s => s, turkish = false, writable = true, cluster = "lab", sent = [];
    let selected = {Name: "orders", ID: "1", Partitions: [{Partition: 0}]}, view = "messages", group = "", partition = "all";
    const node = (tag, text) => { const e = document.createElement(tag); e.textContent = text; return e; };
    const action = (text, act) => { const b = node("button", text); b.type = "button"; b.onclick = act; return b; };
    const modal = () => { $("dialogBody").replaceChildren(); if (!$("modal").open) $("modal").showModal(); return $("dialogBody"); };
    const refresh = () => {}, api = async (p, o) => { sent.push(JSON.parse(o.body)); return new Response('{"result":"ok"}'); };
    ${load("admin.js")}</script><script>(async () => {
      const wait = () => new Promise(done => setTimeout(done, 30)), seen = {};
      const type = (el, v) => { el.value = v; el.dispatchEvent(new Event("input", {bubbles: true})); };
      const open = op => { management(); const s = $("dialogBody").querySelector("select"); s.value = op; s.onchange(); return $("dialogBody").querySelector("form"); };
      let f = open("create"), b = f.querySelector("[type=submit]");
      seen.create = {code: !!f.querySelector("code"), empty: b.disabled};
      type(f.querySelector("input"), "invoices");
      seen.create.ready = !b.disabled;
      b.click(); await wait();
      f = open("delete"); b = f.querySelector("[type=submit]");
      seen.remove = {before: b.disabled, code: f.querySelector("code").textContent};
      type(f.querySelector("input"), "delete orders");
      seen.remove.after = b.disabled;
      b.click(); await wait();
      seen.sent = sent.map(c => [c.Action, c.Topic, c.Confirm]);
      $("modal").close();
      $("messagesTab").hidden = $("controls").hidden = $("find").hidden = false;
      const shown = id => getComputedStyle($(id)).display !== "none", at = id => $(id).getBoundingClientRect();
      for (const width of [1100, 560]) {
        document.body.style.width = width + "px";
        const q = $("query"), ink = document.createElement("canvas").getContext("2d");
        ink.font = getComputedStyle(q).font;
        const whole = ink.measureText(q.placeholder).width <= q.clientWidth - 20;
        $("cancelScan").disabled = true;
        const idle = [shown("all"), shown("cancelScan")], place = [at("all").left, at("all").top];
        $("cancelScan").disabled = false;
        seen[width] = {whole, idle, scanning: [shown("all"), shown("cancelScan")], same: place[0] === at("cancelScan").left && place[1] === at("cancelScan").top};
      }
      return seen;
    })().then(x => x, e => ({error: String(e.stack)})).then(x => fetch("/", {method: "POST", body: JSON.stringify(x)}));</script>`;
  const seen = JSON.parse(await runPage(t, page));
  assert.equal(seen.error, undefined);
  assert.deepEqual(seen.create, {code: false, empty: true, ready: true});
  assert.deepEqual(seen.remove, {before: true, code: "delete orders", after: false});
  assert.deepEqual(seen.sent, [["create", "invoices", "create invoices"], ["delete", "orders", "delete orders"]]);
  for (const width of [1100, 560]) assert.deepEqual(seen[width], {whole: true, idle: [true, false], scanning: [false, true], same: true}, `at ${width}`);
});
