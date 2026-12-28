"use strict";
// The three views, and what an open topic tells beside its messages: how many
// records it has, where its partitions stand, and who listens to it. Offsets are
// 64 bits, so they are counted as BigInt.
const viewIDs = {messages:"messagesView", groups:"groupsView", monitor:"clusterView"};
const tabIDs = {messages:"Messages", listeners:"Listeners", partitions:"Partitions", settings:"Settings"};
let view = "messages", tab = "messages", counts = {Totals:{}, Partitions:{}}, countTimer, countEpoch = 0;
let listening = null, listenTimer, listenEpoch = 0;
function setView(name) {
  // What was said about one view does not describe the next; a fault stays.
  if (name !== view && $("status").className !== "error") $("status").textContent = "";
  view = name;
  for (const [button, panel] of Object.entries(viewIDs)) {
    $(panel).hidden = button !== name;
    $(button).classList.toggle("on", button === name);
    $(button).setAttribute("aria-pressed", String(button === name));
  }
  // The list on the left holds what the view opens.
  $("groupList").hidden = name !== "groups";
  $("topics").hidden = name === "groups";
  $("stars").hidden = name === "groups";
  $("newTopic").hidden = name === "groups" || $("manage").hidden;
  $("layout").classList.toggle("alone", name === "monitor");
  $("filter").placeholder = T(name === "groups" ? "Filter groups" : "Filter topics");
}
function setTab(name) {
  // What is told below is about the messages.
  if (name !== tab && !following && $("status").className !== "error") $("status").textContent = "";
  tab = name;
  for (const [key, id] of Object.entries(tabIDs)) {
    $(key + "Tab").hidden = key !== name;
    $("tab" + id).classList.toggle("on", key === name);
    $("tab" + id).setAttribute("aria-pressed", String(key === name));
  }
  if (name === "listeners") loadListeners();
  if (name === "settings") loadSettings();
}
for (const [key, id] of Object.entries(tabIDs)) $("tab" + id).onclick = () => setTab(key);

