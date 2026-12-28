// Keep UI metadata separate from the allowlist and write checks in Go.
// [operation, label, fields, writes, example, heading]
function nsCatalog() {
  return [
    [__("Streams"), [
      ["streams", __("All streams")],
      ["stream", __("Stream details"), "stream"],
      ["subjects", __("Subjects"), "stream filter offset"],
      ["consumers", __("Consumers"), "stream offset"], ["consumer", __("Consumer details"), "stream consumer"],
      ["browse", __("Browse messages"), "stream sequence filter", false, "", __("Messages")],
      ["message", __("Message by sequence"), "stream sequence"],
      ["account", __("Account limits"), "", false, "", __("Account")],
    ]],
    [__("Server"), [
      ["VARZ", __("General")], ["HEALTHZ", __("Health")], ["JSZ", "JetStream"],
      ["CONNZ", __("Connections"), "offset"], ["SUBSZ", __("Subscriptions"), "offset"],
      ["ACCOUNTZ", __("Accounts")], ["identity", __("Account identity")],
      ["ROUTEZ", __("Cluster routes"), "", false, "", __("Topology")], ["GATEWAYZ", __("Gateways")], ["LEAFZ", __("Leaf nodes")],
    ]],
    [__("Messaging"), [
      ["live", __("Live sample"), "subject"],
      ["advisories", __("JetStream events")],
      ["publish", __("Publish (Core)"), "subject payload", true, "", __("Send")],
      ["request", __("Request and reply"), "subject payload", true],
      ["send", __("Publish to a stream"), "stream subject msgid last payload", true],
      ["replay", __("Republish one payload"), "stream sequence dest subject msgid destLast", true],
    ]],
    ["KV", [
      ["keys", __("Keys"), "bucket offset"],
      ["key", __("Latest revision"), "bucket key"],
      ["history", __("History"), "bucket key sequence"],
      ["putKey", __("Set a value"), "bucket key revision payload", true, "", __("Change")],
      ["createKV", __("Create bucket"), "bucket history", true],
      ["deleteKey", __("Delete key"), "bucket key revision", true],
      ["purgeKey", __("Delete key and history"), "bucket key revision", true],
    ]],
    [__("Objects"), [
      ["objects", __("Object index"), "bucket offset"],
      ["object", __("Read and verify"), "bucket object"],
      ["putObject", __("Put or replace"), "bucket object payload", true, "", __("Change")],
      ["createBucket", __("Create bucket"), "bucket", true],
      ["deleteObject", __("Delete object"), "bucket object", true],
    ]],
    [__("Manage"), [
      ["snapshot", __("Take a snapshot"), "stream", false, "", __("Backup")],
      ["restore", __("Restore a snapshot"), "stream", true],
      ["createStream", __("Create stream"), "stream json", true, '{"subjects":["orders.>"],"storage":"file"}', __("Stream")],
      ["updateStream", __("Change description"), "stream json", true, '{"description":""}'],
      ["streamLeader", __("Move stream leader"), "stream", true],
      ["limits", __("Retention limits"), "stream json", true, '{"max_msgs":10000}'],
      ["deleteMessage", __("Delete one message"), "stream sequence", true],
      ["purge", __("Delete all messages"), "stream last", true],
      ["deleteStream", __("Delete stream"), "stream", true],
      ["createConsumer", __("Create pull consumer"), "stream consumer json", true, '{"max_ack_pending":100}', __("Consumer")],
      ["updateConsumer", __("Update consumer"), "stream consumer json", true, '{"max_ack_pending":100}'],
      ["pauseConsumer", __("Pause consumer"), "stream consumer until", true],
      ["resumeConsumer", __("Resume consumer"), "stream consumer", true],
      ["consumerLeader", __("Move consumer leader"), "stream consumer", true],
      ["resetConsumer", __("Reset position"), "stream consumer sequence", true],
      ["deleteConsumer", __("Delete consumer"), "stream consumer", true],
      ["removePeer", __("Retire offline peer"), "server peerID", true, "", __("Cluster")],
    ]],
  ];
}

// Where the operations are offered. One that names a stream or a bucket stands beside it.
const nsServerOps = () => ["VARZ", "HEALTHZ", "JSZ", "CONNZ", "SUBSZ", "ACCOUNTZ", "identity", "account", "#" + __("Topology"), "ROUTEZ", "GATEWAYZ", "LEAFZ", "removePeer"];
const nsMessagingOps = () => ["#" + __("Listen"), "live", "advisories", "#" + __("Send"), "publish", "request"];
const nsCreateOps = ["createStream", "createKV", "createBucket", "restore"];
const nsConsumerOps = ["createConsumer", "consumer", "updateConsumer", "pauseConsumer", "resumeConsumer", "consumerLeader", "resetConsumer", "deleteConsumer"];
const nsKinds = () => ({
  stream: {
    views: [["browse", __("Messages")], ["consumers"], ["subjects"], ["stream", __("Details")]], main: "send", mainName: __("Publish"),
    more: () => ["message", "replay", "snapshot", "updateStream", "streamLeader", "limits", "deleteMessage", "purge", "deleteStream"],
  },
  KV: {
    views: [["keys"], ["stream", __("Details")]], main: "putKey",
    more: () => ["#" + __("Key"), "key", "history", "deleteKey", "purgeKey", "#" + __("Bucket"), "browse", "message", "subjects", "consumers", "snapshot", "updateStream", "streamLeader", "limits", "deleteMessage", "purge", "deleteStream"],
  },
  OBJ: {
    views: [["objects"], ["stream", __("Details")]], main: "putObject",
    more: () => ["#" + __("Object"), "object", "deleteObject", "#" + __("Bucket"), "browse", "message", "subjects", "consumers", "snapshot", "updateStream", "streamLeader", "limits", "deleteMessage", "purge", "deleteStream"],
  },
});
const nsKind = name => name.startsWith("KV_") ? "KV" : name.startsWith("OBJ_") ? "OBJ" : "stream";
const nsShort = name => name.replace(/^(KV|OBJ)_/, "");

