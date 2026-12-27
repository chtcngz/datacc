// IntelliJ's keys in the real SQL console, JSON and DDL editors, in a real browser.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const esbuild = require("esbuild");
const { hasBrowser, runPage } = require("./browser-page.cjs");

const root = path.join(__dirname, "..");
const entry = (body) => `
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { EditorView } from "@codemirror/view";
import { SqlEditor } from "./src/components/SqlEditor";
import { JsonEditor } from "./src/components/JsonEditor";
import { DdlViewer } from "./src/components/DdlViewer";

const nothing = () => {};
const top = createRoot(document.querySelector("#pane"));
let view, opened = 0;
const wait = () => new Promise((done) => setTimeout(done, 60));
async function open(element) {
  flushSync(() => top.render(<div style={{ height: 300, width: 700 }} className="editor-host">{element}</div>));
  await wait();
  view = EditorView.findFromDOM(document.querySelector(".cm-editor"));
  view.focus();
}
const sql = (text) => open(<SqlEditor key={++opened} tabId={text} value={text} theme="dark" schema={null} onChange={nothing} onRunStatement={nothing} />);
const json = (text) => open(<JsonEditor key={++opened} label={text} value={text} onChange={nothing} />);
const ddl = (text) => open(<DdlViewer key={++opened} ddlData={{ ddl: text }} loading={false} error={null} theme="dark" onRefresh={nothing} onSwitchToData={nothing} onOpenInConsole={nothing} />);
const at = (anchor, head = anchor) => view.dispatch({ selection: { anchor, head } });
/** The text with its selections in [ ] and its carets as |. */
const see = () => {
  const marks = view.state.selection.ranges.flatMap((r) => (r.empty ? [[r.head, "|"]] : [[r.from, "["], [r.to, "]"]]));
  return marks.reverse().reduce((text, [i, m]) => text.slice(0, i) + m + text.slice(i), view.state.doc.toString());
};
const code = { "/": 191, "?": 191, Insert: 45, Enter: 13, Escape: 27, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, "-": 189, "=": 187, ".": 190 };
function key(name, type = "keydown") {
  const parts = name.split("+");
  const k = parts.pop();
  const event = new KeyboardEvent(type, { key: k, code: "/?".includes(k) ? "Slash" : k, keyCode: code[k] ?? k.toUpperCase().charCodeAt(0), bubbles: true, cancelable: true,
    ctrlKey: parts.includes("Ctrl"), altKey: parts.includes("Alt"), shiftKey: parts.includes("Shift") });
  view.contentDOM.dispatchEvent(event);
  return event.defaultPrevented;
}
const type = (text) => view.dispatch(view.state.replaceSelection(text), { userEvent: "input.type" });
function drag([l0, c0], [l1, c1], mods = "A", button = 0) {
  const point = (line, col) => { const p = view.coordsAtPos(view.state.doc.line(line).from); return { clientX: p.left + col * view.defaultCharacterWidth, clientY: (p.top + p.bottom) / 2 }; };
  const send = (what, to, on) => on.dispatchEvent(new MouseEvent(what, { ...to, bubbles: true, cancelable: true, button, buttons: what === "mouseup" ? 0 : button ? 4 : 1, detail: 1,
    altKey: mods.includes("A"), shiftKey: mods.includes("S"), ctrlKey: mods.includes("C") }));
  send("mousedown", point(l0, c0), view.contentDOM);
  send("mousemove", point(l1, c1), document);
  send("mouseup", point(l1, c1), document);
}
function paste(text) {
  const clipboardData = new DataTransfer();
  clipboardData.setData("text/plain", text);
  view.contentDOM.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
}
(async () => {
  const out = [];
  try { ${body} } catch (e) { out.push(String(e.stack)); }
  await fetch("/", { method: "POST", body: JSON.stringify(out) });
})();
`;

