const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const {readFileSync} = require("node:fs");
const read = path => readFileSync(require.resolve(path), "utf8").replace(/\r\n/g, "\n");
const cut = (src, from, to) => {
  const start = src.indexOf(from), end = src.indexOf(to, start);
  assert.ok(start >= 0 && end > start, from);
  return src.slice(start, end);
};

function answers(replies) {
  const paths = [];
  const ctx = {AbortController, TypeError, setTimeout: fn => { setImmediate(fn); return 1; },
    fetch: async path => { paths.push(path); const [status, body] = replies.shift(); return {ok: status === 200, status, text: async () => body, json: async () => body}; }};
  vm.runInNewContext(cut(read("../public/panels/kafka/ui.js"), "function api(", "async function load("), ctx);
  return {ctx, paths};
}
test("background reads survive a busy broker but never repeat a definite refusal", async () => {
  const busy = answers([[429, "Busy"], [502, "EOF"], [200, {ok:1}]]);
  assert.deepEqual(await busy.ctx.fetchJSON("end"), {ok:1});
  assert.equal(busy.paths.length, 3);
  for (const text of ["topic or cluster changed, refresh", "offset outside [1, 2]", "SASL_AUTHENTICATION_FAILED", "read incomplete (offsets may be compacted)"]) {
    const refused = answers([[502, text], [200, {}]]);
    await assert.rejects(refused.ctx.fetchJSON("records"), e => e.message === text);
    assert.equal(refused.paths.length, 1, text);
  }
  const down = answers([[502, "EOF"], [502, "EOF"], [502, "EOF"], [200, {}]]);
  await assert.rejects(down.ctx.fetchJSON("end"));
  assert.equal(down.paths.length, 3);
});

test("automatic refreshes wait for a scan or a read and then resume", () => {
  const timers = [];
  const ctx = {setTimeout: fn => timers.push(fn)};
  vm.runInNewContext(cut(read("../public/panels/kafka/actions.js"), "function whenIdle", "function resetMonitor"), ctx);
  let busy = true, live = true, runs = 0;
  ctx.whenIdle(5000, () => live, () => busy, () => {}, () => runs++);
  timers.shift()();
  assert.equal(runs, 0);
  assert.equal(timers.length, 1, "still scheduled while busy");
  busy = false;
  timers.shift()();
  assert.equal(runs, 1);
  ctx.whenIdle(5000, () => live, () => busy, () => {}, () => runs++);
  live = false;
  timers.shift()();
  assert.equal(runs + timers.length, 1, "a closed panel stops for good");
});

test("live reads keep exact cursors, pause safely and never display a superseded response",async()=>{
  const elements = new Map(), pending = [];
  function element() {
    return {children:[], selectedIndex:0, value:"", classList:{toggle(){}},
      append(...items){this.children.push(...items);},
      replaceChildren(...items){this.children=items;},
      get childElementCount(){return this.children.length;}};
  }
  const get = id => {
    if (!elements.has(id)) elements.set(id,element());
    return elements.get(id);
  };
  const ctx = {T:s=>s,preferences:{favorites:[]},favoritesOnly:false,onCluster(){},resetMonitor(){},cancelSearch(){},setView(){},setTab(){},forgetTopic(){},forgetCounts(){},showCounts(){},countRecords(){},marked(){},fitColumns(){},view:"messages",document:{getElementById:get, createElement:element},TextDecoder,atob,URLSearchParams,AbortController,
    Option:function(text,value){this.value=value;},setTimeout:()=>1,clearTimeout(){},
    fetch:path=>new Promise(resolve=>pending.push({path,resolve}))};
  const respond = async (req,data)=>{
    req.resolve({ok:true,json:async()=>data});
    await new Promise(resolve=>setImmediate(resolve));
  };
  vm.runInNewContext(read("../public/panels/kafka/ui.js"),ctx);
  const topic = name=>({Name:name,ID:name+"-id",Partitions:[{Partition:0}]});
  await respond(pending.shift(),{topics:[topic("a"),topic("b")],cluster:"lab",brokers:[]});
  get("topics").children[0].onclick();
  const old = pending.shift();
  get("topics").children[1].onclick();
  const latest = pending.shift();
  assert.match(latest.path,/id=b-id&cluster=lab/);
  const at=(Next,Prev="0")=>({Records:[],Spans:{0:{Start:"0",Prev,Next,End:"9007199254740993"}}});
  await respond(latest,{...at("9007199254740993"),Pending:"3"});
  assert.match(get("meta").textContent,/⚠ 3 offsets not committed/);
  await respond(old,at("2"));
  get("live").onclick();
  const live=pending.shift();
  assert.match(live.path,/offset=0%3A9007199254740993/);
  get("live").onclick();
  await respond(live,at("999"));
  assert.equal(get("status").textContent,"Paused");
  get("live").onclick();
  assert.match(pending.shift().path,/offset=0%3A9007199254740993/,"the answer after the pause moved nothing");
});

test("a broker that comes back is read by itself, and a definite refusal is not asked again", async () => {
  const start = (replies) => {
    const status = {textContent: "", append() {}}, timers = [], paths = [], got = [];
    const ctx = {AbortController, TypeError, T: s => s, $: () => status, stopLive() {}, request: null, loading: null, following: false,
      setTimeout: (fn, ms) => { if (ms < 3000) setImmediate(fn); else timers.push([fn, ms]); return 1; },
      fetch: async path => { paths.push(path); const [code, body] = replies.shift(); return {ok: code === 200, status: code, text: async () => body, json: async () => body}; }};
    vm.runInNewContext(cut(read("../public/panels/kafka/ui.js"), "function api(", "function clearRecords("), ctx);
    return {ctx, status, timers, paths, got, open: path => ctx.load(path, data => got.push(data))};
  };
  const gone = [502, "unable to dial: connection refused"], wait = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); };
  const away = start([gone, gone, gone, gone, gone, gone, [200, {topics: 1}]]);
  await away.open("cluster");
  assert.match(away.status.textContent, /connection refused/);
  away.timers.shift()[0]();
  assert.match(away.status.textContent, /connection refused/, "the error stands while it is asked again");
  await wait();
  const [again, ms] = away.timers.shift();
  assert.equal(ms, 6000, "less often each time");
  again();
  await wait();
  assert.deepEqual(away.got, [{topics: 1}]);
  assert.equal(away.status.textContent + away.status.className, "");
  assert.equal(away.timers.length, 0);

  // Something else was opened meanwhile: the old read stays away.
  const left = start([gone, gone, gone, [200, {groups: 1}]]);
  await left.open("cluster");
  await left.open("groups");
  left.timers.shift()[0]();
  await wait();
  assert.equal(left.paths.length, 4);

  const refused = start([[502, "SASL_AUTHENTICATION_FAILED"]]);
  await refused.open("cluster");
  assert.equal(refused.timers.length, 0);
});
