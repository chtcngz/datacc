// The Redis screen in a real browser: what a search found stays listed while the app around it is drawn again.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const esbuild = require("esbuild");
const { hasBrowser, runPage } = require("./browser-page.cjs");

const entry = `
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { RedisWorkspace } from "./src/components/RedisWorkspace";

const wait = (ms = 80) => new Promise((done) => setTimeout(done, ms));
const asked = [];
let size = 5;
window.fetch = async (url) => {
  const u = new URL(url, "http://x/");
  if (!u.pathname.endsWith("/redis/keys")) return new Response("{}", { headers: { "Content-Type": "application/json" } });
  const pattern = u.searchParams.get("pattern");
  asked.push(pattern);
  const names = pattern === "*" ? ["a", "b"] : ["row:10", "row:2"];
  return new Response(JSON.stringify({ cursor: "0", hasMore: false, dbSize: size, scanned: size, keys: names.map((key) => ({ key, type: "string", ttl: -1 })) }), { headers: { "Content-Type": "application/json" } });
};
// As the app does: a session of its own, and a new onAuthError whenever it is drawn.
function App() {
  const [session, setSession] = useState({ connected: true, host: "h", port: 6379, db: 0, dbSize: 5, serverVersion: "7" });
  const [hidden, setHidden] = useState(false);
  window.leave = setHidden;
  return <div className="ide-body" style={{ width: 900, height: 500 }}><div className="engine-pane" hidden={hidden}><RedisWorkspace hidden={hidden} session={session} showExplorer dockSide="left" onToggleDockSide={() => {}} onSessionChange={setSession} onAuthError={() => {}} /></div></div>;
}
const errors = []; addEventListener("error", (e) => errors.push(e.message));
(async () => {
  const pane = document.querySelector("#pane");
  createRoot(pane).render(<App />);
  await wait(200);
  size = 9; // somebody added keys meanwhile
  if (errors.length) throw Error(errors.join());
  const box = document.querySelector("input[title^='SCAN glob'], input[aria-label^='SCAN glob'], input[placeholder^='SCAN glob']");
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(box, "row:*");
  box.dispatchEvent(new Event("input", { bubbles: true }));
  [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Scan").click();
  await wait(200);
  [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Flat").click();
  await wait();
  // The lower panel is a strip with its tabs, until one is wanted.
  const bottom = () => ({ height: document.querySelector(".redis-cli").getBoundingClientRect().height, input: document.querySelector(".redis-cli-input").offsetHeight > 0 });
  const shut = bottom();
  [...document.querySelectorAll("[role=tab]")].find((b) => b.textContent === "Console").click();
  await wait();
  const open = bottom();
  // Another engine is looked at: this screen waits as it is, and reads its list again once it is back.
  const askedSoFar = [...asked];
  window.leave(true);
  await wait();
  const away = { asked: asked.length - askedSoFar.length, input: getComputedStyle(document.querySelector(".redis-cli-input")).visibility };
  window.leave(false);
  await wait(200);
  const back = { asked: asked.slice(askedSoFar.length), open: bottom().input };
  const right = document.querySelector("[title='Clear output']").getBoundingClientRect().right;
  return { shut, open, away, back, asked: askedSoFar, listed: [...document.querySelectorAll(".explorer-tree *")].filter((e) => !e.children.length && /^(a|b|row:\\d+)$/.test(e.textContent)).map((e) => e.textContent), inView: right <= document.querySelector(".redis-cli").getBoundingClientRect().right };
})().then((x) => x, (e) => ({ error: String(e && e.stack || e) }))
  .then((x) => { const r = new XMLHttpRequest(); r.open("POST", "/"); r.send(JSON.stringify(x)); });
`;

test("a search stays listed when the number of keys changed meanwhile", { skip: !hasBrowser }, async (t) => {
  const web = path.join(__dirname, "..");
  const built = await esbuild.build({
    stdin: { contents: entry, resolveDir: web, loader: "tsx" },
    bundle: true, write: false, format: "iife", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' }, logLevel: "silent",
  });
  const js = built.outputFiles[0].text.replaceAll("</script", "<\\/script");
  const css = fs.readFileSync(path.join(web, "src/theme.css"), "utf8");
  const seen = JSON.parse(await runPage(t, `<!DOCTYPE html><html data-theme="dark"><meta charset="utf-8"><style>${css}</style>
    <div id="pane"></div><script>${fs.readFileSync(path.join(web, "public/panels/json-view.js"), "utf8")}</script><script>${js}</script></html>`));
  assert.equal(seen.error, undefined);
  assert.deepEqual(seen.asked, ["*", "row:*"]);
  assert.deepEqual(seen.listed, ["row:2", "row:10"]);
  assert.equal(seen.inView, true);
  assert.deepEqual(seen.away, { asked: 0, input: "hidden" });
  assert.deepEqual(seen.back, { asked: ["row:*"], open: true });
  assert.ok(seen.shut.height < 40 && !seen.shut.input, JSON.stringify(seen.shut));
  assert.ok(seen.open.height > 90 && seen.open.input, JSON.stringify(seen.open));
});