async function run(t, body, platform = "") {
  const { outputFiles } = await esbuild.build({
    stdin: { contents: entry(body), resolveDir: root, loader: "tsx" }, bundle: true, write: false, format: "iife", jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' }, logLevel: "silent",
  });
  const css = fs.readFileSync(path.join(root, "src/theme.css"), "utf8");
  const script = outputFiles[0].text.replaceAll("</script", "<\\/script");
  return JSON.parse(await runPage(t, `<!doctype html><meta charset="utf-8"><style>${css}</style><div id="pane"></div><script>${platform && `Object.defineProperty(navigator, "platform", { value: "${platform}" });`}</script><script>${script}</script>`));
}
const skip = { skip: !hasBrowser && "no browser" };

test("Alt+drag selects a column in every editor; typing goes to all its lines, undo takes it back", skip, async (t) => {
  assert.deepEqual(await run(t, `
    await sql("a1 one\\nb2 two\\nc\\nd4 six");
    drag([1, 3], [4, 6]); out.push(see(), document.querySelectorAll(".cm-cursorLayer .cm-cursor").length);
    type("x"); out.push(see()); key("Ctrl+z"); out.push(see());
    key("Escape"); out.push(see());
    drag([1, 0], [2, 1], "", 1); out.push(see());
    drag([4, 0], [4, 2], "CAS"); out.push(see());
    await json("[1,\\n 2,\\n 3]"); drag([1, 1], [3, 1]); type("0"); out.push(see());
    await ddl("create\\ntable x"); drag([1, 0], [2, 3]); out.push(see());`), [
    "a1 [one]\nb2 [two]\nc\nd4 [six]", 3, "a1 x|\nb2 x|\nc\nd4 x|", "a1 [one]\nb2 [two]\nc\nd4 [six]", "a1 one\nb2 two\nc\nd4 [six]",
    "[a]1 one\n[b]2 two\nc\nd4 six", "[a]1 one\n[b]2 two\nc\n[d4] six",
    "[0|1,\n 0|2,\n 0|3]", "[cre]ate\n[tab]le x",
  ]);
});

test("column selection mode: Shift+arrows, dragging and pasting work on columns until it is turned off", skip, async (t) => {
  assert.deepEqual(await run(t, `
    await sql("abcd\\nx\\nefgh"); at(1);
    const badge = () => Boolean(document.querySelector(".editor-column-badge"));
    key("Shift+Alt+Insert"); out.push(badge());
    for (const k of ["Right", "Right", "Down", "Down"]) key("Shift+Arrow" + k);
    out.push(see()); key("Shift+ArrowLeft"); out.push(see());
    drag([1, 0], [3, 1], ""); out.push(see());
    at(2); paste("1\\n2\\n3\\n4"); out.push(see());
    document.querySelector(".editor-column-badge").click(); out.push(badge());
    drag([1, 0], [2, 1], ""); out.push(view.state.selection.ranges.length);`),
  [true, "a[bc]d\nx\ne[fg]h", "a[b]cd\nx\ne[f]gh", "[a]bcd\n[x]\n[e]fgh", "ab1cd\nx 2\nef3gh\n  4|", false, 1]);
});

test("Alt+J, Alt+Shift+J, Ctrl+Alt+Shift+J, Ctrl twice and Alt+Shift+G add and drop carets", skip, async (t) => {
  assert.deepEqual(await run(t, `
    await sql("id id2\\nid\\nid"); at(1);
    for (const k of ["Alt+j", "Alt+j", "Alt+j", "Alt+Shift+J"]) { key(k); out.push(see()); }
    key("Ctrl+Alt+Shift+J"); out.push(see());
    key("Escape"); at(1); key("Control"); key("Control", "keyup"); key("Ctrl+Control"); key("Ctrl+ArrowDown"); key("Ctrl+ArrowDown"); out.push(see());
    key("Ctrl+ArrowUp"); out.push(see()); key("Control", "keyup"); key("Ctrl+ArrowDown"); out.push(view.state.selection.ranges.length);
    key("Escape"); at(0, 9); key("Alt+Shift+G"); out.push(see());`), [
    "[id] id2\nid\nid", "[id] id2\n[id]\nid", "[id] id2\n[id]\n[id]", "[id] id2\n[id]\nid", "[id] id2\n[id]\n[id]",
    "i|d id2\ni|d\ni|d", "i|d id2\ni|d\nid", 2, "id id2|\nid|\nid",
  ]);
});

