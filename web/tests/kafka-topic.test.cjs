// The Kafka screen's own files in a real browser, over a small Kafka made of arrays.
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const { hasBrowser, runPage } = require("./browser-page.cjs");
const load = name => fs.readFileSync(path.join(__dirname, "../public/panels/kafka", name), "utf8");

const kafka = () => {
  const logs = [[], [], []], asked = [], end = p => logs[p].length;
  const add = (p, at) => logs[p].push({Partition: p, Offset: String(end(p)), Time: new Date(1e12 + at * 1000).toISOString(), Key: btoa("k" + at), Value: btoa("v" + at), Headers: null});
  for (let i = 0; i < 120; i++) add(i % 2, i);
  const answers = {
    cluster: () => ({cluster: "lab", brokers: [{}], manage: false, registry: false, topics: [
      {ID: "1", Name: "orders", Problem: "", Partitions: [0, 1, 2].map(p => ({Partition: p, Problem: ""}))},
      {ID: "2", Name: "solo", Problem: "", Partitions: [{Partition: 0, Problem: ""}]}]}),
    counts: () => ({Totals: {orders: String(end(0) + end(1) + end(2))}, Partitions: Object.fromEntries(logs.map((l, p) => [p, {Start: "0", End: String(l.length), Leader: 1, Replicas: [1], ISR: [1]}]))}),
    records: q => {
      const back = q.get("back") === "1", raw = q.get("offset"), given = Object.fromEntries(raw.split(",").map(x => x.split(":")));
      const ps = q.get("partition") === "all" ? [0, 1, 2] : [Number(q.get("partition"))], at = {}, Spans = {};
      for (const p of ps) at[p] = raw === "last" ? end(p) : raw === "first" ? 0 : raw.includes(":") ? Number(given[p]) : Number(raw) + (back ? 1 : 0);
      const from = {...at};
      let Records = ps.flatMap(p => logs[p].filter(r => back ? Number(r.Offset) < at[p] : Number(r.Offset) >= at[p]));
      Records.sort((a, b) => (a.Time < b.Time ? -1 : 1) * (back ? -1 : 1));
      Records = Records.slice(0, 50);
      for (const r of Records) at[r.Partition] = Number(r.Offset) + (back ? 0 : 1);
      if (back) Records.reverse();
      for (const p of ps) Spans[p] = {Start: "0", End: String(end(p)), Prev: String(back ? at[p] : from[p]), Next: String(back ? from[p] : at[p])};
      return {Pending: "0", Spans, Unread: {}, Records};
    },
    listeners: () => ({Unread: ["secret-group"], Groups: [
      {Group: "billing", State: "Stable", Members: [{ID: "a-1", Client: "app", Host: "/10.0.0.1", Assignment: [{Topic: "orders", Partitions: [0, 1]}]}],
        Rows: [{Partition: 0, Commit: "50", End: "60", Lag: "10", Problem: ""}, {Partition: 1, Commit: "60", End: "60", Lag: "0", Problem: ""}]},
      {Group: "report", State: "Empty", Members: [], Rows: [{Partition: 0, Commit: "", End: "60", Lag: "", Problem: "no commit"}]}]}),
    stats: () => [{Key: "retention.ms", Value: "259200000", Source: "topic", Instead: "604800000", InsteadSource: "broker"}, {Key: "segment.bytes", Value: "1073741824", Source: "default", Instead: null, InsteadSource: ""}],
  };
  window.fetch = async url => {
    const u = new URL(url, location.href), what = u.pathname.split("/").pop();
    asked.push([what, u.searchParams]);
    return new Response(JSON.stringify(answers[what](u.searchParams)));
  };
  return {add, asked};
};

