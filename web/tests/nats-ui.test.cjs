const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { hasBrowser, runPage } = require("./browser-page.cjs");

test("the NATS screen in a browser: navigation, permissions and exact preview", {skip: !hasBrowser}, async t => {
  const load = name => fs.readFileSync(path.join(__dirname,"../public/panels/nats",name),"utf8");
  const page = `<!DOCTYPE html><meta charset="utf-8"><style>${load("nats.css")}</style>
    <main id="main"><div class="scroll"><div class="nats-panel"><section class="ns-workbench"></section></div></div></main><script>
    const $ = q=>document.querySelector(q), __ = (x,...a)=>x.replace(/\\{(\\d)\\}/g,(m,i)=>a[i]), esc = x=>String(x).replaceAll("<","&lt;"), loadingNote=()=>"Loading", told=[], tellPage=t=>told.push(t);
    ${load("../json-view.js")}
    const calls=[];
    let closed=false;
    const bridge={
      NATSOpen:async write=>(calls.push({op:"open",write}),{id:"1",address:"127.0.0.1:4222",write:!!write,serverID:"TEST",name:"a",version:"2",account:"A"}),
      NATSDisconnect:async()=>closed=true,
      NATSText:async(id,ref)=>{if(id+ref!=="1r1")throw "changed";return '{"data":"'+"x".repeat(200000)+'END"}';},
      NATSSave:async(id,ref)=>{calls.push({op:"save",id,ref});return true;},
      NATSRun:async(id,c)=>{
        calls.push(c);
        if(window.answer)return window.answer(c);
        if(window.holdRun)return new Promise(resolve=>window.holdRun.push(resolve));
        if(c.op==="streams")return {inventory:{status:"ok",streams:[{name:"orders",first:"9007199254740993"}]}};
        if(c.op==="identity")return {text:'{"data":"'+"x".repeat(65527),total:200014,ref:"r1",save:true};
        if(c.op==="message")throw Error("missing");
        if(["deleteStream","purgeKey"].includes(c.op))throw Error("backup-required");
        if(c.op==="browse")return {text:"{}",rows:[{seq:"9007199254740993",subject:"<i>a</i>",time:"2026-12-22T16:02:11.4Z",body:"<b>x</b>",size:"8"},{seq:"5",subject:"b",time:"",body:"",size:"2",binary:true},{seq:"6",subject:"c",time:"",body:'{"id":1}',size:"8"}]};
        if(c.op==="publish")return {text:"<b>preview</b>",challenge:"confirm"};
        return {text:'{"done":true}'};
      }
    };
    const api=()=>bridge;
    ${load("nats.js")}
    ${load("workspace.js")}
    </script><script>
    async function check() {
      const wait=()=>new Promise(resolve=>setTimeout(resolve,5));
      function expect(ok,label){ if(!ok)throw Error(label); }
      const enter=async write=>{natsWorkspace($(".ns-workbench"),write);await wait();};
      // What cannot be connected to is told, with the ways on.
      const works=bridge.NATSOpen;
      bridge.NATSOpen=async()=>{throw Error("auth");};
      await enter();
      expect($("[role=alert]").textContent.includes("requires credentials"),"refused login");
      $("[data-ns-settings]").click();
      expect(told.at(-1)==="nats-reopen","settings");
      bridge.NATSOpen=works;
      $("[data-ns-again]").click();await wait();
      expect(calls.at(-2).op==="open"&&calls.at(-2).write===false,"connected again with changes");
      expect($(".ns-bar .pill").textContent==="Read only","mode");
      // The label alone tells the mode: the tabs look the same and stay where they are.
      const tabsLook=()=>{const tabs=$(".ns-tabs"),{borderBottom,boxShadow}=getComputedStyle(tabs);return [borderBottom,boxShadow,tabs.offsetHeight].join(" | ");};
      const readOnlyTabs=tabsLook();
      $("[data-ns-write]").click();await wait();
      expect(calls.at(-2).write===true&&!$("[data-ns-write]")&&$(".ns-bar .pill").textContent==="Changes allowed","allow changes");
      expect(tabsLook()===readOnlyTabs,"tabs change with the mode: "+readOnlyTabs+" -> "+tabsLook());
      expect($(".ns-feedback").innerText.includes("9007199254740993"),"precision");
      $("[data-ns-stream]").click();await wait();
      expect(calls.at(-1).stream==="orders","stream");
      expect(calls.at(-1).op==="browse"&&$(".ns-title strong").textContent==="orders"&&$("[data-ns-object].on").dataset.nsObject==="orders","its messages, at once");
      const root=$(".ns-workbench"), shown=()=>[...document.querySelectorAll("[data-ns-op]")].filter(b=>!b.closest("[hidden]"));
      const offers=new Set();
      const note=()=>{for(const b of shown())offers.add(b.dataset.nsOp);};
      const guards=box=>{
        // Destructive operations sit together at the end of their group, set apart.
        let risky=false;
        for(const e of box.children){
          if(e.matches(".ns-label")){risky=false;continue;}
          const risk=nsDanger.has(e.dataset.nsOp);
          expect(risk||!risky,"harmless after destructive: "+e.dataset.nsOp);
          expect(e.classList.contains("ns-guard")===(risk&&!risky&&!e.previousElementSibling.matches(".ns-label")),"guard: "+e.dataset.nsOp);
          risky=risk;
        }
      };
      // Every operation has its place: beside the stream or bucket it is for, or under Messaging or Server.
      for(const name of ["orders","KV_cfg","OBJ_files"]){
        root.model.choose(name);await wait();
        note();guards($(".ns-pop"));
        $('[data-ns-op="consumers"]').click();await wait();
        note();guards($(".ns-pop"));
      }
      $("[data-ns-all]").click();await wait();
      note();
      for(const area of ["messaging","server"]){$('[data-ns-area="'+area+'"]').click();await wait();note();}
      const missing=nsCatalog().flatMap(([,ops])=>ops.map(o=>o[0])).filter(id=>id!=="streams"&&!offers.has(id));
      expect(!missing.length,"no way to: "+missing);
      for(const id of offers){
        root.model.show(id);
        expect($(".ns-op h2"),"selection");
      }
      $('[data-ns-area="data"]').click();await wait();
      // The list on the left: sections, filter.
      const find=$(".ns-list-find");
      find.value="zzz";find.oninput({target:find});
      expect(!$("[data-ns-object]")&&$(".ns-none"),"filter");
      find.value="";find.oninput({target:find});
      expect($("[data-ns-object]").dataset.nsObject==="orders","filter emptied");
      $("[data-ns-object]").click();await wait();
      // The newest come with the last one on top; from a sequence on, in the order of the stream. An answer
      // that stops short of the last message is not turned round.
      root.model.about.orders.last="30";
      const seqs=()=>[...document.querySelectorAll(".ns-seq")].map(e=>e.textContent).join(),some=next=>()=>({at:"2026-12-22T16:02:11Z",text:"{}",next,rows:["11","30"].map(seq=>({seq,subject:"a",time:"",body:"x",size:"1"}))});
      const quick=async text=>{[...document.querySelectorAll(".ns-act .ns-links button")].find(b=>b.textContent===text).click();await wait();};
      const usual=window.answer;
      window.answer=some("31");$("[data-ns-object]").click();await wait();
      expect(calls.at(-1).sequence==="11"&&seqs()==="30,11","newest on top: "+calls.at(-1).sequence+" "+seqs());
      expect($(".ns-title .ns-read")&&!$(".ns-feedback .ns-read"),"the read time stands beside the name");
      await quick("Oldest");expect(calls.at(-1).sequence==="1"&&seqs()==="11,30","oldest first: "+seqs());
      window.answer=some("20");await quick("Newest");expect(seqs()==="11,30","cut answer turned round");
      window.answer=usual;delete root.model.about.orders.last;
      // Records are readable lines, still text and still exact.
      const go=async(id,set)=>{
        root.model.show(id);
        for(const k in set){
          const box=$(".ns-op form").elements[k];
          if(box.tagName==="SELECT"&&![...box.options].some(o=>o.value===set[k])){box.selectedIndex=box.options.length-1;box.dispatchEvent(new Event("change",{bubbles:true}));}
          $(".ns-op form").elements[k].value=set[k];
        }
        $(".ns-op form").requestSubmit();await wait();
      };
      await go("browse",{});
      expect(calls.at(-1).stream==="orders","stream carried over");
      expect($(".ns-seq").textContent==="9007199254740993"&&!$(".ns-feedback i,.ns-feedback b")&&$(".ns-feedback").textContent.includes("Binary"),"rows");
      const json=$(".ns-msgs .ns-msg:last-child");
      expect(json.querySelector(".ns-peek .jv-key").textContent==='"id"'&&!json.querySelector(".jv-row"),"JSON on its line is colored, and no tree before it opens");
      json.open=true;await wait();
      expect(json.querySelectorAll(".ns-body-view .jv-row").length===3&&!json.querySelector(".ns-body-view > pre"),"JSON opens as a tree");
      $(".ns-op form").elements.sequence.value="7";$(".ns-op form").oninput();
      expect($(".ns-feedback").classList.contains("ns-stale"),"older answer looks current");
      $("[data-ns-message]").click();await wait();
      expect(calls.at(-1).op==="message"&&calls.at(-1).sequence==="9007199254740993","open message");
      expect($(".ns-feedback [role=alert]").textContent.includes("not found"),"wrapped error");
      await go("deleteStream",{});
      expect($(".ns-feedback button").textContent==="Take a snapshot","way out of a missing backup");
      // The shortcut goes to the bucket at hand, not to a stream read earlier.
      await go("purgeKey",{bucket:"cfg",key:"k",revision:"1"});
      $(".ns-feedback button").click();await wait();
      expect(calls.at(-1).op==="snapshot"&&calls.at(-1).stream==="KV_cfg","snapshot of another stream: "+calls.at(-1).stream);
      // A number left from reading is no default for a deletion.
      root.model.show("deleteMessage");
      expect($(".ns-op form").elements.sequence.value==="","sequence offered for deletion");
      // What the panel says about an answer has to be true for that answer.
      const says=text=>$(".ns-feedback").textContent.includes(text);
      const formOf=id=>{root.model.show(id);return $(".ns-op form").elements;};
      window.answer=c=>({text:"{}",next:"21",rows:[{seq:"500",subject:"a",time:"",body:"x",size:"1"}]});
      await go("browse",{stream:"orders",sequence:"500",filter:"a.b"});
      expect(formOf("history").sequence.value==="1","history starts late, older revisions silently missing");
      expect(formOf("subjects").filter.value==="","filter of another reading kept");
      await go("browse",{stream:"orders",sequence:"500",filter:"a.b"});
      const g=$(".ns-op form");g.elements.stream.value="other";g.elements.filter.value="";g.oninput();
      [...document.querySelectorAll(".ns-feedback > button")].find(b=>b.textContent.includes("21")).click();await wait();
      expect(calls.at(-1).stream==="orders"&&calls.at(-1).subject==="a.b"&&calls.at(-1).sequence==="21","continued another stream: "+JSON.stringify(calls.at(-1)));
      window.answer=()=>({text:"{}"});
      await go("keys",{bucket:"cfg",offset:"5000"});
      expect(!says("is empty")&&says("Nothing more"),"full bucket called empty");
      await go("keys",{bucket:"cfg",offset:"0"});
      expect(says("is empty"),"empty bucket");
      await go("consumers",{stream:"orders",offset:"9"});
      expect(!says("has no consumers"),"consumers denied");
      window.answer=()=>({text:"{}",facts:[{key:"config.subjects",value:"a",cut:true}],rows:[
        {seq:"1",subject:"a",time:"",operation:"UNKNOWN",body:"",size:"0",headers:"K: v",headerNote:"cut"},
        {seq:"2",subject:"a",time:"",operation:"DEL",body:"",size:"0",headerNote:"binary"}]});
      await go("history",{bucket:"cfg",key:"k",sequence:"1"});
      const [unknown,del]=document.querySelectorAll(".ns-msg");
      expect(!unknown.textContent.includes("Deleted")&&unknown.textContent.includes("Empty content"),"unknown called deleted");
      expect(del.textContent.includes("Deleted"),"deletion");
      expect(unknown.textContent.includes("Only the beginning of the headers")&&del.textContent.includes("headers are not text"),"headers left out silently");
      expect($(".ns-facts").textContent.includes("see the raw answer"),"value cut silently");
      // Success is worded as far as it is proven.
      const commit=async(id,set,done)=>{
        window.answer=c=>c.op==="commit"?done:{text:"{}",challenge:"confirm"};
        await go(id,set);
        const plan=$("[data-ns-plan]").textContent, i=$("[data-ns-plan] input");i.value="confirm";i.oninput();i.form.requestSubmit();await wait();
        return plan;
      };
      const plan=await commit("send",{stream:"orders",subject:"a",last:"1",payload:""},{text:"{}",facts:[{key:"duplicate",value:"true"}]});
      expect(plan.includes("Empty content"),"empty content not told before sending");
      expect(says("Nothing new was stored")&&!says("confirmed the change"),"duplicate called a change");
      await commit("streamLeader",{stream:"orders"},{text:"{}"});
      expect(says("election")&&!says("confirmed the change"),"election called done");
      await commit("deleteStream",{stream:"orders"},{text:"{}"});
      expect(says("confirmed the change"),"verified change");
      // What only adds something new takes one click, and is then there to choose.
      const make=async(id,set)=>{
        window.answer=c=>c.op==="commit"?{text:"{}"}:{text:"{}",challenge:"make it"};
        await go(id,set);
        expect(!$("[data-ns-plan] input")&&!$("[data-ns-plan] [type=submit]").disabled,"a code to type for "+id);
        $("[data-ns-plan] [type=submit]").click();await wait();
        expect(calls.at(-1).op==="commit"&&calls.at(-1).name==="make it","not made: "+id);
      };
      const offered=(id,k)=>{const e=formOf(id)[k];return e.tagName==="SELECT"?[...e.options].map(o=>o.value).filter(Boolean).join():e.tagName;};
      expect(offered("stream","stream")==="INPUT","the last stream was deleted: "+offered("stream","stream"));
      await make("createStream",{stream:"invoices",json:"{}"});
      await make("createKV",{bucket:"settings",history:"5"});
      await make("createBucket",{bucket:"photos"});
      expect(offered("purge","stream")==="KV_settings,OBJ_photos,invoices","streams: "+offered("purge","stream"));
      expect(offered("keys","bucket").endsWith("settings")&&offered("objects","bucket").endsWith("photos"),"buckets");
      expect(offered("createStream","stream")==="INPUT"&&offered("createKV","bucket")==="INPUT","a new name is typed");
      // A name that is not listed can be typed all the same.
      const buckets=formOf("keys").bucket;
      buckets.selectedIndex=buckets.options.length-1;buckets.dispatchEvent(new Event("change",{bubbles:true}));
      expect($(".ns-op form").elements.bucket.tagName==="INPUT","no way to type a name");
      // A name an input cannot hold still names the same object, until edited.
      window.answer=c=>c.op==="objects"?{text:"{}",items:["a\\nb","ab"]}:c.op==="deleteObject"?{text:"{}",challenge:"confirm"}:{text:"{}"};
      await go("objects",{bucket:"files"});
      $(".ns-items button").click();await wait();
      expect(calls.at(-1).op==="object"&&calls.at(-1).name==="a\\nb","opened another object: "+JSON.stringify(calls.at(-1).name));
      expect($(".ns-op form").elements.object.value==="a⏎b","line break hidden in the field");
      await go("deleteObject",{});
      expect(calls.at(-1).name==="a\\nb"&&$("[data-ns-plan]").textContent.includes("a⏎b"),"deletes another object: "+JSON.stringify(calls.at(-1).name));
      const name=$(".ns-op form").elements.object;name.value="ab";name.dispatchEvent(new Event("input",{bubbles:true}));
      $(".ns-op form").requestSubmit();await wait();
      expect(calls.at(-1).name==="ab","edited name ignored");
      // The plan tells the size and the line endings that will be sent.
      window.answer=()=>({text:"{}",challenge:"confirm"});
      await go("publish",{subject:"a",payload:"ş\\r\\nb"});
      expect(calls.at(-1).body==="ş\\nb"&&$("[data-ns-plan]").textContent.includes("4 B")&&says("line breaks are sent as LF"),"line endings changed silently");
      await go("publish",{subject:"a",payload:"ab"});
      expect($("[data-ns-plan]").textContent.includes("2 B")&&!says("line breaks"),"needless note");
      window.answer=null;
      // A large answer is cut for display only, and says so.
      $('[data-ns-area="server"]').click();await wait();
      $('[data-ns-op="identity"]').click();await wait();
      expect($(".ns-raw pre").textContent.length===65536&&$(".ns-cut").textContent.includes("200014"),"silent or missing cut");
      $("[data-ns-save-body]").click();await wait();
      expect(calls.at(-1).op==="save"&&calls.at(-1).ref==="r1","save by reference");
      $(".ns-cut button").click();await wait();
      expect($(".ns-raw .jv .jv-more")&&!$(".ns-cut"),"show all, as a tree");
      $(".ns-raw .jv .jv-more").click();
      expect($(".ns-raw .jv-str").textContent.endsWith('END"'),"the whole of a long value");
      $('[data-ns-area="messaging"]').click();
      $('[data-ns-op="publish"]').click();
      const op=$(".ns-op form");
      op.elements.subject.value="test";
      op.elements.payload.value="data";
      op.requestSubmit();await wait();
      expect(calls.at(-1).body==="data" && !$(".ns-feedback b"),"escaped preview");
      const input=$(".ns-feedback input");input.value="confirm";input.oninput();input.form.requestSubmit();
      await wait();
      expect(calls.at(-1).op==="commit","commit");
      expect($(".ns-done").textContent.includes("not confirmed"),"core publish is no proof of delivery");
      op.requestSubmit();await wait();
      expect($("[data-ns-plan]"),"second plan");
      op.elements.payload.value="other";op.oninput();
      expect(!$("[data-ns-plan]"),"plan for other data stays");
      op.requestSubmit();await wait();
      const now=Date.now;Date.now=()=>now()+91000;
      await new Promise(r=>setTimeout(r,1100));
      expect($("[data-ns-plan] input").disabled&&$("[data-ns-left]").textContent.includes("Expired"),"expired plan");
      Date.now=now;
      $("[data-ns-close]").click();await wait();
      expect(closed&&told.at(-1)==="nats-closed","close");
      // A, then A again. The first one answers last.
      window.holdRun=[];
      await enter();
      await enter();
      expect(window.holdRun.length===2,"two reads");
      const list=name=>({at:"t",inventory:{status:"ok",streams:[{name}]}});
      window.holdRun[1](list("fresh"));await wait();
      window.holdRun[0](list("stale"));await wait();
      expect($(".ns-feedback").innerText.includes("fresh")&&!$("#main").innerText.includes("stale"),"late answer of the first");
      window.holdRun=null;
      // Long names wrap or shorten. At the smallest window nothing leaves the panel.
      const long="N".repeat(240), big="18446744073709551615", main=$("#main");
      main.style.cssText="width:712px;overflow:hidden";
      const fits=name=>{
        const edge=main.getBoundingClientRect().right+1;
        for(const e of main.querySelectorAll(".nats-panel *")){
          if(!e.offsetParent||e.closest(".nats-result"))continue;
          expect(e.getBoundingClientRect().right<=edge,name+" overflows: "+e.tagName+"."+e.className);
        }
      };
      // Everyday names and counts show every column without scrolling sideways.
      const row=name=>({name,messages:"104120",bytes:"746586112",first:"1401",last:"1104120",consumers:"3"});
      bridge.NATSOpen=async()=>({id:"1",address:"127.0.0.1:4222",account:"A",name:"n",version:"2",serverID:"S",write:false});
      bridge.NATSRun=async()=>({at:"2026-12-22T16:02:11Z",inventory:{status:"ok",streams:["NOTIFICATIONS","OBJ_invoices"].map(row)}});
      // The width the smallest window leaves, just wide enough for two columns.
      main.style.width="764px";
      await enter();
      expect(getComputedStyle($(".ns-split")).gridTemplateColumns.split(" ").length===2,"two columns");
      const table=$(".ns-feedback .nats-result");
      // Turkish headings are the longest.
      ["Akış","Mesajlar","Boyut","İlk sıra numarası","Son sıra numarası","Tüketiciler"].forEach((t,i)=>table.querySelectorAll("th")[i].textContent=t);
      expect(table.querySelector("tbody")&&table.scrollWidth<=table.clientWidth,"columns cut: "+table.scrollWidth+">"+table.clientWidth);
      for(const th of table.querySelectorAll("th"))for(const w of th.textContent.split(" ")){
        const r=document.createRange(),at=th.firstChild.data.indexOf(w);
        r.setStart(th.firstChild,at);r.setEnd(th.firstChild,at+w.length);
        expect(r.getClientRects().length===1,"word broken: "+w);
      }
      // The read time shares the line of the count or the filter, never the line of a message.
      const many=[...Array(11)].map((_,i)=>row("S"+i));
      for(const [name,inventory] of Object.entries({
        empty:{status:"ok",streams:[]},incomplete:{status:"incomplete",streams:[]},
        one:{status:"ok",streams:[row("ONE")]},filter:{status:"ok",streams:many},
      }))for(const width of ["764px","1000px"]){
        main.style.width=width;
        bridge.NATSRun=async()=>({at:"2026-12-22T16:02:11Z",inventory});
        await enter();
        const time=$(".ns-read .ns-dim").getBoundingClientRect(),text=document.createRange();
        const first=$(".nats-result").firstElementChild;
        expect(first.matches({empty:"p",incomplete:".error",one:".ns-count",filter:".ns-find"}[name]),name+" shows "+first.outerHTML);
        // An input has no text to measure, a count is a short part of its line.
        text.selectNodeContents(first.querySelector("span")||first);
        for(const r of first.matches("input")?[first.getBoundingClientRect()]:text.getClientRects())
          expect(r.right<=time.left||r.left>=time.right||r.bottom<=time.top||r.top>=time.bottom,name+" at "+width+" runs into the read time");
        expect(["one","filter"].includes(name)===first.getBoundingClientRect().top<time.bottom,name+" at "+width+" is on the wrong line");
      }
      main.style.width="764px";
      // Details open over the page. The strip that stays in sight keeps its height.
      const strip=$(".ns-top").offsetHeight, about=$(".ns-about");
      about.open=true;
      expect($(".ns-top").offsetHeight===strip&&about.querySelector("dl").offsetHeight>0,"details push the page down");
      $(".ns-op h2").click();
      expect(!about.open,"details stay over the page");
      // On a wide screen a field and its button stay together.
      main.style.width="3400px";
      expect($(".ns-work").offsetWidth<=1400,"spread over a wide screen: "+$(".ns-work").offsetWidth);
      main.style.width="712px";
      bridge.NATSOpen=async()=>({id:"1",address:long+":4222",account:long,name:long,version:"2",serverID:long,write:true});
      bridge.NATSRun=async(id,c)=>({at:"2026-12-22T16:02:11Z",text:long,items:[long],facts:[{key:"config.subjects",value:long}],challenge:c.op==="deleteStream"?long:"",
        rows:[{seq:big,subject:long,time:"2026-12-22T16:02:11Z",operation:"PURGE",body:long,headers:long,size:big}]});
      await enter();
      $(".ns-about").open=true;
      expect(getComputedStyle($(".ns-top")).position==="sticky"&&$(".ns-top").classList.contains("ns-armed"),"target and mode stay in sight");
      for(const id of ["browse","message","deleteStream"]){
        await go(id,id==="deleteStream"?{stream:long}:{stream:long,sequence:"1"});
        document.querySelectorAll(".ns-feedback details").forEach(d=>d.open=true);
        fits(id);
      }
      // A deletion that was undone, and one whose undoing failed.
      for(const code of ["kept","held"]){
        bridge.NATSRun=async(id,c)=>{
          if(c.op==="commit")throw Error(code);
          return {at:"2026-12-22T16:02:11Z",text:'{"config":{"subjects":["orders.>"]}}',challenge:c.op==="deleteStream"?"code":""};
        };
        await go("deleteStream",{stream:"orders"});
        const answer=$("[data-ns-plan] input");
        answer.value="code";answer.oninput();
        $("[data-ns-plan]").requestSubmit();await wait();
        expect($(".ns-feedback [role=alert]").textContent.startsWith("Not deleted"),code+" says nothing was deleted");
        expect(!!$("[data-ns-before]")===(code==="held"),code+" shows the config to put back");
        if(code==="held")expect($("[data-ns-before]").textContent.includes("orders.>"),"the subjects to put back");
      }
      // Without the system account the server tab says so, not that JetStream is missing.
      bridge.NATSRun=async()=>{throw Error("unavailable");};
      await go("VARZ",{});
      expect($(".ns-feedback").textContent.includes("system account"),"server report without the system account");
      await go("account",{});
      expect($(".ns-feedback").textContent.includes("No JetStream responder"),"JetStream not there");
      return "STUDIO_OK";
    }
    check().catch(e=>"STUDIO_ERROR "+e.stack).then(text=>fetch("/",{method:"POST",body:text}));
    </script>`;
  assert.equal(await runPage(t, page), "STUDIO_OK");
});
