// NATS Studio: how values, errors and the list of streams are shown. It came from Rıhtım.
const nsCode = e => String(e?.message ?? e).replace(/^Error:\s*/, "");

// Exact values stay in the title. These are for reading at a glance.
function nsBytes(v) {
  if (!/^\d+$/.test(v)) return v ?? "";
  let n = Number(v), i = 0;
  const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB", "EiB"];
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return (i && n < 100 ? n.toFixed(1) : Math.round(n)) + " " + units[i];
}
// Digits in threes by spacing alone, so a copied number is still the number.
function nsNum(v) {
  if (!/^\d{4,}$/.test(v)) return esc(v);
  const head = v.length % 3 || 3;
  return v.slice(0, head) + v.slice(head).replace(/\d{3}/g, '<span class="ns-3">$&</span>');
}
// Exact: what does not fit a unit goes to the next one down to nanoseconds.
function nsDuration(ns) {
  if (!/^\d+$/.test(ns)) return ns;
  let left = BigInt(ns);
  const out = [];
  for (const [size, text] of [[86400000000000n, "{0} d"], [3600000000000n, "{0} h"], [60000000000n, "{0} min"], [1000000000n, "{0} s"], [1n, "{0} ns"]]) {
    if (left >= size) { out.push(__(text, left / size)); left %= size; }
  }
  return out.join(" ") || __("{0} s", 0);
}
function nsTime(utc) {
  const d = new Date(utc);
  if (isNaN(d)) return esc(utc);
  const p = n => String(n).padStart(2, "0");
  return `<time title="UTC ${esc(utc)}">${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}</time>`;
}

function natsProblem(error) {
  switch (nsCode(error)) {
    case "backup-required": return __("Create a new snapshot of this stream in this session, then preview again.");
    case "unsafe-peer": return __("Membership check failed. Only an offline peer with at least three healthy survivors can be removed.");
    case "unsupported": return __("This operation is unavailable on this server version.");
    case "busy": return __("Another NATS read is in progress.");
    case "auth": return __("This server requires credentials.");
    case "denied": return __("Permission denied for this operation.");
    case "disabled": return __("JetStream is disabled for this server or account.");
    case "unavailable": return __("No JetStream responder for this account and API prefix.");
    case "certificate": return __("A certificate or a key is not usable PEM.");
    case "timeout": return __("Request timed out. No result verified.");
    case "closed": return __("Session closed. Connect again.");
    case "missing": return __("Record not found or expired.");
    case "changed": return __("Target, revision or confirmation changed. Read again.");
    case "kept": return __("Not deleted: the stream or its consumers changed in the meantime, or the server refused. It works as before. Read it again.");
    case "held": return __("Not deleted, but the connection was lost while the stream was closed to new messages. It may still refuse them: set its subjects back on the server. The config it had is below.");
    case "crowded": return __("This stream has more than 200,000 subjects. Listing them all would make its writers wait. Enter a narrower subject filter, or read a key by its name.");
    case "uncertain": return __("Outcome unknown. Check the server before retrying.");
    case "incomplete": return __("Incomplete or changing stream list. Read again.");
    case "limit": return __("Studio size or page limit exceeded.");
    case "invalid": return __("Invalid input, file or server response. No result verified.");
    case "api": return __("NATS operation failed. Check the selected API and permissions.");
    case "cancelled": return __("No file was chosen.");
    case "offline": return __("datacc did not answer. Is it still running?");
    default: return __("Could not connect. Check the address, TLS and credentials.");
  }
}

const nsPageSize = 50;
function natsReport(r, start = 0) {
  if (r.status !== "ok" || !Array.isArray(r.streams)) {
    return `<p class="note error" role="alert">${natsProblem(r.status === "ok" ? "invalid" : r.status)}</p>`;
  }
  const total = r.total ?? r.streams.length;
  if (!total) return `<p>${__("No streams returned for this connection.")} ${__("Create one under Manage, or check the account and domain.")}</p>`;
  const end = Math.min(start+nsPageSize,r.streams.length);
  const rows = r.streams.slice(start,end).map(s => `<tr><td><button type="button" class="ns-name" data-ns-stream="${esc(s.name)}">${esc(s.name)}</button>${/^KV_/.test(s.name) ? '<span class="ns-kind">KV</span>' : /^OBJ_/.test(s.name) ? `<span class="ns-kind">${__("Objects")}</span>` : ""}</td>
    <td>${nsNum(s.messages)}</td><td title="${esc(s.bytes)} B">${esc(nsBytes(s.bytes))}</td><td>${nsNum(s.first)}</td><td>${nsNum(s.last)}</td><td>${nsNum(s.consumers)}</td></tr>`).join("");
  return `<div class="ns-row ns-count" data-ns-count="${total}"><span>${r.streams.length === total ? __("{0} streams", total) : __("{0} of {1} streams", r.streams.length, total)}</span>
    ${r.streams.length>nsPageSize ? `<span class="ns-gap"></span><button type="button" class="btn small-btn" data-ns-page="-1" aria-label="${__("Previous page")}" ${start===0?"disabled":""}>←</button>
    <span>${start+1}–${end}</span>
    <button type="button" class="btn small-btn" data-ns-page="1" aria-label="${__("Next page")}" ${end===r.streams.length?"disabled":""}>→</button>` : ""}</div>
    <table class="ns-open"><thead><tr><th>${__("Stream")}</th><th>${__("Messages")}</th><th>${__("Size")}</th>
    <th>${__("First sequence")}</th><th>${__("Last sequence")}</th><th>${__("Consumers")}</th></tr></thead>
    <tbody>${rows}</tbody></table>`;
}

function nsTable(output, report, open) {
  let shown = report, body = output;
  function page(start) {
    body.innerHTML=natsReport(shown,start);
    body.querySelectorAll("[data-ns-page]").forEach(b=>b.onclick=()=>page(start+Number(b.dataset.nsPage)*nsPageSize));
    // The whole row is the target. Selecting text in it opens nothing.
    body.querySelectorAll("[data-ns-stream]").forEach(b=>b.closest("tr").onclick=()=>{
      if (!String(getSelection())) open(b.dataset.nsStream);
    });
  }
  if (report.status === "ok" && report.streams?.length > 10) {
    output.innerHTML=`<input type="search" class="ns-find" placeholder="${__("Filter by name")}" aria-label="${__("Filter by name")}"><div></div>`;
    body=output.lastElementChild;
    output.firstElementChild.oninput=e=>{
      const q=e.target.value.trim().toLowerCase();
      shown={...report,total:report.streams.length,streams:report.streams.filter(s=>s.name.toLowerCase().includes(q))};
      page(0);
    };
  }
  page(0);
}