// These only add something new, so one click confirms them. Anything else asks for the code.
const nsCreates = new Set(["createKV", "createBucket", "createStream", "createConsumer"]);
const nsDanger = new Set(["limits", "deleteMessage", "purge", "deleteStream", "resetConsumer", "deleteConsumer", "removePeer", "deleteKey", "purgeKey", "deleteObject"]);

function nsFactName(key) {
  const names = {
    "config.subjects": __("Subjects"), "state.messages": __("Messages"), "state.bytes": __("Size"),
    "state.first_seq": __("First sequence"), "state.last_seq": __("Last sequence"), "state.consumer_count": __("Consumers"),
    "config.storage": __("Storage"), "config.retention": __("Retention"), "config.num_replicas": __("Replicas"), "cluster.leader": __("Leader"),
    "config.max_msgs": __("Message limit"), "config.max_bytes": __("Byte limit"), "config.max_age": __("Age limit"), "config.description": __("Description"),
    "num_pending": __("Not yet delivered"), "num_ack_pending": __("Waiting for ack"), "num_redelivered": __("Redelivered"), "num_waiting": __("Waiting pulls"),
    "delivered.stream_seq": __("Delivered, stream sequence"), "delivered.consumer_seq": __("Delivered, consumer sequence"),
    "ack_floor.stream_seq": __("Acked up to, stream sequence"), "ack_floor.consumer_seq": __("Acked up to, consumer sequence"),
    "paused": __("Paused"), "config.filter_subject": __("Subject filter"), "config.ack_policy": __("Ack policy"),
    "config.max_ack_pending": __("Ack limit"), "config.ack_wait": __("Ack wait"),
    "stop": __("Stopped by"), "client_dropped": __("Dropped here"), "slow_consumer": __("Too slow for the traffic"),
    "seq": __("Sequence"), "duplicate": __("Already stored before"),
  };
  return names[key] || key;
}

// What one looks at first, read like a gauge. The rest is configuration.
const nsGauges = ["state.messages", "state.bytes", "state.first_seq", "state.last_seq", "state.consumer_count", "num_pending", "num_ack_pending", "num_redelivered", "num_waiting"];

function nsFacts(facts) {
  const show = ({ key, value }) => {
    if (key === "state.bytes") return `<span title="${esc(value)} B">${esc(nsBytes(value))}</span>`;
    if (/^config\.max_(msgs|bytes)$/.test(key) && value === "-1" || key === "config.max_age" && value === "0") return __("No limit");
    if (key === "config.max_age" || key === "config.ack_wait") return `<span title="${esc(value)} ns">${esc(nsDuration(value))}</span>`;
    if (value === "true") return __("Yes");
    if (value === "false") return __("No");
    return nsNum(value);
  };
  const value = f => show(f) + (f.cut ? `… <span class="ns-dim">${__("Cut here, see the raw answer.")}</span>` : "");
  const gauges = facts.filter(f => nsGauges.includes(f.key)), rest = facts.filter(f => !nsGauges.includes(f.key));
  return `${gauges.length ? `<dl class="ns-gauges">${gauges.map(f => `<div><dt>${esc(nsFactName(f.key))}</dt><dd>${value(f)}</dd></div>`).join("")}</dl>` : ""}<dl class="kv ns-facts">${rest.map(f => `<dt>${esc(nsFactName(f.key))}</dt><dd>${value(f)}</dd>`).join("")}</dl>`;
}

// One record is a line that opens. Bodies are text only and say when they are
// not the whole content.
function nsRows(rows, single) {
  // One width for every number keeps the columns in line.
  const digits = Math.max(0, ...rows.map(r => (r.seq || "").length));
  return `<div class="ns-msgs ${digits ? "" : "ns-noseq"} ${single ? "ns-single" : ""}" data-seq="${digits + 1}">${rows.map((r, i) => {
    const gone = /^(DEL|PURGE|MARKER)\b/.test(r.operation || "");
    const body = r.binary ? `<p class="ns-dim">${__("Binary content. Save it to a file or see the raw answer.")}</p>`
      : r.size === "0" ? `<p class="ns-dim">${gone ? __("Deleted. No content.") : __("Empty content.")}</p>`
      : `<pre>${esc(r.body)}</pre>${r.cut ? `<p class="ns-dim">${__("Only the beginning is shown.")}</p>` : ""}`;
    return `<details class="ns-msg" ${single ? "open" : ""}><summary>
      ${r.seq ? `<span class="ns-seq">${esc(r.seq)}</span>` : ""}
      <span class="ns-subject">${esc(r.subject)}${r.operation ? ` <span class="pill ${gone ? "down" : ""}">${esc(r.operation)}</span>` : ""}</span>
      ${single ? "" : `<span class="ns-peek">${r.binary ? __("Binary") : esc(r.body.slice(0, 160))}</span>`}
      <span class="ns-when">${nsTime(r.time)}</span><span class="ns-size" title="${esc(r.size)} B">${esc(nsBytes(r.size))}</span></summary>
      <div class="ns-body-view">${r.headers ? `<pre class="ns-headers">${esc(r.headers)}</pre>` : ""}${r.headerNote ? `<p class="ns-dim">${r.headerNote === "cut" ? __("Only the beginning of the headers is shown. See the raw answer.") : __("The headers are not text. See the raw answer.")}</p>` : ""}${body}
      ${!single && r.seq ? `<button type="button" class="btn small-btn" data-ns-message="${i}">${__("Open message")}</button>` : ""}</div></details>`;
  }).join("")}</div>`;
}

// Bodies that are JSON open as a tree, made when the record is opened.
function nsJson(rows) {
  for (const msg of rows.querySelectorAll(".ns-msg")) {
    const body = msg.querySelector(".ns-body-view > pre:not(.ns-headers)"), peek = msg.querySelector(".ns-peek");
    if (!body || !JsonView.looksLike(body.textContent)) continue;
    peek?.replaceChildren(JsonView.inline(peek.textContent));
    const show = () => { if (msg.open && body.isConnected) JsonView.upgrade(body); };
    msg.addEventListener("toggle", show);
    show();
  }
}

