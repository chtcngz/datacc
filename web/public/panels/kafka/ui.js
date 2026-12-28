"use strict";
const $ = id => document.getElementById(id);
let topics = [], selected, partition = "all", group = "", shown = null, request, loading = null, cluster, timer, following = false;
function stopLive() {
  clearTimeout(timer);
  following = false;
  $("live").textContent = T("Follow");
  $("live").classList.toggle("on", false);
}
function filterRows() {
  const needle = $("search").value.toLowerCase();
  for (const el of $("records").children) el.hidden = el.excluded || (!!needle && !el.matchesText(needle));
}
function node(tag, text) {
  const el = document.createElement(tag);
  el.textContent = text;
  return el;
}
function decode(value) {
  if (value === null) return "∅ null";
  if (value === "") return '"" (empty)';
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
      .decode(Uint8Array.from(atob(value), c => c.charCodeAt(0)));
  } catch { return "Base64 · " + value; }
}
const short = (text, n) => text.length > n ? text.slice(0, n) + "…" : text;
function showRecord(r) {
  const row = node("details", ""), line = node("summary", "");
  row.record = r;
  row.offsetText = r.Offset;
  row.payloadSize = JSON.stringify(r).length;
  const time = localTime(r.Time);
  const cell = (cls, text) => { const el = node("span", text); el.className = cls; line.append(el); return el; };
  const check = node("input", "");
  check.type = "checkbox";
  check.title = T("Compare");
  check.onclick = e => { e.stopPropagation(); marked(); };
  line.append(check);
  cell("part", r.Partition);
  cell("o", r.Offset);
  cell("when", time).title = r.Time;
  cell(r.KeyError ? "bad" : r.Key === null ? "none" : "k", r.Key === null ? "∅ null" : short(r.KeyDecoded || decode(r.Key), 80));
  if (r.DecodeError) cell("bad", T("Schema error") + " · " + r.DecodeError);
  else {
    const value = r.Value === null ? "" : r.Decoded || decode(r.Value), line = short(value, 400).replace(/\s+/g, " ");
    const el = cell(r.Value === null ? "none" : "v", r.Value === null ? "∅ null" : line);
    if (JsonView.looksLike(value)) el.replaceChildren(JsonView.inline(line, line.length));
  }
  row.append(line);
  row.matchesText = needle => [r.Offset, r.Time, time, decode(r.Key), decode(r.Value), r.Decoded, r.KeyDecoded,
    ...(r.Headers || []).flatMap(h => [h.Key, decode(h.Value)])].join("\n").toLowerCase().includes(needle);
  let rendered = false;
  row.ontoggle = () => {
    if (!row.open || rendered) return;
    rendered = true;
    row.append(recordDetail(r));
    row.scrollIntoView({block:"nearest"});
  };
  return row;
}
// Which way the rows go. A search finds its records partition by partition, so
// they are put in order by their time.
const newestFirst = () => preferences.order !== "oldest";
function insertSorted(row) {
  const r = row.record, sign = newestFirst() ? -1 : 1;
  const after = o => sign * (Date.parse(o.Time) - Date.parse(r.Time) || o.Partition - r.Partition || (BigInt(o.Offset) < BigInt(r.Offset) ? -1 : 1)) > 0;
  $("records").insertBefore(row, Array.from($("records").children).find(el => after(el.record)) || null);
}
// shown holds, for each partition on screen, its Start and End and the offsets
// [Prev, Next) that the rows cover.
const spans = () => Object.values(shown || {});
const atEnd = () => spans().every(s => s.Next === s.End);
const hasNext = () => spans().some(s => newestFirst() ? BigInt(s.Prev) > BigInt(s.Start) : s.Next !== s.End);
const places = edge => Object.entries(shown).map(([p, s]) => p + ":" + s[edge]).join(",");
function showOrder() {
  $("order").value = newestFirst() ? "newest" : "oldest";
  $("next").textContent = T(newestFirst() ? "Older" : "Newer");
  $("next").disabled = !hasNext();
}
function toNewest() {
  $("records").scrollTop = newestFirst() ? 0 : $("records").scrollHeight;
}
// What is on screen stays, only the other way round.
function reverseRows() {
  const rows = $("records");
  rows.replaceChildren(...Array.from(rows.children).reverse());
  showOrder();
  if (shown && atEnd()) toNewest(); else rows.scrollTop = 0;
}
// The page's own frame holds the access token, in memory only.
function api(path, init = {}) {
  const token = typeof parent === "undefined" ? "" : parent.dataccToken?.() || "";
  return fetch("../../api/kafka/" + path, {...init, cache:"no-store", credentials:"omit",
    headers:{...init.headers, ...(token ? {"X-Auth-Token":token} : {})}});
}
// Retry a read only when datacc or the broker was briefly unavailable. A
// changed topic, a refused login or an incomplete page is a definite answer.
async function fetchJSON(path, signal, onRetry) {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await api(path, {signal});
      if (response.ok) return await response.json();
      const error = new Error(await response.text());
      error.retryable = [429,502,503,504].includes(response.status) &&
        !/changed|outside|denied|authenticat|authoriz|incomplete|no visible/i.test(error.message);
      throw error;
    } catch (e) {
      if (signal?.aborted || attempt >= 2 || !(e.retryable || e instanceof TypeError)) throw e;
      onRetry?.();
      await new Promise(resolve => setTimeout(resolve, 700 * (attempt + 1)));
    }
  }
}
// failed clears what the answer would have replaced: old numbers must not
// stand as if they were read now. A broker that is away is asked again by itself,
// less and less often, until it answers or something else is read: again counts those.
const askAgain = again => Math.min(3000 * 2 ** again, 15000);
async function load(path, done, failed, again = 0) {
  request?.abort();
  const current = loading = request = new AbortController();
  if (!again) {
    $("status").className = "";
    $("status").title = "";
    $("status").textContent = T(following ? "Following…" : "Loading…");
  }
  try {
    const data = await fetchJSON(path, current.signal, () => {
      if (request === current && !again) $("status").textContent = T("Reconnecting…");
    });
    if (request !== current) return;
    $("status").className = "";
    $("status").title = "";
    $("status").textContent = "";
    done(data);
  } catch (e) {
    if (request !== current) return;
    stopLive();
    failed?.();
    $("status").className = "error";
    // Asking again for a topic that is no longer the same cannot work.
    const stale = /changed/i.test(e.message);
    $("status").textContent = stale ? T("This topic or cluster is no longer the one that was listed.") : T("Incomplete request") + " · " + e.message;
    $("status").title = e.message;
    if(typeof action==="function") {
      $("status").append(stale?action("Refresh cluster",refresh):action("Retry",()=>load(path,done,failed)));
      if(e.retryable||e instanceof TypeError) $("status").append(action("Connection settings",()=>parent.postMessage({type:"kafka-reopen",cluster:cluster||"unknown"},"*")));
    }
    if (e.retryable || e instanceof TypeError) setTimeout(() => {
      if (request === current && !current.signal.aborted) load(path, done, failed, again + 1);
    }, askAgain(again));
  } finally {
    if (loading === current) loading = null;
  }
}
function clearRecords() {
  cancelSearch();
  stopLive();
  shown = null;
  $("live").disabled = true;
  $("search").value = "";
  $("table").hidden = true;
  $("table").classList.toggle("all", partition === "all");
  $("next").disabled = true;
  $("records").replaceChildren();
  marked();
  $("meta").textContent = "";
}
// A page starts at a place and goes on in the chosen order: at the newest
// record, at the "first", or at an offset (of each partition, if of all). A live
// one always reads forward and puts what is new at the newest end.
function read(offset, live = false, then) {
  if (!live) clearRecords();
  const back = !live && (offset === "last" || newestFirst() && offset !== "first");
  const q = new URLSearchParams({topic:selected.Name, id:selected.ID, cluster, partition, offset, schema:$("schema").checked ? "1" : "0", ...(back ? {back:"1"} : {})});
  load("records?" + q, data => {
    const down = newestFirst(), rows = $("records");
    if (live) for (const [p, s] of Object.entries(data.Spans)) s.Prev = shown[p]?.Prev ?? s.Prev;
    shown = live ? {...shown, ...data.Spans} : data.Spans;
    $("live").disabled = false;
    // A live view stays on the newest record unless the reader scrolled away.
    const top = rows.scrollTop, height = rows.scrollHeight;
    const newest = live ? (down ? top : height - top - rows.clientHeight) < 40 : offset === "last";
    for (const r of data.Records) {
      const row = showRecord(r);
      if (live) row.classList.add("new");
      if (down) rows.prepend(row); else rows.append(row);
    }
    const added = rows.scrollHeight - height;
    let size = Array.from(rows.children).reduce((sum, row) => sum + row.payloadSize, 0);
    while (rows.childElementCount > 1 && (rows.childElementCount > 100 || size > 12 * 1024 * 1024)) {
      const oldest = down ? rows.lastElementChild : rows.firstElementChild;
      size -= oldest.payloadSize;
      oldest.remove();
      const s = shown[oldest.record.Partition];
      if (s) s.Prev = String(BigInt(oldest.record.Offset) + 1n);
    }
    $("table").hidden = !rows.childElementCount;
    if (rows.childElementCount) fitColumns();
    showOrder();
    filterRows();
    if (newest) toNewest();
    else if (!live) rows.scrollTop = 0;
    else if (down) rows.scrollTop = top + added; // the reader's rows stay where they are
    if(typeof applyFilter==="function" && currentFilter) applyFilter(currentFilter);
    const pending = !!data.Pending && data.Pending !== "0", unread = Object.keys(data.Unread || {});
    $("meta").textContent = [pending && "⚠ " + data.Pending + " " + T("offsets not committed yet (open transaction)"),
      unread.length && "⚠ " + T("Partitions that cannot be read") + ": " + unread.join(", "),
      rows.childElementCount + " " + T("records on screen")].filter(Boolean).join(". ");
    $("meta").title = Object.values(data.Unread || {})[0] || T("At most 100 records or about 12 MiB are kept on screen");
    $("meta").classList.toggle("warn", pending || !!unread.length);
    if (live && following) {
      $("status").textContent = T("Following…");
      timer = setTimeout(() => read(places("Next"), true), atEnd() ? 1500 : 450);
    } else if (!data.Records.length) $("status").textContent = T(spans().every(s => s.Start === s.End) ? "This topic is empty." : "No records at this offset.");
    then?.();
  });
}
function choosePartition(p) {
  partition = p;
  $("partition").value = String(p);
  const one = p !== "all";
  // An offset names a record only within one partition.
  $("offset").disabled = $("go").disabled = !one;
  $("offset").placeholder = one ? "Offset" : T("Choose a partition first");
  read("last");
}
function selectTopic(t) {
  selected = t;
  resetMonitor();
  setView("messages");
  $("empty").hidden = true;
  $("tabs").hidden = false;
  $("favorite").hidden = false;
  $("favorite").textContent=preferences.favorites.includes(t.Name)?"★":"☆";
  $("name").textContent = t.Name;
  $("name").title = /^A+=*$/.test(t.ID) ? T("This broker gives topics no id: a topic deleted and made again with the same name cannot be told apart.") : "";
  $("controls").hidden = !t.Partitions.length;
  $("partition").replaceChildren(...(t.Partitions.length > 1 && t.Partitions.length <= 100 ? [new Option(T("All partitions"), "all")] : []),
    ...t.Partitions.map(p => new Option("Partition " + p.Partition + (p.Problem ? " ⚠ " + p.Problem.split(":")[0] : ""), p.Partition)));
  $("offset").value = "";
  list();
  forgetTopic();
  setTab("messages");
  countRecords();
  if (t.Partitions.length) choosePartition(t.Partitions.length > 1 && t.Partitions.length <= 100 ? "all" : t.Partitions[0].Partition);
  else {request?.abort(); request = null; clearRecords(); $("status").textContent = t.Problem || T("No partitions available.");}
}
function list() {
  const filter = $("filter").value.toLowerCase();
  // Favorites first, Kafka's own topics last.
  const rank = t => preferences.favorites.includes(t.Name) ? 0 : t.Name.startsWith("__") ? 2 : 1;
  $("topics").replaceChildren(...topics.filter(t => (!favoritesOnly || preferences.favorites.includes(t.Name)) && t.Name.toLowerCase().includes(filter)).sort((a, b) => rank(a) - rank(b)).map(t => {
    const b = node("button", ""), problem = t.Problem || t.Partitions.find(p => p.Problem)?.Problem;
    b.topic = t;
    b.append(node("span", (rank(t) === 0 ? "★ " : "") + t.Name), node("span", ""));
    b.problem = problem;
    b.classList.toggle("internal", rank(t) === 2);
    b.classList.toggle("selected", selected === t);
    b.onclick = () => selectTopic(t);
    return b;
  }));
  showCounts();
}
function refresh() {
  resetMonitor();
  forgetCounts();
  clearRecords();
  topics = []; selected = null; list();
  forgetTopic();
  $("tabs").hidden = $("messagesTab").hidden = $("listenersTab").hidden = $("partitionsTab").hidden = $("settingsTab").hidden = true;
  $("name").textContent = T("Select a topic");
  $("empty").hidden = false;
  $("favorite").hidden = true;
  for (const id of ["cluster","groupList","lagData"]) $(id).textContent = "";
  group = "";
  $("groupName").textContent = T("Select a consumer group");
  $("lag").hidden = $("schemaLabel").hidden = true;
  $("groups").disabled = true;
  load("cluster", data => {
    $("groups").disabled = false;
    cluster = data.cluster;
    onCluster(data);
    $("schemaLabel").hidden = !data.registry;
    topics = data.topics;
    $("cluster").textContent = topics.length + " " + T("topics") + ", " + data.brokers.length + " " + T(data.brokers.length === 1 ? "broker" : "brokers");
    $("cluster").title = T("Cluster") + " " + data.cluster;
    list();
    countRecords();
    const wanted = typeof wantedTopic === "string" ? wantedTopic : "";
    if (wanted && openWanted()) return;
    if (view !== "messages") $(view).onclick();
    if (wanted) {
      wantedTopic = "";
      notice(T("This topic is not in the cluster any more") + ": " + wanted, true);
    }
  });
}
function showLag() {
  stopLive();
  const clear = () => { $("lagData").replaceChildren(); $("history").replaceChildren(); lags = []; };
  // An answer still on its way describes what is being replaced.
  lagEpoch++;
  if (group !== lastGroup) clear();
  load("lag?" + new URLSearchParams({group}), rows => {
    trackLag(group,rows);
    const peak = Math.max(1, ...rows.map(r => Number(r.Lag) || 0));
    $("lagData").replaceChildren(rows.length ? grid([["Topic"],["Partition","n"],["Committed","n"],["End","n"],["Lag","n"],["","lagbar"]],
      rows.map(r => [r.Topic, r.Partition, r.Commit || "–", r.End, r.Problem || r.Lag, lagBar(Number(r.Lag) || 0, peak)])) : node("p", T("No committed offsets")));
    if (rows.length) $("lagData").title = T("Lag is the high watermark minus the committed offset");
  }, clear);
}
function openGroup(name) {
  group = name;
  $("groupName").textContent = name;
  $("lag").hidden = false;
  for (const b of $("groupList").children) b.classList.toggle("selected", b.group === name);
  showLag();
}
function filterGroups() {
  const needle = $("filter").value.toLowerCase();
  for (const b of $("groupList").children) b.hidden = !b.group.toLowerCase().includes(needle);
}
$("lag").onclick = showLag;
$("messages").onclick = () => setView("messages");
$("groups").onclick = () => {
  stopLive();
  setView("groups");
  load("groups", groups => {
    if (!groups?.length) { $("groupList").replaceChildren(); $("lagData").textContent = T("No visible groups"); return; }
    $("groupList").replaceChildren(...groups.map(g => {
      const b = node("button", "");
      b.group = g.Group;
      b.append(node("span", g.Group), node("span", ""));
      b.lastElementChild.textContent = g.State ? T(g.State) : "";
      b.onclick = () => openGroup(g.Group);
      return b;
    }));
    filterGroups();
    openGroup(groups.some(g => g.Group === group) ? group : groups[0].Group);
  });
};
$("live").onclick = () => {
  if (following) {
    request?.abort(); request = null;
    stopLive();
    $("status").textContent = T("Paused")
    return;
  }
  const follow = () => {
    following = true;
    $("live").textContent = T("Pause");
    $("live").classList.toggle("on", true);
    read(places("Next"), true);
  };
  // With the newest on top there must be nothing newer than the rows on screen.
  if (newestFirst() && !atEnd()) read("last", false, follow); else follow();
};
$("order").onchange = () => {
  preferences.order = $("order").value;
  savePrefs();
  reverseRows();
};
$("search").oninput = filterRows;
// Read again what is on screen, from the end it starts at.
$("schema").onchange = () => read(!shown || newestFirst() && atEnd() ? "last" : places(newestFirst() ? "Next" : "Prev"));
$("filter").oninput = () => view === "groups" ? filterGroups() : list();
$("partition").onchange = () => choosePartition($("partition").value === "all" ? "all" : Number($("partition").value));
$("refresh").onclick = refresh;
$("last").onclick = () => read("last");
$("first").onclick = () => read("first");
$("go").onclick = () => read($("offset").value.trim());
$("next").onclick = () => read(places(newestFirst() ? "Prev" : "Next"));
if(typeof window==="undefined") refresh();