test("Ctrl+W grows the selection step by step and Ctrl+Shift+W takes it back", skip, async (t) => {
  assert.deepEqual(await run(t, `
    await sql("select 'big cat' from t where (a = 1)"); at(9);
    for (let i = 0; i < 4; i++) { key("Ctrl+w"); out.push(see()); }
    for (let i = 0; i < 4; i++) key("Ctrl+Shift+W"); out.push(see());
    await json('{"a": {"b": "x y"}}'); at(13);
    for (let i = 0; i < 6; i++) { key("Ctrl+w"); out.push(see()); }
    for (let i = 0; i < 5; i++) key("Ctrl+Shift+W"); out.push(see());`), [
    "select '[big] cat' from t where (a = 1)", "select '[big cat]' from t where (a = 1)", "select ['big cat'] from t where (a = 1)", "[select 'big cat' from t where (a = 1)]",
    "select 'b|ig cat' from t where (a = 1)",
    '{"a": {"b": "[x] y"}}', '{"a": {"b": "[x y]"}}', '{"a": {"b": ["x y"]}}', '{"a": {["b": "x y"]}}', '{"a": [{"b": "x y"}]}', '{["a": {"b": "x y"}]}',
    '{"a": {"b": "[x] y"}}',
  ]);
});

test("IntelliJ's line keys edit the lines, and undo and redo go over them", skip, async (t) => {
  assert.deepEqual(await run(t, `
    const each = async (k, text = "one a\\n  two\\nthree", pos = 9) => { await sql(text + "\\n"); at(pos); key(k); const seen = see().replace(/\\n$/, ""); key("Ctrl+z"); if (view.state.doc.toString() !== text + "\\n") out.push(k + " UNDO"); key("Ctrl+Shift+Z"); if (see().replace("|", "") !== seen.replace("|", "") + "\\n") out.push(k + " REDO"); out.push(k + ": " + seen); };
    for (const k of ["Ctrl+d", "Ctrl+y", "Ctrl+Shift+U", "Ctrl+/", "Ctrl+Shift+?", "Alt+Shift+ArrowUp", "Ctrl+Shift+ArrowDown", "Ctrl+Shift+J", "Shift+Enter", "Ctrl+Alt+Enter"]) await each(k);
    await sql("select (\\n  1\\n)"); key("Ctrl+-"); out.push(document.querySelectorAll(".cm-foldPlaceholder").length); key("Ctrl+="); out.push(document.querySelectorAll(".cm-foldPlaceholder").length);
    key("Ctrl+g"); out.push(Boolean(document.querySelector(".cm-goto-line")));
    await ddl("a\\nb"); key("Ctrl+d"); key("Ctrl+y"); key("Ctrl+/"); out.push(view.state.doc.toString());`), [
    "Ctrl+d: one a\n  two\n  t|wo\nthree", "Ctrl+y: one a\nthr|ee", "Ctrl+Shift+U: one a\n  T|WO\nthree", "Ctrl+/: one a\n  -- two\nthree|",
    "Ctrl+Shift+?: one a\n  /* t|wo */\nthree", "Alt+Shift+ArrowUp:   t|wo\none a\nthree", "Ctrl+Shift+ArrowDown: one a\nthree\n  t|wo",
    "Ctrl+Shift+J: one a\n  two| three", "Shift+Enter: one a\n  two\n  |\nthree", "Ctrl+Alt+Enter: one a\n  |\n  two\nthree",
    1, 0, true, "a\nb",
  ]);
});

test("Ctrl+Alt+Shift+J selects all the same words on Windows too", skip, async (t) => {
  assert.deepEqual(await run(t, `await sql("id id2\\nid"); at(1); key("Ctrl+Alt+Shift+J"); out.push(see());`, "Win32"), ["[id] id2\n[id]"]);
});
