// The view that shows JSON everywhere: public/panels/json-view.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { hasBrowser, runPage } = require("./browser-page.cjs");

const load = name => fs.readFileSync(path.join(__dirname, "../public/panels", name), "utf8");
const source = load("json-view.js");
const ctx = vm.createContext({});
vm.runInContext(source, ctx);
const J = ctx.JsonView;

test("JSON is formatted with its values as they were written, a name written twice included", () => {
  assert.equal(J.pretty('{"id":9007199254740993,"z":1.50,"e":1.0e400,"s":"a\\"{,","l":[],"o":{},"id":[null,true]}'),
    '{\n  "id": 9007199254740993,\n  "z": 1.50,\n  "e": 1.0e400,\n  "s": "a\\"{,",\n  "l": [],\n  "o": {},\n  "id": [\n    null,\n    true\n  ]\n}');
  assert.equal(J.pretty('{"__proto__":{"a:b":"x:\\":y"}}'), '{\n  "__proto__": {\n    "a:b": "x:\\":y"\n  }\n}');
});

test("only an object or a list is a tree, and nothing that is too deep", () => {
  for (const text of ["", "12", '"a"', "null", "{a:1}", '{"a":1', "[1] x"]) assert.equal(J.pretty(text), null, text);
  assert.equal(J.pretty("[".repeat(5000) + "]".repeat(5000)), null);
  assert.equal(J.is('[{"a":1}]'), true);
  assert.equal(J.is("{not json}"), false);
});

test("text is colored by what it is, also where it is cut off", () => {
  const parts = text => JSON.parse(JSON.stringify(J.parts(text))).filter(([kind]) => kind);
  assert.deepEqual(parts('{"a" : "b: 1", "n":-1.5e3,"t":true,"x":null}'),
    [["key", '"a"'], ["str", '"b: 1"'], ["key", '"n"'], ["num", "-1.5e3"], ["key", '"t"'], ["word", "true"], ["key", '"x"'], ["word", "null"]]);
  assert.deepEqual(parts('{"a":"cut of'), [["key", '"a"'], ["str", '"cut of']]);
  const text = 'at 12:30 {"a":[1,"\\\\"]} end';
  assert.equal(J.parts(text).map(([, s]) => s).join(""), text);
});

test("the Kafka and NATS pages have every text of it in Turkish", () => {
  const texts = source.split("\n").filter(line => line.includes("say(")).flatMap(line => [...line.matchAll(/"((?:[A-Z]|… |\{0\} )[^"]*)"/g)].map(m => m[1]));
  assert.ok(texts.length >= 15, texts.join());
  for (const file of ["kafka/extras.js", "nats/tr.js"]) for (const s of texts) assert.ok(load(file).includes(JSON.stringify(s) + ":"), `${file}: ${s}`);
});

test("the tree in a browser: depths, opening, copying", {skip: !hasBrowser}, async t => {
  const page = `<!DOCTYPE html><html data-theme="dark"><meta charset="utf-8"><style>${load("json-view.css")}</style><div id="host"></div><pre id="no">not json</pre><pre id="yes">[1]</pre><script>${source}
    const expect=(ok,what)=>{if(!ok)throw Error(what);}, wait=()=>new Promise(r=>setTimeout(r,20));
    (async()=>{
      let copied="";
      JsonView.settings.copy=async x=>{copied=x;};
      const text='{"id":9007199254740993,"user":{"name":"A \\\\"b\\\\"","tags":["x","y"]},"none":{}}';
      const v=JsonView.create(text), $=q=>v.querySelector(q), rows=()=>[...v.querySelectorAll(".jv-row")].map(r=>r.textContent);
      host.append(v);
      const level=n=>[...v.querySelectorAll(".jv-level")].find(b=>b.textContent===n);
      const lines=JsonView.pretty(text).split("\\n");
      expect(rows().join("\\n")===lines.join("\\n"),"opens whole, as formatted text: "+rows().join("|"));
      level("1").click();
      expect(rows().length===5&&rows()[2].includes("…")&&level("1").getAttribute("aria-pressed")==="true","depth 1: "+rows().join("|"));
      v.querySelectorAll(".jv-toggle")[1].click();
      expect(rows().length===8&&rows()[4].includes("tags"),"one part opened: "+rows().join("|"));
      v.querySelectorAll(".jv-branch")[1].click();
      expect(rows().length===5,"closed by its line");
      level("All").click();
      expect(rows().length===lines.length,"all");
      $(".jv-copy-all").click();
      expect(copied===JsonView.pretty(text),"copies the whole");
      const point=i=>{v.querySelectorAll(".jv-row")[i].dispatchEvent(new MouseEvent("mouseover",{bubbles:true}));$(".jv-copy").click();};
      point(1);expect(copied==="9007199254740993","copies a number: "+copied);
      point(3);expect(copied==='A "b"',"copies a text without its quotes: "+copied);
      point(4);expect(copied==='[\\n  "x",\\n  "y"\\n]',"copies a part: "+copied);
      await wait();
      expect($(".jv-copy").classList.contains("done"),"says it copied");
      expect(rows().length===lines.length,"copying closes nothing");

      const big=JsonView.create(JSON.stringify(Array.from({length:3000},(_,i)=>({i,l:[i,i]}))));
      host.replaceChildren(big);
      const count=()=>big.querySelectorAll(".jv-row").length;
      expect(count()<=310,"a long one opens in part: "+count());
      const more=()=>[...big.querySelectorAll(".jv-more")].at(-1);
      expect(more().textContent.includes("2800"),"says what is left: "+more().textContent);
      more().click();
      expect(more().textContent.includes("2600")&&count()>=400,"shows more");
      const start=performance.now();
      [...big.querySelectorAll(".jv-level")].at(-1).click();
      expect(count()<4300&&performance.now()-start<3000,"everything, up to a limit");

      expect(!JsonView.upgrade(no)&&no.isConnected,"other text stays");
      const pre=yes;expect(JsonView.upgrade(pre)&&!pre.isConnected&&document.querySelector("body > .jv"),"a pre with JSON becomes a tree");
      return "ok";
    })().catch(e=>String(e.stack||e)).then(body=>fetch("/",{method:"POST",body}));
  </script>`;
  assert.equal(await runPage(t, page), "ok");
});
