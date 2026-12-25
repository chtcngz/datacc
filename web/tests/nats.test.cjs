const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const vm = require("node:vm");

const source = readFileSync(require.resolve("../public/panels/nats/nats.js"), "utf8");
function studio() {
  const c = vm.createContext({
    esc: s => String(s).replaceAll("<", "&lt;"), __: (s, ...a) => s.replace(/\{(\d)\}/g, (m, i) => a[i]), loadingNote: () => "...",
  });
  vm.runInContext(source, c);
  return c;
}

test("NATS pages keep one inventory and expose every stream exactly once", () => {
  const c=studio();
  const report={status:"ok", streams:Array.from({length:101},(_,i)=>({name:"s"+i}))};
  const names=[];
  for(const start of [0,50,100]){
    const page=c.natsReport(report,start);
    assert.match(page,/data-ns-count="101"/);
    assert.ok((page.match(/<tr>/g)||[]).length<=51);
    names.push(...Array.from(page.matchAll(/data-ns-stream="([^"]+)"/g),m=>m[1]));
  }
  assert.deepEqual(names,report.streams.map(s=>s.name));
});

test("NATS never coerces sequences or trusts server markup", () => {
  const html = studio().natsReport({ status: "ok", name: "<img>", streams: [
    { name: "<script>", messages: "1", first: "9007199254740993", last: "18446744073709551615" },
  ] });
  // Digits are grouped by markup. The text a reader sees or copies is exact.
  assert.match(html.replace(/<\/?span[^>]*>/g, ""), />9007199254740993</);
  assert.match(html.replace(/<\/?span[^>]*>/g, ""), />18446744073709551615</);
  assert.doesNotMatch(html, /<img>|<script>/);
});

test("NATS distinguishes an empty list from a failed or partial read", () => {
  const c = studio();
  assert.match(c.natsReport({ status: "ok", streams: [] }), /No streams/);
  for (const status of ["timeout", "incomplete", "denied", "invalid", "unavailable"]) {
    const html = c.natsReport({ status, streams: [{name: "stale"}] });
    assert.doesNotMatch(html, /No streams|stale/);
    assert.match(html, /alert/);
  }
});

// The panel and the Go allowlist are written separately. An operation or an
// error code known to only one of them would be unreachable or misreported.
const go = name => readFileSync(require.resolve("../../internal/natsstudio/" + name), "utf8");
const workspace = readFileSync(require.resolve("../public/panels/nats/workspace.js"), "utf8");

test("NATS write operations match the Go allowlist and are marked as writes", () => {
  const c = studio();
  vm.runInContext(workspace, c);
  const ops = Array.from(c.nsCatalog()).flatMap(([, list]) => Array.from(list));
  const block = go("write.go").match(/var writes = map\[string\]bool\{([^}]*)\}/)[1];
  const allowed = Array.from(block.matchAll(/"(\w+)": true/g), m => m[1]);
  assert.ok(allowed.length > 20);
  assert.deepEqual(ops.filter(o => o[3]).map(o => o[0]).sort(), allowed.sort());
});

test("NATS error codes from Go have their own message", () => {
  const c = studio();
  const unknown = c.natsProblem("no such code");
  const codes = new Set();
  for (const file of ["session.go", "write.go", "guard.go", "read.go", "archive.go", "studio.go", "../api/nats_handlers.go"]) {
    for (const m of go(file).matchAll(/errors\.New\("([a-z-]+)"\)/g)) codes.add(m[1]);
  }
  assert.ok(codes.has("backup-required") && codes.has("unsafe-peer") && codes.has("uncertain"));
  codes.delete("connection"); // the default message is about connecting
  for (const code of codes) assert.notEqual(c.natsProblem(code), unknown, code);
});

