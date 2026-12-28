// The bar over Redis's live commands and Pub/Sub, in a panel as narrow as inside Rıhtım.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const esbuild = require("esbuild");
const { hasBrowser, runPage } = require("./browser-page.cjs");

const entry = `
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { RedisMonitor } from "./src/components/RedisMonitor";

const tabs = <div role="tablist" style={{ width: 296, flex: "none" }}>Console Pub/Sub Live commands</div>;
const pane = document.querySelector("#pane"), root = createRoot(pane);
flushSync(() => root.render(<RedisMonitor tabs={tabs} onAuthError={() => {}} />));
const seen = {};
for (const w of [480, 1100]) {
  pane.style.width = w + "px";
  const right = pane.getBoundingClientRect().right;
  const box = (e) => e.getBoundingClientRect();
  const parts = [...pane.querySelectorAll("form > *")];
  seen[w] = {
    out: parts.filter((e) => box(e).right > right).map((e) => e.title || e.tagName),
    filter: box(pane.querySelector("[aria-label='Filter commands']")).width,
    lines: new Set([box(pane.querySelector("[role=tablist]")), box(parts[0])].map((b) => Math.round((b.top + b.bottom) / 20))).size,
  };
}
fetch("/", { method: "POST", body: JSON.stringify(seen) });
`;

test("nothing of the bar is cut off in a narrow panel, and a wide one keeps one line", { skip: !hasBrowser }, async (t) => {
  const web = path.join(__dirname, "..");
  const built = await esbuild.build({
    stdin: { contents: entry, resolveDir: web, loader: "tsx" },
    bundle: true, write: false, format: "iife", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' }, logLevel: "silent",
  });
  const js = built.outputFiles[0].text.replaceAll("</script", "<\\/script");
  const css = fs.readFileSync(path.join(web, "src/theme.css"), "utf8");
  const seen = JSON.parse(await runPage(t, `<!DOCTYPE html><html data-theme="dark"><meta charset="utf-8"><style>${css}</style>
    <div id="pane" style="height:200px;width:480px;overflow:hidden"></div><script>${js}</script></html>`));
  assert.deepEqual(seen[480].out, []);
  assert.ok(seen[480].filter >= 120, `the filter has ${seen[480].filter} px`);
  assert.deepEqual(seen[1100].out, []);
  assert.equal(seen[1100].lines, 1);
});