test("the newest records of all partitions come first, follow adds above, and the topic tells who listens", {skip: !hasBrowser}, async t => {
  const html = load("index.html"), body = html.slice(html.indexOf("<header>"), html.indexOf("<script"));
  const scripts = ["../json-view.js", "extras.js", "ui.js", "views.js", "actions.js", "admin.js"].map(f => `<script>${load(f)}</script>`).join("");
  const page = `<!DOCTYPE html><meta charset="utf-8"><style>${load("ui.css")}</style>${body}<script>const lab = (${kafka})();</script>${scripts}<script>(async () => {
    const seen = {}, wait = (ms = 60) => new Promise(done => setTimeout(done, ms));
    const values = () => [...document.querySelectorAll("#records > details")].map(el => atob(el.record.Value));
    const ends = () => { const v = values(); return [v.length, v[0], v.at(-1)]; };
    const lastRead = () => { const q = lab.asked.filter(a => a[0] === "records").at(-1)[1]; return [q.get("partition"), q.get("offset"), q.get("back")]; };
    await wait();
    document.querySelector("#topics button").click();
    await wait(200);
    seen.first = {rows: ends(), asked: lastRead(), next: $("next").textContent, order: $("order").value};
    seen.list = document.querySelector("#topics button").innerText.split("\\n");
    seen.total = $("total").textContent;
    $("next").click(); await wait();
    seen.older = ends();
    $("next").click(); await wait();
    seen.oldest = [ends(), $("next").disabled];
    // Following from an old page starts at the newest: nothing newer may be missing above.
    $("live").click(); await wait(200);
    lab.add(2, 120); lab.add(0, 121);
    await wait(1800);
    seen.live = [ends(), $("records").scrollTop, values().slice(0, 3)];
    // Who scrolled away keeps their rows in place.
    $("records").style.cssText = "height:200px;flex:none"; $("records").scrollTop = 300;
    const mark = $("records").children[15], before = mark.getBoundingClientRect().top;
    lab.add(1, 122); await wait(1800);
    seen.kept = [Math.round(mark.getBoundingClientRect().top - before), values()[0]];
    $("live").click();
    $("order").value = "oldest"; $("order").onchange(); await wait();
    seen.turned = [ends(), $("next").textContent, preferences.order];
    $("last").click(); await wait();
    seen.oldestFirst = [ends(), lastRead()];
    $("first").click(); await wait();
    $("next").click(); await wait();
    seen.forward = ends();
    $("order").value = "newest"; $("order").onchange();
    choosePartition(1); await wait();
    $("offset").value = "10"; $("go").click(); await wait();
    seen.offset = [ends(), $("records").firstElementChild.offsetText];
    $("tabListeners").click(); await wait();
    seen.listeners = $("listenersTab").innerText;
    seen.badge = [$("listenerCount").textContent, $("listenerLag").textContent];
    $("tabPartitions").click();
    seen.partitions = [...document.querySelectorAll("#partitionsTab tbody tr")].map(tr => [...tr.children].slice(0, 4).map(td => td.textContent).join(" "));
    $("tabSettings").click(); await wait();
    seen.settings = [...document.querySelectorAll("#settingsTab tbody tr")].map(tr => [...tr.children].map(td => td.innerText.replace(/\\s+/g, " ").trim()));
    document.querySelectorAll("#topics button")[1].click(); await wait();
    seen.solo = [$("partition").value, $("offset").disabled];
    const light = getComputedStyle(document.querySelector("#table .head")), root = getComputedStyle(document.documentElement);
    seen.head = light.color !== light.backgroundColor && light.color === getComputedStyle(document.body).color;
    return seen;
  })().then(x => x, e => ({error: String(e.stack)})).then(x => new Promise(r => { const q = new XMLHttpRequest(); q.open("POST", "/"); q.onload = r; q.send(JSON.stringify(x)); }));</script>`;
  const seen = JSON.parse(await runPage(t, page));
  assert.equal(seen.error, undefined);
  assert.deepEqual(seen.first, {rows: [50, "v119", "v70"], asked: ["all", "last", "1"], next: "Older", order: "newest"});
  assert.deepEqual(seen.list, ["orders", "120"], "the name and the count, nothing else");
  assert.equal(seen.total, "≈ 120 records");
  assert.deepEqual(seen.older, [50, "v69", "v20"]);
  assert.deepEqual(seen.oldest, [[20, "v19", "v0"], true]);
  assert.deepEqual(seen.live, [[52, "v121", "v70"], 0, ["v121", "v120", "v119"]]);
  assert.deepEqual(seen.kept, [0, "v122"]);
  assert.deepEqual(seen.turned, [[53, "v70", "v122"], "Newer", "oldest"]);
  assert.deepEqual(seen.oldestFirst, [[50, "v73", "v122"], ["all", "last", "1"]]);
  assert.deepEqual(seen.forward, [50, "v50", "v99"]);
  assert.deepEqual(seen.offset, [[11, "v21", "v1"], "10"], "the asked record stands on top");
  assert.match(seen.listeners, /billing\s+1 member\s+10 behind/);
  assert.match(seen.listeners, /app \(10\.0\.0\.1\)/);
  assert.match(seen.listeners, /report\s+Nobody is listening now\s+Lag unknown/);
  assert.match(seen.listeners, /could not be read: secret-group/);
  assert.deepEqual(seen.badge, ["2", "10 behind"]);
  assert.deepEqual(seen.partitions, ["0 0 60 61", "1 0 60 61", "2 0 0 1"]);
  assert.deepEqual(seen.settings, [["retention.ms", "259200000 3 days", "604800000 7 days (Broker)"], ["segment.bytes", "1073741824 1 GB", "Kafka's default"]]);
  assert.deepEqual(seen.solo, ["0", false]);
  assert.equal(seen.head, true, "the headings are written in the text's own color");
});