test("NATS warns about single replicas before retiring a peer", () => {
  assert.match(workspace, /action==="removePeer"\) note=__\("[^"]*single replica[^"]*lost/);
});

test("NATS errors read the same whether the bridge wraps them or not", () => {
  const c = studio();
  for (const code of ["timeout", "backup-required", "missing"]) {
    assert.equal(c.natsProblem(new Error(code)), c.natsProblem(code));
    assert.notEqual(c.natsProblem(new Error(code)), c.natsProblem("connection"));
  }
});

test("NATS groups digits and names durations without changing the value", () => {
  const c = studio();
  const text = (html) => html.replace(/<[^>]*>/g, "");
  for (const v of ["0", "999", "1000", "104120", "18446744073709551615"]) assert.equal(text(c.nsNum(v)), v);
  assert.equal(c.nsNum("104120"), '104<span class="ns-3">120</span>');
  assert.equal(c.nsNum("<b>"), "&lt;b>");
  assert.equal(c.nsDuration("604800000000000"), "7 d");
  assert.equal(c.nsDuration("5400000000000"), "1 h 30 min");
  // Never rounded: a remainder is always told.
  assert.equal(c.nsDuration("1000000001"), "1 s 1 ns");
  assert.equal(c.nsDuration("9223372036854775807"), "106751 d 23 h 47 min 16 s 854775807 ns");
  assert.equal(c.nsDuration("-1"), "-1");
});

test("NATS keeps exact values next to rounded sizes and local times", () => {
  const c = studio();
  assert.equal(c.nsBytes("93284012"), "89.0 MiB");
  assert.equal(c.nsBytes("18446744073709551615"), "16.0 EiB");
  const html = c.natsReport({ status: "ok", streams: [{ name: "s", messages: "1", bytes: "93284012" }] });
  assert.match(html, /title="93284012 B"/);
  assert.match(c.nsTime("2026-12-22T16:02:11.4821733Z"), /title="UTC 2026-12-22T16:02:11\.4821733Z"/);
  assert.equal(c.nsTime("<x>"), "&lt;x>");
});

// page.js without a browser: answers are given by the test, by path.
function page(answers, hash = "", keeps = true) {
  const sent = [], told = [], saved = [], root = { dataset: {}, style: { setProperty() {}, removeProperty() {} } };
  const file = { name: "a.rnats", size: 3 };
  const parent = { dataccToken: () => "secret", postMessage: m => told.push(m), dataccSave: async (blob, name) => (saved.push([name, blob]), keeps) };
  const c = vm.createContext({
    URLSearchParams, Blob, parent, window: { addEventListener() {} }, setTimeout() {}, location: { hash, origin: "http://a" },
    document: { documentElement: root, createElement: () => ({ files: [file], click() { this.onchange(); } }) },
    fetch: async (url, init) => {
      const name = url.replace("../../api/nats/", "");
      sent.push([name, init]);
      const a = answers[name.split("?")[0]];
      if (a instanceof TypeError) throw a;
      if (a instanceof Error) return new Response(JSON.stringify({ error: { message: a.message } }), { status: 400 });
      return new Response(typeof a === "string" ? a : JSON.stringify(a ?? {}));
    },
  });
  vm.runInContext(readFileSync(require.resolve("../public/panels/nats/tr.js"), "utf8") + load("page.js") + source + "\nthis.api = api; this.say = __;", c);
  return { c, api: c.api(), sent, told, saved, names: () => sent.map(([n]) => n) };
}
const load = name => readFileSync(require.resolve("../public/panels/nats/" + name), "utf8");

test("a snapshot counts as had only after all of it arrived", async () => {
  const p = page({ run: { file: "F" }, archive: "bytes" });
  await p.api.NATSRun("1", { op: "snapshot", stream: "ORDERS" });
  assert.deepEqual(p.names(), ["run", "archive", "archive/saved"]);
  assert.equal(p.saved[0][0], "ORDERS.rnats");
  assert.equal(await p.saved[0][1].text(), "bytes");
  assert.equal(p.sent[0][1].headers["X-Auth-Token"], "secret");
  const lost = page({ run: { file: "F" }, archive: new TypeError("network") });
  await assert.rejects(lost.api.NATSRun("1", { op: "snapshot", stream: "ORDERS" }), /offline/);
  assert.deepEqual(lost.names(), ["run", "archive"]);
  // Not saved by the program around datacc: the stream may not be deleted.
  const dropped = page({ run: { file: "F" }, archive: "bytes" }, "", false);
  await assert.rejects(dropped.api.NATSRun("1", { op: "snapshot", stream: "ORDERS" }), /cancelled/);
  assert.deepEqual(dropped.names(), ["run", "archive"]);
});

test("a restore uploads the chosen archive first, as no form of another page could", async () => {
  const p = page({ upload: { file: "U" }, run: { challenge: "c" } });
  await p.api.NATSRun("a b", { op: "restore", stream: "S" });
  assert.deepEqual(p.names(), ["upload?id=a%20b", "run"]);
  assert.equal(p.sent[0][1].headers["Content-Type"], "application/octet-stream");
  assert.equal(JSON.parse(p.sent[1][1].body).command.file, "U");
});

test("a change whose answer was lost is of unknown outcome, and Rıhtım hears the kind of change only", async () => {
  const p = page({ run: new TypeError("network") });
  await assert.rejects(p.api.NATSRun("1", { op: "commit", name: "purge ORDERS X1" }), /uncertain/);
  await assert.rejects(p.api.NATSRun("1", { op: "streams" }), /offline/);
  assert.deepEqual(JSON.parse(JSON.stringify(p.told)), [{ op: "purge", status: "offline", type: "nats-done" }]);
  const refused = page({ run: new Error("kept") });
  await assert.rejects(refused.api.NATSRun("1", { op: "commit", name: "deleteStream A B" }), /^Error: kept$/);
});

test("the screen speaks Turkish where the address says so, and every text has one", () => {
  assert.equal(page({}, "#lang=tr").c.say("Messages"), "Mesajlar");
  assert.equal(page({}).c.say("Messages"), "Messages");
  const has = vm.runInNewContext(load("tr.js") + "NATS_TR");
  for (const file of ["nats.js", "workspace.js", "page.js"]) {
    for (const m of load(file).matchAll(/__\(("(?:[^"\\]|\\.)*")/g)) assert.ok(JSON.parse(m[1]) in has, `${file}: ${m[1]}`);
  }
});

// The page may not have inline styles (its Content-Security-Policy): they would be dropped.
test("the screen has no inline style or handler", () => {
  for (const file of ["nats.js", "workspace.js", "index.html"]) assert.doesNotMatch(load(file), /\sstyle="|\son\w+="/, file);
});
