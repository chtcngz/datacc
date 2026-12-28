"use strict";
// What the screen needs around it: the server's answers, files, texts in Turkish and the theme.
const $ = q => document.querySelector(q);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const lang = new URLSearchParams(location.hash.slice(1)).get("lang") === "tr" ? "tr" : "en";
function __(s, ...args) {
  const text = lang === "tr" && Object.hasOwn(NATS_TR, s) ? NATS_TR[s] : s;
  return text.replace(/\{(\d+)\}/g, (m, i) => (i < args.length ? String(args[i] ?? "") : m));
}
const loadingNote = (text = __("Loading…")) => `<p class="loading-note"><span class="spinner"></span> ${esc(text)}</p>`;

// The page this one is in a frame of. It holds the access token, in memory only.
function tellPage(type, more) { if (parent !== window) parent.postMessage({ ...more, type }, location.origin); }

// post throws the server's one word for what went wrong, which natsProblem puts into a sentence.
async function post(name, body, kind = "application/json") {
  const token = parent.dataccToken?.() || "";
  let answer;
  try {
    answer = await fetch("../../api/nats/" + name, { method: "POST", cache: "no-store", credentials: "omit",
      headers: { "Content-Type": kind, ...(token ? { "X-Auth-Token": token } : {}) }, body: kind === "application/json" ? JSON.stringify(body) : body });
  } catch { throw Error("offline"); }
  if (answer.ok) return answer;
  throw Error((await answer.json().catch(() => null))?.error?.message || "api");
}
const read = async (name, body) => (await post(name, body)).json();

// Throws where the file is known not to have been saved.
async function download(blob, name) {
  if (!(await parent.dataccSave(blob, name))) throw Error("cancelled");
}
function pickFile(accept) {
  return new Promise((done, fail) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.onchange = () => done(input.files[0]);
    input.oncancel = () => fail(Error("cancelled"));
    input.click();
  });
}

const natsAPI = {
  NATSOpen: write => read("session/open", { write }),
  NATSDisconnect: () => read("session/disconnect", {}),
  NATSText: async (id, ref) => (await read("text", { id, ref })).text,
  NATSSave: async (id, ref) => download(await (await post("payload", { id, ref })).blob(), "payload.bin"),
  async NATSRun(id, command) {
    command = { ...command, lang };
    if (command.op === "restore") {
      const file = await pickFile(".rnats");
      if (file.size > 65 << 20) throw Error("limit");
      command.file = (await (await post("upload?id=" + encodeURIComponent(id), file, "application/octet-stream")).json()).file;
    }
    let status = "ok";
    try {
      const result = await read("run", { id, command });
      if (command.op === "snapshot") {
        const blob = await (await post("archive", { id, ref: result.file })).blob();
        await download(blob, command.stream + ".rnats");
        // The server lets the stream be deleted only from here on: the archive has left it.
        await post("archive/saved", { id, ref: result.file });
      }
      return result;
    } catch (e) {
      status = nsCode(e);
      // The answer to a change was lost on the way, or datacc ended: it may have been made.
      if (command.op === "commit" && status === "offline") throw Error("uncertain");
      throw e;
    } finally {
      // Rıhtım, which shows datacc in a frame, keeps a list of what was changed. It gets no names.
      if (command.op === "commit") tellPage("nats-done", { op: command.name.split(" ")[0], status });
    }
  },
};
const api = () => natsAPI;

// The theme can change while the page is open: the address then changes after its "#".
function applyTheme() {
  const now = new URLSearchParams(location.hash.slice(1)), root = document.documentElement;
  if (["dark", "light"].includes(now.get("theme"))) root.dataset.theme = now.get("theme");
  root.dataset.palette = now.get("palette") || "";
  const size = Number(now.get("fs"));
  if (size >= 0.7 && size <= 2) root.style.setProperty("--fs", size);
  for (const name of ["bg", "panel", "border", "muted", "accent", "text"]) {
    const color = now.get(name);
    if (color && CSS.supports("color", color)) root.style.setProperty("--" + name, color);
    else root.style.removeProperty("--" + name);
  }
}
applyTheme();
window.addEventListener("hashchange", applyTheme);
document.documentElement.lang = lang;

// A stream or bucket found in the search of the page around this one. It waits for the operation in hand.
let wantedStream = "", listedFor = "";
function openWanted() {
  const model = $(".ns-workbench").model;
  if (!wantedStream || !model?.choose || model.busy) return;
  const name = wantedStream;
  // A new one is not in the list yet, which also tells where its newest messages are.
  if (!model.about[name] && listedFor !== name) {
    listedFor = name;
    model.open("streams");
    return;
  }
  wantedStream = listedFor = "";
  model.choose(name);
}
$(".ns-workbench").addEventListener("ns-idle", () => setTimeout(openWanted));
window.addEventListener("message", e => {
  if (e.source !== parent || e.origin !== location.origin || e.data?.type !== "nats-open" || typeof e.data.name !== "string") return;
  wantedStream = e.data.name;
  openWanted();
});