function views(turkish = false) {
  const elements = {}, get = id => elements[id] ||= {style: {}, classList: {toggle() {}}, setAttribute() {}};
  const ctx = {$: get, T: s => s, turkish, following: false, Intl};
  vm.runInNewContext(load("views.js"), ctx);
  return {ctx, get};
}
test("counts stay exact until they are too long, and 64-bit ones lose no digit", () => {
  const {ctx} = views(), tr = views(true).ctx;
  assert.equal(ctx.amount("9999999"), "9,999,999");
  assert.equal(tr.amount("1240"), "1.240");
  assert.equal(ctx.amount("12345678"), "12.35M");
  assert.equal(ctx.exact("9007199254740993"), "9,007,199,254,740,993");
  assert.equal(ctx.behind([{Lag: "9007199254740993"}, {Lag: "1"}]), 9007199254740994n);
  assert.equal(ctx.behind([{Lag: "5"}, {Lag: ""}]), null, "a part of the lag is not the lag");
});
test("a setting's number is told in days or GB, and only where it is one", () => {
  const {ctx} = views();
  for (const [key, value, want] of [["retention.ms", "604800000", "7 days"], ["retention.ms", "-1", "no limit"], ["retention.bytes", "-1", "no limit"], ["segment.bytes", "1073741824", "1 GB"],
    ["max.message.bytes", "1048588", "≈ 1 MB"], ["segment.ms", "5400000", "1.5 hours"], ["flush.ms", "9223372036854775807", "no limit"], ["local.retention.ms", "-2", "same as the topic's retention"],
    ["min.insync.replicas", "2", ""], ["compression.gzip.level", "-1", ""], ["cleanup.policy", "delete", ""], ["min.compaction.lag.ms", "0", ""], ["x.ms", null, ""]])
    assert.equal(ctx.meaning(key, value), want, key + " " + value);
});
test("one view shows at a time, and a fault survives the change", () => {
  const {ctx, get} = views();
  get("status").textContent = "Loaded";
  ctx.setView("groups");
  assert.deepEqual(["messagesView", "groupsView", "clusterView", "topics", "groupList"].map(id => get(id).hidden), [true, false, true, true, false]);
  assert.equal(get("status").textContent, "");
  Object.assign(get("status"), {className: "error", textContent: "Broker down"});
  ctx.setView("monitor");
  assert.equal(get("status").textContent, "Broker down");
});
