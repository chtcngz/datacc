// What deletes has a soft red before the mouse is on it, on every screen.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { hasBrowser, runPage } = require("./browser-page.cjs");

const src = path.join(__dirname, "../src");

test("every button that deletes has the red look", () => {
  // These empty a list on the screen; nothing is lost on the server.
  const onlyTheScreen = ["Clear output", "Clear messages", "Clear commands"];
  let found = 0;
  for (const file of fs.readdirSync(path.join(src, "components"))) {
    const text = fs.readFileSync(path.join(src, "components", file), "utf8");
    for (const [button] of text.matchAll(/<button\b[\s\S]*?<\/button>/g)) {
      const deletes = /<TrashIcon|<span>(Delete|Remove|Drop)\b|(title|aria-label)=("|\{`)(Bulk Delete|Delete|Forget|Remove selected)\b/.test(button);
      if (!deletes || onlyTheScreen.some((t) => button.includes(`title="${t}"`))) continue;
      found++;
      assert.match(button, /btn-danger|btn-remove|context-menu-item danger/, `${file}: ${button}`);
    }
  }
  assert.ok(found >= 18, `${found} buttons were found`);
});

for (const theme of ["dark", "light"]) {
  test(`a button that deletes is red at rest and gray while disabled (${theme})`, { skip: !hasBrowser }, async (t) => {
    const css = fs.readFileSync(path.join(src, "theme.css"), "utf8");
    const page = `<!DOCTYPE html><html data-theme="${theme}"><meta charset="utf-8"><style>${css} * { transition: none !important; }</style>
      <i id="red" style="color:var(--delete)"></i>
      <button id="key" class="btn btn-icon btn-danger dg-tb-btn"></button>
      <button id="bulk" class="btn btn-icon btn-ghost dg-tb-btn btn-remove"></button>
      <button id="row" class="btn btn-icon btn-ghost btn-remove"></button>
      <button id="menu" class="context-menu-item danger"></button>
      <button id="off" class="btn btn-icon btn-ghost dg-tb-btn btn-remove" disabled></button>
      <button id="other" class="btn btn-icon btn-ghost dg-tb-btn"></button><script>
      const color = (id) => getComputedStyle(document.getElementById(id)).color;
      const seen = Object.fromEntries(["key", "bulk", "row", "menu", "off", "other"].map((id) => [id, color(id) === color("red")]));
      fetch("/", { method: "POST", body: JSON.stringify(seen) });</script></html>`;
    assert.deepEqual(JSON.parse(await runPage(t, page)), { key: true, bulk: true, row: true, menu: true, off: false, other: false });
  });
}