const language = () => turkish ? "tr" : "en";
// Short enough for a narrow list, yet every new record shows up to ten million.
function amount(n) {
  const big = BigInt(n);
  return big < 10000000n ? exact(big) : new Intl.NumberFormat(language(), {notation:"compact", maximumFractionDigits:2}).format(big);
}
function exact(n) { return BigInt(n).toLocaleString(language()); }
function showCounts() {
  const roughly = T("Counted from offsets. A compacted or transactional topic holds fewer records.");
  for (const b of $("topics").children) {
    const n = counts.Totals[b.topic.Name], text = (b.problem ? "⚠ " : "") + (n === undefined ? "" : amount(n));
    if (b.lastElementChild.textContent !== text) b.lastElementChild.textContent = text;
    b.title = [b.topic.Name, b.problem, n === undefined ? "" : exact(n) + " " + T("records") + ". " + roughly].filter(Boolean).join("\n");
  }
  const n = selected && counts.Totals[selected.Name];
  $("total").textContent = !selected || n === undefined ? "" : "≈ " + exact(n) + " " + T("records");
  $("total").title = roughly;
  $("partitionCount").textContent = selected ? selected.Partitions.length : "";
  if (!selected) return;
  $("partitionsTab").replaceChildren(grid([["Partition"],["First offset","n"],["Last offset","n"],["Records","n"],["Leader","n"],["Replicas"],["In sync"],[""]], selected.Partitions.map(p => {
    const at = counts.Partitions[p.Partition], size = at && BigInt(at.End) - BigInt(at.Start);
    const open = action("Messages", () => { setTab("messages"); choosePartition(p.Partition); });
    if (!at) return [p.Partition, "–", "–", p.Problem ? "⚠ " + p.Problem.split(":")[0] : "…", "", "", "", open];
    return [p.Partition, at.Start, size ? String(BigInt(at.End) - 1n) : "–", exact(size), at.Leader, (at.Replicas || []).join(", "), (at.ISR || []).join(", "), open];
  })), node("p", roughly));
}
function forgetTopic() {
  counts.Partitions = {};
  listening = null;
  clearTimeout(listenTimer);
  listenEpoch++;
  $("listenerCount").textContent = $("listenerLag").textContent = "";
  $("listenersTab").replaceChildren();
  $("settingCount").textContent = "";
  $("settingsTab").replaceChildren();
}
function forgetCounts() {
  clearTimeout(countTimer);
  countEpoch++;
  counts = {Totals:{}, Partitions:{}};
}
// The panel can be hidden behind another one of datacc's or Rıhtım's.
const unseen = () => document.hidden || !document.documentElement.clientWidth;
// Asks for offsets only, while the list can be seen and nothing else is read.
// A cluster that answers slowly is asked less often.
async function countRecords() {
  clearTimeout(countTimer);
  const epoch = ++countEpoch, topic = selected?.Name || "", began = performance.now();
  try {
    const now = await apiGet("counts?" + new URLSearchParams({topic}));
    if (epoch !== countEpoch) return;
    counts = now;
  } catch {
    if (epoch !== countEpoch) return;
    // Old numbers must not stand as if they were read now.
    counts = {Totals:{}, Partitions:{}};
  }
  showCounts();
  if (selected && !listening) loadListeners();
  whenIdle(Math.max(2000, 20 * (performance.now() - began)), () => epoch === countEpoch, () => unseen() || !!scan || !!loading, id => countTimer = id, countRecords);
}
// Who reads this topic. Kept up to date only while its tab is open.
async function loadListeners() {
  clearTimeout(listenTimer);
  const epoch = ++listenEpoch, began = performance.now();
  if (!selected) return;
  try {
    const now = await apiGet("listeners?" + new URLSearchParams({topic:selected.Name}));
    if (epoch !== listenEpoch) return;
    listening = now;
    showListeners();
  } catch (e) {
    if (epoch !== listenEpoch) return;
    listening = {Groups:[], Unread:[]};
    $("listenerCount").textContent = $("listenerLag").textContent = "";
    const p = node("p", e.message);
    p.className = "error";
    $("listenersTab").replaceChildren(p);
  }
  whenIdle(Math.max(4000, 20 * (performance.now() - began)), () => epoch === listenEpoch && tab === "listeners",
    () => unseen() || view !== "messages" || !!scan || !!loading, id => listenTimer = id, loadListeners);
}
// How far a group is behind on this topic: known only if every partition's is.
function behind(rows) {
  return rows.every(r => r.Lag !== "") ? rows.reduce((n, r) => n + BigInt(r.Lag), 0n) : null;
}
function showListeners() {
  const {Groups:groups, Unread:unread} = listening, host = $("listenersTab");
  $("listenerCount").textContent = groups.length;
  // The one furthest behind, of those whose lag is known.
  const most = groups.map(g => behind(g.Rows) ?? 0n).reduce((a, b) => a > b ? a : b, 0n);
  $("listenerLag").textContent = most ? exact(most) + " " + T("behind") : "";
  const closed = new Set(Array.from(host.querySelectorAll("details:not([open])")).map(el => el.group));
  const cards = groups.map(g => {
    const card = node("details", ""), line = node("summary", ""), lag = behind(g.Rows), live = g.Members.length > 0;
    card.group = g.Group;
    card.open = !closed.has(g.Group);
    card.className = "group";
    const state = node("span", live ? g.Members.length + " " + T(g.Members.length === 1 ? "member" : "members") : T("Nobody is listening now"));
    state.className = "state" + (live ? "" : " idle");
    const late = node("span", lag === null ? T("Lag unknown") : lag ? exact(lag) + " " + T("behind") : T("Up to date"));
    late.className = "late" + (lag === null || lag ? " warn" : "");
    const buttons = node("span", ""), stop = fn => e => { e.preventDefault(); fn(); };
    buttons.className = "bar";
    const open = action("Open group", null);
    open.onclick = stop(() => { group = g.Group; $("groups").onclick(); });
    buttons.append(open);
    if (writable) {
      const reset = action("Reset offset", null);
      reset.onclick = stop(() => management(null, g.Group));
      buttons.append(reset);
    }
    line.append(node("b", g.Group), state, late, buttons);
    const reader = p => g.Members.filter(m => (m.Assignment || []).some(a => a.Topic === selected.Name && a.Partitions.includes(p)));
    card.append(line, grid([["Partition"],["Listener"],["Committed","n"],["End offset","n"],["Lag","n"]], g.Rows.map(r => {
      const who = node("span", reader(r.Partition).map(m => m.Client + " (" + m.Host.replace(/^\//, "") + ")").join(", ") || "–");
      who.title = reader(r.Partition).map(m => m.ID).join("\n");
      return [r.Partition, who, r.Commit || "–", r.End || "–", r.Problem ? T(r.Problem) : exact(r.Lag)];
    })));
    return card;
  });
  if (!groups.length) cards.push(node("p", T("No consumer group reads this topic. A reader without a group cannot be seen here.")));
  if (unread.length) {
    const p = node("p", "⚠ " + T("Groups that could not be read") + ": " + unread.join(", "));
    p.className = "warning";
    cards.push(p);
  }
  host.replaceChildren(...cards);
}

// What a number of a setting means: "7 days", "1 GB". Nothing if the number says it itself.
function meaning(key, value) {
  if (!/^-?\d+$/.test(value ?? "")) return "";
  const n = BigInt(value), most = 9223372036854775807n;
  const time = /(^|\.)ms$/.test(key), size = /(^|\.)bytes$/.test(key);
  if (!time && !size && key !== "flush.messages") return "";
  if (n === most) return T("no limit");
  if (key.startsWith("local.retention.") && n === -2n) return T("same as the topic's retention");
  if (n === -1n && key.includes("retention")) return T("no limit");
  if (n < 0n || key === "flush.messages") return "";
  const units = time ? [[86400000n, "days"], [3600000n, "hours"], [60000n, "minutes"], [1000n, "seconds"]] : [[1n << 40n, "TB"], [1n << 30n, "GB"], [1n << 20n, "MB"], [1n << 10n, "KB"]];
  const unit = units.find(([one]) => n >= one);
  if (!unit) return "";
  const amount = Number(n * 100n / unit[0]) / 100;
  // Rounded, it must not pass for the exact value.
  return (n * 100n % unit[0] ? "≈ " : "") + amount.toLocaleString(language()) + " " + (time ? T(unit[1]) : unit[1]);
}
const sourceNames = {topic:"This topic", broker:"Broker", default:"Kafka's default"};
async function loadSettings() {
  const topic = selected, host = $("settingsTab");
  if (!topic) return;
  if (!host.childElementCount) host.replaceChildren(node("p", T("Loading…")));
  let rows;
  try {
    rows = await apiGet(topicPath(topic, "settings"));
  } catch (e) {
    if (selected !== topic) return;
    const p = node("p", e.message);
    p.className = "error";
    $("settingCount").textContent = "";
    host.replaceChildren(p);
    return;
  }
  if (selected === topic) showSettings(rows);
}
function showSettings(rows) {
  const own = rows.filter(r => r.Source === "topic"), rest = rows.filter(r => r.Source !== "topic");
  $("settingCount").textContent = own.length || "";
  const value = (key, v) => {
    const box = node("span", ""), text = node("code", v === null ? T("hidden") : v === "" ? T("(empty)") : v), means = meaning(key, v);
    box.append(text);
    if (means) box.append(" ", node("small", means));
    return box;
  };
  const part = (title, list, columns, cells) => list.length ? [node("h3", T(title) + " (" + list.length + ")"), grid(columns, list.map(cells))] : [];
  $("settingsTab").replaceChildren(
    ...(own.length ? [] : [node("p", T("Nothing is set on this topic itself. All of it comes from the broker or from Kafka."))]),
    ...part("Set on this topic", own, [["Setting"],["Value"],["Without it"]], r => {
      const instead = r.InsteadSource ? value(r.Key, r.Instead) : node("span", "–");
      if (r.InsteadSource) instead.append(" ", node("small", "(" + T(sourceNames[r.InsteadSource]) + ")"));
      return [r.Key, value(r.Key, r.Value), instead];
    }),
    ...part("Taken from the cluster", rest, [["Setting"],["Value"],["Comes from"]], r => {
      const from = node("span", T(sourceNames[r.Source] || "Not told by the broker"));
      from.className = "from " + r.Source;
      return [r.Key, value(r.Key, r.Value), from];
    }));
}
