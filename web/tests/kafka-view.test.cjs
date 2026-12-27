const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const {readFileSync} = require("node:fs");
const load = name => readFileSync(require.resolve("../public/panels/kafka/" + name), "utf8");

test("a record's time is local and names its day only when it is not today", () => {
  const src = load("extras.js"), ctx = {Date};
  vm.runInNewContext(src.slice(src.indexOf("const pad"), src.indexOf("// One width")), ctx);
  assert.match(ctx.localTime(new Date().toISOString()), /^\d\d:\d\d:\d\d\.\d{3}$/);
  assert.equal(ctx.localTime(new Date(2020, 0, 2, 3, 4, 5, 6).toISOString()), "2020-01-02 03:04:05.006");
  assert.equal(ctx.localTime("-1 (none)"), "-1 (none)");
});
test("every text of the page has a Turkish one", () => {
  const src = load("extras.js"), html = load("index.html");
  const ctx = {};
  vm.runInNewContext("this.tr = " + src.slice(src.indexOf("const tr = ") + 11, src.indexOf("function T(")), ctx);
  const same = new Set(["Partition", "Offset", "JSONPath", "Regex", "Schema Registry", "n", "f", "/", "★", "☆", "1", "2"]);
  const texts = [...html.matchAll(/<(?:button|option|h2|span|p|dd)[^>]*>([^<]+)</g), ...html.matchAll(/(?:placeholder|title|aria-label)="([^"]+)"/g)].map(m => m[1].trim()).filter(Boolean);
  assert.ok(texts.length > 30);
  assert.deepEqual(texts.filter(s => !same.has(s) && !Object.hasOwn(ctx.tr, s)), []);
});