// write: undefined leaves it as it is; false and true connect again where it is the other.
function natsWorkspace(root, write) {
  const model = root.model = { conn: null, busy: true, streams: [], about: {}, target: "", filter: "" };
  const current = () => root.model === model && root.isConnected;
  const again = () => natsWorkspace(root, false);
  const ask = (name, label, value = "", type = "text", extra = "") =>
    `<label data-ns-field="${name}">${label}<input name="${name}" type="${type}" value="${esc(value)}" autocomplete="off" spellcheck="false" ${extra}></label>`;
  const check = (name, label) => `<label class="ns-check" data-ns-field="${name}"><input type="checkbox" name="${name}">${label}</label>`;
  root.innerHTML = `<div class="ns-content" aria-live="polite">${loadingNote(__("Connecting…"))}</div>`;
  const content = root.firstElementChild;
  api().NATSOpen(write).then(conn => {
    if (!current()) return;
    model.conn = conn;
    connected(conn);
  }, e => {
    if (!current()) return;
    content.innerHTML = `<p class="note error" role="alert">${esc(natsProblem(e))}</p>
      <div class="ns-row"><button type="button" class="btn primary" data-ns-again>${__("Connect again")}</button><button type="button" class="btn" data-ns-settings>${__("Connection settings")}</button></div>`;
    content.querySelector("[data-ns-again]").onclick = again;
    content.querySelector("[data-ns-settings]").onclick = () => tellPage("nats-reopen");
  });

  function connected(conn) {
    const groups=nsCatalog();
    content.removeAttribute("aria-live");
    content.innerHTML=`<div class="ns-top ${conn.write?"ns-armed":""}"><div class="ns-bar">
      <div class="tabs ns-tabs" role="tablist">${[["data",__("Streams and buckets")],["messaging",__("Messaging")],["server",__("Server")]].map(([id,title])=>`<button type="button" class="tab" role="tab" data-ns-area="${id}">${title}</button>`).join("")}</div><span class="ns-gap"></span>
      <span class="pill ${conn.write?"paused":""}">${conn.write ? __("Changes allowed") : __("Read only")}</span>
      <span class="ns-dim ns-account">${__("Account")} ${esc(conn.account || __("Unknown"))}</span>
      <details class="ns-about"><summary>${__("Connection details")}</summary><dl class="kv">
        <dt>${__("Address")}</dt><dd>${esc(conn.address)}</dd><dt>${__("Account")}</dt><dd>${esc(conn.account || __("Unknown"))}</dd><dt>${__("Server")}</dt><dd>${esc(conn.name)} v${esc(conn.version)}</dd><dt>${__("Server ID")}</dt><dd>${esc(conn.serverID)}</dd>
        <dt>${__("Cluster")}</dt><dd>${esc(conn.cluster || "—")}</dd><dt>${__("JetStream domain")}</dt><dd>${esc(conn.domain || __("Default"))}</dd></dl></details>
      ${conn.account&&!conn.write?`<button class="btn" data-ns-write title="${__("Connects again, with changes allowed until you disconnect.")}">${__("Allow changes")}</button>`:""}<button class="btn" data-ns-close>${__("Disconnect")}</button></div></div>
      <div class="ns-split"><nav class="ns-list" aria-label="${__("Streams and buckets")}"><input type="search" class="ns-list-find" placeholder="${__("Filter by name")}" aria-label="${__("Filter the list")}"><div class="ns-list-rows"></div></nav>
      <nav class="ns-ops" aria-label="${__("Operations")}" hidden></nav>
      <div class="ns-work"><div class="ns-head"></div><div class="ns-op"></div><div class="ns-feedback" aria-live="polite"></div></div></div>
`;
    const nav=content.querySelector(".ns-ops"), list=content.querySelector(".ns-list"), head=content.querySelector(".ns-head"), op=content.querySelector(".ns-op"), out=content.querySelector(".ns-feedback");
    const tabs=[...content.querySelectorAll("[data-ns-area]")];
    const about=content.querySelector(".ns-about");
    content.onclick=e=>{
      if(!about.contains(e.target))about.open=false;
      for(const menu of head.querySelectorAll(".ns-menu"))if(!menu.contains(e.target))menu.open=false;
    };
    content.onkeydown=e=>{
      const menu=e.key==="Escape"&&head.querySelector(".ns-menu[open]");
      if(menu){menu.open=false;menu.querySelector("summary").focus();}
    };
    content.querySelector("[data-ns-close]").onclick=async()=>{
      root.model=null;
      await api().NATSDisconnect().catch(()=>{});
      tellPage("nats-closed");
    };
    const arm=content.querySelector("[data-ns-write]");
    if (arm) arm.onclick=()=>natsWorkspace(root,true);
    const pick=(k,names,value)=>`<label data-ns-field="${k}">${labels[k]}<select name="${k}" data-ns-pick required>
      <option value="">${__("Choose…")}</option>${[...(value&&!names.includes(value)?[value]:[]),...names].map(n=>`<option value="${esc(n)}" ${n===value?"selected":""}>${esc(n)}</option>`).join("")}
      <option value="" data-ns-other>${__("Another name…")}</option></select></label>`;
    const labels={
      server:__("Server name"),peerID:__("Peer ID"),
      stream:__("Stream"),bucket:__("Bucket"),consumer:__("Consumer"),object:__("Object"),key:__("Key"),subject:__("Subject"),until:__("Until (UTC)"),
      msgid:__("Message ID"),sequence:__("Sequence"),filter:__("Subject filter (optional)"),offset:__("Skip"),
      last:__("Expected last sequence"), dest:__("Destination stream"),destLast:__("Destination last sequence"),
      history:__("Revisions to keep (1–64)"),revision:__("Current revision (0 if new)"),json:"JSON",payload:__("Content"),
    };
    const mapping={server:"name",peerID:"subject",bucket:"stream",consumer:"name",key:"name",object:"name",msgid:"name",revision:"sequence",history:"sequence",filter:"subject",last:"sequence",dest:"body",destLast:"offset",payload:"body",json:"body",until:"body"};
    const values={sequence:"1",offset:"0",history:"5"};
    const kept=["stream","bucket","consumer","key","object","subject"];
    // Everything else belongs to one reading. Carried on, a sequence or filter
    // would silently hide records from the next one.
    let once={}, seen={};
    // An input drops line breaks, and the name without them is another name.
    const shown=v=>String(v).replace(/\r\n|\r|\n/g,"⏎");
    const optional=["filter","payload"];
    const numeric=["sequence","offset","last","destLast","history","revision"];
    const newID=()=>crypto.randomUUID?.()||Date.now()+"-"+Math.random().toString(36).slice(2);
    const find=id=>{
      for(let i=0;i<groups.length;i++){const j=groups[i][1].findIndex(o=>o[0]===id);if(j>=0)return [i,j];}
    };
    const open=(id,set={},latest=false)=>{if(model.busy)return;once={};for(const k in set)(kept.includes(k)?values:once)[k]=set[k];const f=show(...find(id));if(f?.checkValidity()){model.latest=latest;f.requestSubmit();}model.latest=false;};
    const opOf=id=>{const [i,j]=find(id);return groups[i][1][j];};
    const locked=w=>w&&!conn.write;
    const lock='<span class="ns-lock" aria-hidden="true">⊘</span>';
    const why=w=>locked(w)?`title="${__("Allow changes above to use this.")}"`:"";
    // The destructive ones stand last in their part, set apart.
    const opButtons=(ids,action)=>ids.map((id,k)=>{
      if(id[0]==="#")return `<span class="ns-label">${id.slice(1)}</span>`;
      const [,name,,w]=opOf(id), risk=nsDanger.has(id), before=ids[k-1];
      return `<button type="button" data-ns-op="${id}" class="${id===action?"on":""} ${risk?"ns-risk":""} ${risk&&before&&before[0]!=="#"&&!nsDanger.has(before)?"ns-guard":""}" ${id===action?'aria-current="true"':""} ${why(w)}>${name}${locked(w)?lock:""}</button>`;
    }).join("");
    // Readings that need nothing more than what is chosen are read at once.
    const start=id=>["live","advisories","snapshot","message"].includes(id)||opOf(id)[3]?show(...find(id)):open(id);
    const wire=el=>el.querySelectorAll("[data-ns-op]").forEach(b=>b.onclick=()=>b.dataset.nsOp==="browse"?newest():start(b.dataset.nsOp));
    const targetOf=action=>{
      const spec=opOf(action)[2]?.split(" ")||[];
      if(nsCreateOps.includes(action))return "";
      if(spec.includes("bucket"))return values.bucket?(find(action)[0]===4?"OBJ_":"KV_")+values.bucket:"";
      return spec.includes("stream")&&values.stream||"";
    };
    const areaOf=action=>nsServerOps().includes(action)?"server":nsMessagingOps().includes(action)?"messaging":"data";
    function newest() {
      const last=model.about[values.stream]?.last;
      open("browse",{filter:"",sequence:/^\d+$/.test(last||"")&&BigInt(last)>20n?String(BigInt(last)-19n):"1"},true);
    }
    function choose(name) {
      if(values.stream!==name)for(const k of ["consumer","key","object"])delete values[k];
      values.stream=name;
      const kind=nsKind(name);
      if(kind!=="stream")values.bucket=nsShort(name);
      if(kind==="KV")open("keys",{offset:"0"});
      else if(kind==="OBJ")open("objects",{offset:"0"});
      else if(model.about[name]?.messages==="0")open("stream");
      else newest();
    }
    function paintList() {
      const wanted=model.filter.trim().toLowerCase();
      const part=(title,kind,make)=>{
        const all=model.streams.filter(n=>nsKind(n)===kind), names=all.filter(n=>nsShort(n).toLowerCase().includes(wanted));
        const found=names.slice(0,300);
        return `<div class="ns-part"><span class="ns-label">${title} <span class="ns-n">${all.length}</span></span><button type="button" class="ns-new" data-ns-make="${make}" aria-label="${opOf(make)[1]}" title="${locked(true)?__("Allow changes above to use this."):opOf(make)[1]}">+</button></div>
          ${found.map(n=>`<button type="button" data-ns-object="${esc(n)}" class="${n===model.target?"on":""}" ${n===model.target?'aria-current="true"':""} title="${esc(n)}"><span class="ns-item">${esc(nsShort(n))}</span><span class="ns-n" title="${__("Messages")}">${nsNum(model.about[n]?.messages||"")}</span></button>`).join("")}
          ${names.length>found.length?`<span class="ns-none">${__("{0} more. Filter to find them.",names.length-found.length)}</span>`:all.length&&!names.length?`<span class="ns-none">${__("No match")}</span>`:""}`;
      };
      const rows=list.querySelector(".ns-list-rows");
      rows.innerHTML=`<button type="button" data-ns-all class="${model.action==="streams"?"on":""}">${__("All streams")}</button>
        ${part(__("Streams"),"stream","createStream")}${part(__("KV buckets"),"KV","createKV")}${part(__("Object stores"),"OBJ","createBucket")}
        <button type="button" class="ns-typed" data-ns-typed>${__("Another name…")}</button>`;
      rows.querySelector("[data-ns-all]").onclick=()=>open("streams");
      rows.querySelector("[data-ns-typed]").onclick=()=>{delete values.stream;show(...find("stream"));op.querySelector("select, input")?.focus();};
      rows.querySelectorAll("[data-ns-object]").forEach(b=>b.onclick=()=>{if(!model.busy)choose(b.dataset.nsObject);});
      rows.querySelectorAll("[data-ns-make]").forEach(b=>b.onclick=()=>show(...find(b.dataset.nsMake)));
    }
    list.querySelector("input").oninput=e=>{model.filter=e.target.value;paintList();};
    // What is open, the ways to look at it, and what can be done with it.
    function paint(action) {
      const area=areaOf(action);
      model.action=action;
      model.target=area==="data"?targetOf(action):"";
      for(const b of tabs){const on=b.dataset.nsArea===area;b.classList.toggle("active",on);b.setAttribute("aria-selected",String(on));}
      list.hidden=area!=="data";
      nav.hidden=area==="data";
      paintList();
      if(area!=="data"){
        head.replaceChildren();
        nav.innerHTML=opButtons(area==="server"?nsServerOps():nsMessagingOps(),action);
        wire(nav);
        return;
      }
      const menu=(title,ids)=>`<details class="ns-menu"><summary class="btn">${title}</summary><div class="ns-pop">${opButtons(ids,action)}</div></details>`;
      const name=model.target;
      if(!name){
        head.innerHTML=`<div class="ns-title"><strong>${action==="streams"?__("All streams"):opOf(action)[1]}</strong><span class="ns-gap"></span>${menu(__("Create"),nsCreateOps)}</div>`;
        wire(head);
        return;
      }
      const kind=nsKind(name), {views,main,mainName,more}=nsKinds()[kind], consumers=action==="consumers"||nsConsumerOps.includes(action);
      const first=consumers?"createConsumer":main, rest=(consumers?nsConsumerOps:more()).filter(id=>id!==first);
      head.innerHTML=`<div class="ns-title"><strong title="${esc(name)}">${esc(nsShort(name))}</strong><span class="ns-kind">${{stream:__("Stream"),KV:__("KV bucket"),OBJ:__("Object store")}[kind]}</span><span class="ns-gap"></span>
        <button type="button" class="btn ${locked(true)?"":"primary"}" data-ns-op="${first}" ${why(true)}>${first===main&&mainName||opOf(first)[1]}${locked(true)?lock:""}</button>${menu(consumers?__("Consumer actions"):__("Actions"),rest)}</div>
        <div class="tabs ns-views" role="tablist">${views.map(([id,title])=>{
          const on=id===action||id==="consumers"&&consumers;
          return `<button type="button" role="tab" class="tab ${on?"active":""}" aria-selected="${on}" data-ns-op="${id}">${title||opOf(id)[1]}</button>`;}).join("")}</div>`;
      wire(head);
    }
    let timer=0;
    const clear=()=>{clearInterval(timer);head.querySelector(".ns-read")?.remove();out.classList.remove("ns-stale");out.replaceChildren();};

    function show(i,index=0) {
      if (model.busy) return;
      clear();
      const options=groups[i][1], [action,label,spec="",write,example]=options[index];
      paint(action);
      const names=spec.split(" ").filter(Boolean);
      let note="";
      if (action==="limits") note=__("Messages may expire immediately. Set max_msgs, max_bytes, max_age (ns) or max_msgs_per_subject.");
      if (action==="resetConsumer") note=__("NATS 2.15+ only. Stop readers. Reset can skip or redeliver messages.");
      if (action==="removePeer") note=__("System account on the metadata leader only. Verify the offline name and peer ID in JSZ. Removal affects the entire cluster. Streams kept as a single replica on this peer are lost. NATS can recreate them empty under the same name.");
      if (action==="snapshot") note=__("64 MiB max. Includes messages and consumers. Store privately.");
      if (action==="restore") note=__("Only archives (.rnats) you trust. The stream must not exist.");
      if (i===1) note=__("System account permissions may be required. Responses cover the connected node.");
      if (action==="live"||action==="advisories") note=__("4 seconds · 50 messages · 512 KiB. Gaps are possible. A subscription can affect no-responders behavior.");
      if (action==="replay") note=__("One payload only. Original headers and reply subject are excluded.");
      if (action==="publish") note=__("Core messages are not stored. Nobody receives them unless a subscriber is listening.");
      if (action==="objects") note=__("The index includes deletion markers. Select an object to verify its status.");
      if (action==="createConsumer") note=__("Use \"deliver_policy\":\"by_start_sequence\" and \"opt_start_seq\" to read from a sequence with a new consumer.");
      if (action==="deleteConsumer") note=__("Removing interest can also delete messages. Take a snapshot first.");
      if (action==="purge"||action==="deleteStream") note=__("This can erase all messages. Take a snapshot first.");
      if (action==="keys") note=__("Subjects can include deleted keys. Check the latest revision.");
      if (action==="deleteStream") note+=" "+__("For a moment before the deletion the stream takes no new messages. If one arrived since the preview, nothing is deleted.");
      if (["limits","resetConsumer","deleteConsumer","deleteStream","deleteMessage","purge"].includes(action)) note+=" "+__("File streams require a current snapshot from this session. Memory streams cannot be backed up.");
      const blocked=write&&!conn.write;
      if (blocked) note=conn.account?__("Allow changes above to use this."):__("Writes blocked. This session could not verify the account.");
      const prefix=i===4?"OBJ_":"KV_";
      // The names there are to choose from. A new one is typed.
      const choices=k=>{
        if(nsCreates.has(action)&&k!=="stream"||["createStream","restore"].includes(action))return [];
        if(k==="stream"||k==="dest")return model.streams;
        return k==="bucket"?model.streams.filter(n=>n.startsWith(prefix)).map(n=>n.slice(prefix.length)):[];
      };
      const given=once;
      once={};
      if(seen.last&&seen.stream===values.stream)given.last??=seen.last;
      const fresh={msgid:newID(),until:new Date(Date.now()+3600e3).toISOString().slice(0,19)+"Z"};
      const input=k=>k==="json"||k==="payload"
        ? `<label class="ns-body">${labels[k]}<textarea name="${k}" rows="4" spellcheck="false" ${k==="json"?"required":""}>${esc(example||"")}</textarea></label>`
        : choices(k).length ? pick(k,choices(k),given[k]??values[k]??"")
        : ask(k,action==="browse"&&k==="sequence"?__("From sequence"):action==="browse"&&k==="filter"?__("Subject filter"):labels[k],shown(write&&k==="sequence"?"":given[k]??values[k]??fresh[k]??""),"text",`${optional.includes(k)?"":"required"} ${numeric.includes(k)?'inputmode="numeric" pattern="[0-9]+"':""}`);
      // What is chosen in the list needs no field.
      const fixed=model.target&&names.find(k=>k==="stream"||k==="bucket"), isView=nsKinds()[nsKind(model.target||"-")].views.some(([id])=>id===action)||action==="streams";
      // A list starts at its beginning. Where to go on is offered below it.
      const free=names.filter(k=>k!==fixed&&!(isView&&k==="offset"));
      op.innerHTML=`<form class="${write?"":"ns-reads"} ${isView?"ns-view":""} ${free.length?"":"ns-nofields"}"><fieldset><h2>${label}</h2>
        ${note?`<p class="ns-hint ${blocked||nsDanger.has(action)?"ns-warn":""}">${note}</p>`:""}
        ${names.length?`<div class="ns-fields">${names.map(input).join("")}</div>`:""}
        <div class="ns-row ns-act">${names.includes("payload") ? check("binary",__("Content is Base64")) + `<label class="btn ns-file">${__("Load content from a file")}<input type="file"></label><span class="ns-dim" data-ns-file></span><span class="ns-gap"></span>` : ""}
        <button class="btn ${write||isView||!free.length?"":"primary"}" type="submit" ${blocked?"disabled":""}>${write?__("Preview change"):free.length?__("Read"):__("Read again")}</button></div></fieldset></form>`;
      const f=op.querySelector("form");
      for(const k of names)if(!free.includes(k))f.elements[k].closest("label").hidden=true;
      // A name that is not in the list, one this user may not list included, can still be typed.
      f.querySelectorAll("select[data-ns-pick]").forEach(s=>s.onchange=()=>{
        if(s.selectedOptions[0].dataset.nsOther===undefined)return;
        const box=document.createElement("template");
        box.innerHTML=ask(s.name,labels[s.name],"","text","required");
        const label=box.content.firstElementChild;
        s.closest("label").replaceWith(label);
        label.querySelector("input").focus();
      });
      const exact={};
      for(const k of names)if(kept.includes(k)&&/[\r\n]/.test(values[k]||""))exact[k]=values[k];
      f.oninput=ev=>{
        delete exact[ev?.target?.name];
        // A plan for other data must go. An answer stays, visibly older.
        if(write||out.querySelector("[data-ns-plan]"))clear();
        else {out.classList.toggle("ns-stale",!!out.firstChild);head.querySelector(".ns-read")?.classList.toggle("ns-stale",!!out.firstChild);}
      };
      const loaded=f.querySelector("[data-ns-file]");
      if(loaded)f.elements.payload.addEventListener("input",()=>loaded.textContent="");
      const file=f.querySelector('[type="file"]');
      if(file) file.onchange=async()=>{
        const source=file.files[0];
        if(!source) return;
        const submit=f.querySelector('[type="submit"]');
        submit.disabled=true;
        file.disabled=true;
        f.elements.payload.disabled=true;
        f.elements.binary.disabled=true;
        f.elements.payload.setCustomValidity("");
        try{
          if(source.size>1048576)throw Error();
          const bytes=new Uint8Array(await source.arrayBuffer());
          let raw="";
          for(let i=0;i<bytes.length;i+=8192)raw+=String.fromCharCode(...bytes.subarray(i,i+8192));
          f.elements.payload.value=btoa(raw);
          f.elements.binary.checked=true;
          loaded.textContent=`${source.name}, ${nsBytes(String(source.size))}`;
        }catch{
          loaded.textContent="";
          out.textContent=__("Could not load file. Maximum payload is 1 MiB.");
          f.elements.payload.setCustomValidity(out.textContent);
          f.elements.payload.oninput=()=>f.elements.payload.setCustomValidity("");
        } finally {
          file.value="";
          file.disabled=f.elements.payload.disabled=f.elements.binary.disabled=false;
          submit.disabled=!conn.write;
        }
      };
      f.onsubmit=ev=>{
        ev.preventDefault();
        if (model.busy||blocked||f.querySelector('[type="submit"]').disabled) return;
        const data=new FormData(f), cmd={op:action,binary:data.has("binary")};
        for(const k in exact)data.set(k,exact[k]);
        for (const k of names) {
          cmd[mapping[k]||k]=data.get(k);
          if (kept.includes(k)) values[k]=data.get(k);
        }
        // The bucket and the stream behind it are the same thing.
        if(names.includes("bucket"))values.stream=(i===4?"OBJ_":"KV_")+values.bucket;
        else if(names.includes("stream")&&nsKind(values.stream)!=="stream")values.bucket=nsShort(values.stream);
        if(targetOf(action)!==model.target)paint(action);
        const target=names.filter(k=>!["payload","json","offset","filter","history","msgid","until","last","destLast","revision"].includes(k)).map(k=>shown(data.get(k))).filter(Boolean).join(" / ");
        const bucket=data.get("bucket"), fields=names.map(k=>[labels[k],k==="payload"||k==="json"?String(data.get(k)):shown(data.get(k))]);
        if(cmd.binary)fields.push([__("Content is Base64"),__("Yes")]);
        const body=data.get("payload");
        if(names.includes("payload")&&!body)fields.push([labels.payload,__("Empty content.")]);
        if(body)fields.push([__("Size"),(cmd.binary?Math.floor(body.replace(/=+$/,"").length*3/4):new TextEncoder().encode(body).length)+" B"]);
        if(body&&!cmd.binary&&body.includes("\n"))fields.push([__("Line endings"),__("All line breaks are sent as LF. Load the content from a file to keep CRLF.")]);
        run(cmd,{label,target,note,action,fields,latest:model.latest,given:Object.fromEntries(names.map(k=>[k,data.get(k)])),stream:data.get("stream")||(bucket?(i===4?"OBJ_":"KV_")+bucket:"")});
      };
      return f;
    }

    // Where one usually goes from here, with the target carried over.
    function onward(cmd,r) {
      const fact=k=>r.facts?.find(f=>f.key===k)?.value;
      if(cmd.op==="stream"){
        const last=fact("state.last_seq");
        if(last)seen={stream:cmd.stream,last};
        const newest=last&&/^\d+$/.test(last)?String(BigInt(last)>20n?BigInt(last)-19n:1n):"1";
        return [[__("Newest messages"),"browse",{sequence:newest,filter:""}],[__("Oldest messages"),"browse",{sequence:"1",filter:""}],
          [__("Consumers"),"consumers"],[__("Subjects"),"subjects",{filter:""}],[__("Take a snapshot"),"snapshot"]];
      }
      if(cmd.op==="browse"&&model.about[cmd.stream]?.last)return [[__("Newest"),"newest"],[__("Oldest"),"browse",{sequence:"1",filter:""}]];
      if(cmd.op==="key")return [[__("History"),"history",{sequence:"1"}],[__("Keys"),"keys"]];
      if(cmd.op==="consumer")return [[__("Stream details"),"stream"],[__("Consumers"),"consumers"]];
      if(cmd.op==="message"&&!/^(KV|OBJ)_/.test(cmd.stream))return [[__("Continue from here"),"browse",{sequence:cmd.sequence,filter:""}]];
      return [];
    }

    // What was just made or deleted here is in the lists, or gone from them, without reading them again.
    function noteStream({action,stream}) {
      if(["createStream","restore","createKV","createBucket"].includes(action))model.streams=[...new Set([...model.streams,stream])].sort();
      if(action==="deleteStream")model.streams=model.streams.filter(n=>n!==stream);
      paintList();
    }

    async function run(cmd,about) {
      if (model.busy || !current()) return;
      model.busy=true;
      const fieldset=op.querySelector("fieldset");
      fieldset.disabled=true;
      tabs.forEach(b=>b.disabled=true);
      nav.inert=list.inert=head.inert=true;
      clear();
      out.innerHTML=loadingNote(["live","advisories"].includes(cmd.op)?__("Listening for 4 seconds…"):undefined);
      const add=html=>{const d=document.createElement("div");d.innerHTML=html;out.append(...d.children);return out.lastElementChild;};
      const button=(text,act,parent=out)=>{const b=document.createElement("button");b.type="button";b.className="btn";b.textContent=text;b.onclick=()=>act(b);parent.append(b);return b;};
      try {
        const r=await api().NATSRun(conn.id,cmd);
        if (!current()) return;
        // The newest are read with the last one on top. Where more follow, the order stays that of the stream.
        const last=model.about[cmd.stream]?.last;
        if (about.latest&&r.rows&&(!r.next||/^\d+$/.test(last||"")&&BigInt(r.next)>BigInt(last))) r.rows.reverse();
        out.innerHTML=`<div class="ns-read">${op.querySelector(".ns-view")?"":`<strong>${esc(about.target)}</strong>`}
          <span class="ns-dim" title="${__("Read at, this computer's clock")} · UTC ${esc(r.at)}">${__("Read at")} ${nsTime(r.at)}</span></div>`;
        if (op.querySelector(".ns-view.ns-nofields")) button(__("Read again"),()=>op.querySelector("form").requestSubmit(),out.firstElementChild).classList.add("small-btn");
        if (r.challenge) plan(r,{...about,before:r.text});
        if (cmd.op==="commit") {
          add(`<p class="note ns-done ${about.action==="publish"?"ns-unproven":""}" role="status">${about.action==="publish"?__("Sent to the server. Delivery to a subscriber is not confirmed."):about.action==="request"?__("A subscriber replied."):/Leader$/.test(about.action)?__("The server started an election. Read again to see the leader."):r.facts?.some(f=>f.key==="duplicate"&&f.value==="true")?__("Nothing new was stored. The same message with this ID is already there."):__("Done. The server confirmed the change.")}</p>`);
          noteStream(about);
          const id=op.querySelector('[name="msgid"]');
          if(id)id.value=newID();
        }
        if (r.inventory) {
          if(r.inventory.status==="ok"){
            model.streams=(r.inventory.streams||[]).map(s=>s.name);
            model.about=Object.fromEntries((r.inventory.streams||[]).map(s=>[s.name,s]));
            paintList();
          }
          const table=document.createElement("div");
          table.className="nats-result";
          out.append(table);
          nsTable(table,r.inventory,choose);
          return;
        }
        const next=onward(cmd,r);
        if(next.length){
          const links=op.querySelector(".ns-view")?document.createElement("div"):add('<div class="ns-links"></div>');
          if(!links.parentNode){links.className="ns-links";out.querySelector(".ns-read").prepend(links);}
          if(cmd.op==="browse"&&op.querySelector(".ns-view")){
            op.querySelector(".ns-act .ns-links")?.remove();
            op.querySelector(".ns-act").prepend(links);
            head.querySelector(".ns-kind").after(out.querySelector(".ns-read"));
          }
          for(const [text,id,set] of next)button(text,()=>id==="newest"?newest():open(id,set),links).classList.add("small-btn");
        }
        if (r.facts?.length) add(nsFacts(r.facts));
        if (r.items) {
          const jump={keys:["key","key"],objects:["object","object"],consumers:["consumer","consumer"]}[cmd.op];
          const links=add('<div class="ns-links ns-items"></div>');
          for(const name of r.items)button(shown(name),()=>open(jump[0],{[jump[1]]:name}),links).classList.add("small-btn");
        } else if (["keys","objects","consumers"].includes(cmd.op)) {
          add(`<p class="ns-dim">${/[1-9]/.test(cmd.offset||"")?__("Nothing more after the skipped records."):cmd.op==="consumers"?__("This stream has no consumers."):__("This bucket is empty.")}</p>`);
        }
        const single=["message","key","object"].includes(cmd.op);
        if (r.rows?.length) {
          const rows=add(nsRows(r.rows,single));
          rows.style.setProperty("--seq",rows.dataset.seq+"ch");
          nsJson(rows);
          out.querySelectorAll("[data-ns-message]").forEach(b=>b.onclick=()=>open("message",{
            stream:cmd.op==="history"?"KV_"+cmd.stream:cmd.stream,sequence:r.rows[Number(b.dataset.nsMessage)].seq}));
        } else if (["live","advisories"].includes(cmd.op)) add(`<p class="ns-dim">${__("No message arrived in 4 seconds. Check the subject, or listen again while messages are sent.")}</p>`);
        if(r.next){
          button(__("Continue from ")+r.next,()=>{
            const k=["browse","history"].includes(cmd.op)?"sequence":"offset";
            // From this answer on, whatever the fields say by now.
            open(about.action,{...about.given,[k]:r.next});
          });
        }
        if(r.save){
          button(__("Save payload to a new file"),async b=>{
            try {
              await api().NATSSave(conn.id,r.ref);
              b.textContent=__("Saved");
            } catch(e){
              if(nsCode(e)!=="cancelled")b.textContent=natsProblem(e);
            }
          }).dataset.nsSaveBody="";
        }
        const raw=add(`<details class="ns-raw" ${r.rows?.length||r.facts?.length||r.items?"":"open"}><summary>${__("Raw server answer")}</summary><pre></pre></details>`);
        const pre=raw.querySelector("pre");
        pre.textContent=r.text;
        if(!r.total)JsonView.upgrade(pre);
        if(r.total){
          // The rest stays in Go. A megabyte of text blocks the window for
          // about a second and is slow to leave its memory.
          const cut=document.createElement("div");
          cut.className="note ns-cut";
          cut.setAttribute("role","status");
          cut.textContent=__("Only the beginning is shown. Characters shown / total:")+` ${Array.from(r.text).length} / ${r.total} `;
          button(__("Show all"),async all=>{
            all.disabled=true;
            try{
              const text=await api().NATSText(conn.id,r.ref);
              if(!pre.isConnected)return;
              pre.textContent=text;
              JsonView.upgrade(pre);
              cut.remove();
            }catch(e){all.textContent=natsProblem(e);}
          },cut);
          raw.insertBefore(cut,pre);
        }
      } catch(e) {
        if(!current()) return;
        const code=nsCode(e);
        out.innerHTML=`<p class="note ${code==="uncertain"?"warn":"error"}" role="alert">${esc(code==="unavailable"&&/^[A-Z]+Z$/.test(cmd.op)?__("The server did not answer. Its reports need the system account."):natsProblem(e))}</p>`;
        if(op.querySelector(".ns-view.ns-nofields"))button(__("Read again"),()=>op.querySelector("form").requestSubmit());
        if(code==="backup-required"&&about.stream)button(__("Take a snapshot"),()=>open("snapshot",{stream:about.stream}));
        if(code==="held"&&about.before){
          const pre=document.createElement("pre");
          pre.dataset.nsBefore="";
          pre.textContent=about.before;
          out.append(pre);
        }
        if(code==="closed"||code==="held")button(__("Connect again"),again);
        if((code==="uncertain"||code==="kept")&&cmd.op==="commit"&&about.stream)button(__("Read the stream"),()=>open("stream",{stream:about.stream}));
      } finally {
        model.busy=false;
        root.dispatchEvent(new Event("ns-idle"));
        fieldset.disabled=false;
        nav.inert=list.inert=head.inert=false;
        tabs.forEach(b=>b.disabled=false);
        out.querySelector("[data-ns-plan] input, [data-ns-plan] [type=submit]")?.focus();
      }
    }

    // The server side allows 90 seconds from the preview. The clock here only
    // tells how long is left.
    function plan(r,about) {
      const risk=nsDanger.has(about.action), typed=!nsCreates.has(about.action), confirm=document.createElement("form");
      confirm.dataset.nsPlan="";
      confirm.className=risk?"ns-danger":"";
      const rows=[[__("Server"),conn.address],[__("Account"),conn.account],...about.fields].filter(([,v])=>v);
      confirm.innerHTML=`<h2>${__("Nothing has changed yet. Check, then confirm.")}</h2>
        <dl class="kv">${rows.map(([k,v])=>`<dt>${esc(k)}</dt><dd>${esc(v.length>300?v.slice(0,300)+"…":v)}</dd>`).join("")}</dl>
        ${about.note?`<p class="ns-hint ${risk?"ns-warn":""}">${about.note}</p>`:""}
        <p class="ns-hint">${__("Other clients may change the target at the same time. The current state is in the raw answer below.")}</p>
        ${typed?`<label>${__("Type this code to confirm")} <code>${esc(r.challenge)}</code><input autocomplete="off" spellcheck="false" required></label>`:""}
        <div class="ns-row"><button type="submit" class="btn ${risk?"danger-solid":"primary"}" ${typed?"disabled":""}>${esc(about.label)}</button>
        <button type="button" class="btn" data-ns-cancel>${__("Cancel")}</button><span class="ns-dim" data-ns-left></span></div>`;
      const input=confirm.querySelector("input"), button=confirm.querySelector("[type=submit]"), left=confirm.querySelector("[data-ns-left]");
      const end=Date.now()+90000;
      const tick=()=>{
        const n=Math.max(0,Math.ceil((end-Date.now())/1000));
        left.textContent=n?__("{0} s left",n):__("Expired. Preview the change again.");
        if(!n){button.disabled=true;if(input)input.disabled=true;clearInterval(timer);}
        if(!confirm.isConnected&&n<90)clearInterval(timer);
      };
      timer=setInterval(tick,1000);
      tick();
      if(input)input.oninput=()=>{button.disabled=input.value!==r.challenge;};
      confirm.querySelector("[data-ns-cancel]").onclick=clear;
      confirm.onsubmit=e=>{e.preventDefault();if(!button.disabled&&(!input||input.value===r.challenge))run({op:"commit",name:r.challenge},about);};
      out.append(confirm);
    }
    // Left as it was: the stream at hand is there again.
    tabs.forEach(b=>b.onclick=()=>{
      const area=b.dataset.nsArea;
      if(area==="messaging")show(...find("live"));
      else if(area==="server")open("VARZ");
      else if(values.stream&&model.streams.includes(values.stream))choose(values.stream);
      else open("streams");
    });
    Object.assign(model,{choose,open,show:id=>show(...find(id))});
    model.busy=false;
    show(0).requestSubmit();
  }
}
