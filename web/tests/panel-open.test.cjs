// The Kafka and NATS pages open what was found in the search of the page around them.
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const {readFileSync} = require("node:fs");
const load = name => readFileSync(require.resolve("../public/panels/" + name), "utf8");
const cut = (src, from, to) => src.slice(src.indexOf(from), to ? src.indexOf(to) : undefined);

const page = extra => {
  const parent = {}, listeners = [];
  const ctx = vm.createContext({parent, location: {origin: "http://d"}, window: {addEventListener: (_, fn) => listeners.push(fn)}, setTimeout: fn => fn(), ...extra});
  return {ctx, tell: (data, from = {}) => listeners.forEach(fn => fn({source: parent, origin: "http://d", data, ...from}))};
};

test("a Kafka topic is opened, and the list read again for one that is not in it", () => {
  const did = [], filter = {value: "pay"};
  const {ctx, tell} = page({topics: [], loading: {}, selectTopic: t => did.push(t.Name), refresh: () => did.push("refresh"),
    $: id => id === "filter" ? filter : {querySelector: () => null}});
  vm.runInContext(cut(load("kafka/extras.js"), "let wantedTopic", "function savedOptions"), ctx);
  tell({type: "kafka-open", name: "orders"});
  assert.deepEqual(did, [], "the first list is still on its way");
  ctx.topics = [{Name: "orders"}, {Name: "payments"}];
  assert.equal(ctx.openWanted(), true); // as refresh does once it has the list
  assert.deepEqual([did, filter.value], [["orders"], ""]);
  assert.equal(ctx.openWanted(), false, "opened twice");
  tell({type: "kafka-open", name: "new"});
  assert.deepEqual(did, ["orders", "refresh"]);
  tell({type: "kafka-open", name: "payments"}, {source: {}});
  tell({type: "kafka-open", name: "payments"}, {origin: "http://other"});
  assert.equal(did.length, 2, "another page chose a topic");
});

test("a NATS stream waits for the operation in hand, and the list is read first where it is new", () => {
  const did = [];
  let idle;
  const model = {busy: true, about: {ORDERS: {}}, choose: n => did.push(n), open: op => { did.push(op); model.busy = true; }};
  const {ctx, tell} = page({$: () => ({model, addEventListener: (_, fn) => { idle = fn; }})});
  vm.runInContext(cut(load("nats/start.js"), "let wantedStream"), ctx);
  const done = () => { model.busy = false; idle(); };
  tell({type: "nats-open", name: "ORDERS"});
  assert.deepEqual(did, []);
  done();
  assert.deepEqual(did, ["ORDERS"]);
  tell({type: "nats-open", name: "KV_new"});
  assert.deepEqual(did, ["ORDERS", "streams"]);
  done(); // gone meanwhile: its screen says so, the list is not read for ever
  assert.deepEqual(did, ["ORDERS", "streams", "KV_new"]);
  done();
  tell({type: "nats-open", name: "ORDERS"}, {source: {}});
  assert.equal(did.length, 3);
});
