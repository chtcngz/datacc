const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const {readFileSync} = require("node:fs");
const load = name => readFileSync(require.resolve("../public/panels/kafka/" + name), "utf8");

test("a change of theme is taken over without loading the page again", () => {
  const src = load("extras.js"), colors = {}, listeners = {};
  const root = {dataset: {}, style: {setProperty: (k, v) => { colors[k] = v; }, removeProperty: k => { delete colors[k]; }}};
  const ctx = {URLSearchParams, location: {hash: "#theme=dark&bg=%23000&fs=1.1"}, CSS: {supports: () => true},
    document: {documentElement: root}, window: {addEventListener: (type, fn) => { listeners[type] = fn; }}};
  vm.runInNewContext(src.slice(src.indexOf("function applyTheme"), src.indexOf("if (turkish) {")), ctx);
  assert.equal(root.dataset.theme, "dark");
  assert.deepEqual(colors, {"--fs": 1.1, "--bg": "#000"});
  ctx.location.hash = "#theme=light";
  listeners.hashchange();
  assert.equal(root.dataset.theme, "light");
  assert.equal(colors["--bg"], undefined, "the dark background stayed");
});
test("requests carry the token of the page around the panel, beside their own headers", async () => {
  const src = load("ui.js"), sent = [];
  const ctx = {parent: {dataccToken: () => "secret"}, fetch: (url, init) => sent.push({url, init})};
  vm.runInNewContext(src.slice(src.indexOf("function api("), src.indexOf("// Retry a read")), ctx);
  ctx.api("manage", {method: "POST", headers: {"X-Datacc-Change": "confirm"}});
  assert.equal(sent[0].url, "../../api/kafka/manage");
  assert.deepEqual({...sent[0].init.headers}, {"X-Datacc-Change": "confirm", "X-Auth-Token": "secret"});
  ctx.parent = {};
  ctx.api("cluster");
  assert.deepEqual({...sent[1].init.headers}, {});
});
