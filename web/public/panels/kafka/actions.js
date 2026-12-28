"use strict";
let monitorTimer, lagTimer, monitorEpoch=0, lagEpoch=0, lastRate, samples=[], lags=[], lastGroup="", filterEpoch=0;
// Run once the reader is idle. Waiting must reschedule: a skipped turn would
// otherwise leave old numbers on screen that look live.
function whenIdle(ms,alive,busy,keep,run){
  keep(setTimeout(()=>{
    if(!alive())return;
    if(busy())whenIdle(ms,alive,busy,keep,run);else run();
  },ms));
}
function resetMonitor(){
  clearTimeout(monitorTimer);clearTimeout(lagTimer);monitorEpoch++;lagEpoch++;lastRate=null;samples=[];lags=[];lastGroup="";
  $("history").replaceChildren();$("storage").textContent="";$("rate").replaceChildren();
}
function cancelSearch(){
  scan?.abort();scan=null;$("cancelScan").disabled=true;
  currentFilter=null;filterEpoch++;
}
function filterSpec(){return {mode:$("match").value,query:$("query").value};}
async function applyFilter(f){
  const epoch=++filterEpoch, rows=Array.from($("records").children);
  try {
    const hits=await matchBatch(rows.map(el=>el.record),f);
    if(epoch!==filterEpoch)return;
    currentFilter=f;
    rows.forEach((el,i)=>el.excluded=!hits[i]);filterRows();
    if(!following)notice(T("Filter applied")+" · "+visibleRows().length+"/"+rows.length);
  }catch(e){if(epoch===filterEpoch)notice(e.message,true);}
}
function dateMS(){
  const ms=new Date($("date").value).getTime();
  if(!Number.isFinite(ms)||ms<0)throw Error(turkish?"Tarih ve saat seç":"Select a date and time");
  return String(ms);
}
async function scanAll(){
  clearRecords();request?.abort();request=null;
  const ctrl=scan=new AbortController(), t=selected, f=filterSpec(), signal=ctrl.signal;
  $("cancelScan").disabled=false;
  $("table").classList.toggle("all",true);$("table").hidden=false;
  let checked=0, found=0, completed=0, bytes=0, next=0;const unread=[];
  const progress=()=> (turkish?"Taranan kayıt":"Scanned")+" "+checked+", "+(turkish?"eşleşme":"matches")+" "+found+", partition "+completed+"/"+t.Partitions.length;
  const append=el=>{
    bytes+=el.payloadSize;
    if(bytes>12*1024*1024||found>=500)throw Error(turkish?"Sonuç sınırı, aramayı daraltın":"Result limit reached. Narrow the search.");
    insertSorted(el);found++;
  };
  try {
    const starts=$("date").value?await apiGet(topicPath(t,"time",{ms:dateMS()}),signal):null;
    const ends=await apiGet(topicPath(t,"end"),signal);
    if(Object.keys(ends).some(p=>!t.Partitions.some(x=>x.Partition===Number(p))))throw Error(T("This topic has new partitions. Refresh the cluster."));
    async function run(){
      while(next<t.Partitions.length){
        const p=t.Partitions[next++].Partition;
        let at=starts?starts[p]:"first";
        // One without a leader must not hide what the others hold; the scan then ends as incomplete.
        if(ends[p]==null || at==null){unread.push(p);continue;}
        while(at==="first"||BigInt(at)<BigInt(ends[p])){
          const path="records?"+new URLSearchParams({id:t.ID,cluster,topic:t.Name,partition:p,offset:at,schema:$("schema").checked?"1":"0"});
          const page=await apiGet(path,signal);
          if(at!=="first"&&BigInt(page.Next)<=BigInt(at)&&page.Next!==page.End)throw Error("Cursor stalled");
          const batch=page.Records.filter(r=>BigInt(r.Offset)<BigInt(ends[p]));
          const hits=await matchBatch(batch,f);
          if(signal.aborted)return;
          for(let i=0;i<batch.length;i++)if(hits[i])append(showRecord({...batch[i],Partition:p}));
          checked+=batch.length;if(found)fitColumns();notice(progress());
          at=page.Next;
          if(at===page.End){
            if(BigInt(at)<BigInt(ends[p]))throw Error("Uncommitted range or changed partition");
            break;
          }
        }
        completed++;
      }
    }
    await Promise.all([run(),run()]);
    if(unread.length)throw Error(T("Partitions that cannot be read")+": "+unread.sort((a,b)=>a-b).join(", "));
    if(!signal.aborted)notice(T("End of scan")+" · "+progress());
  }catch(e){
    if(scan===ctrl){ctrl.abort();notice((turkish?"Eksik tarama":"Incomplete scan")+" · "+progress()+" · "+e.message,true);}
  }finally{
    if(scan===ctrl){scan=null;$("cancelScan").disabled=true;$("table").hidden=!found;}
  }
}
// The last values of one measure as a line; the pointer reads any of them.
function plot(host,title,points) {
  const ns="http://www.w3.org/2000/svg",svg=document.createElementNS(ns,"svg"),line=document.createElementNS(ns,"polyline");
  const peak=Math.max(1,...points.map(p=>p.value)),now=node("span",""),tip=node("span",""),head=node("div",""),chart=node("div","");
  chart.className="chart";now.className="now";tip.className="tip";
  const last=points.at(-1);
  const show=p=>{now.textContent=p.label;tip.textContent=" "+title+(p===last?"":", "+new Date(p.at).toLocaleTimeString());};
  show(last);
  head.append(now,tip);chart.append(head);
  if(points.length>1){
    svg.setAttribute("viewBox","0 0 "+(points.length-1)+" 100");svg.setAttribute("preserveAspectRatio","none");svg.setAttribute("aria-hidden","true");
    line.setAttribute("points",points.map((p,i)=>i+","+(98-94*p.value/peak)).join(" "));
    svg.append(line);chart.append(svg);
    svg.onpointermove=e=>{const box=svg.getBoundingClientRect();show(points[Math.max(0,Math.min(points.length-1,Math.round((points.length-1)*(e.clientX-box.left)/box.width)))]);};
    svg.onpointerleave=()=>show(last);
  }
  host.replaceChildren(chart);
}
function trackLag(name,rows){
  clearTimeout(lagTimer);const epoch=++lagEpoch;
  if(name!==lastGroup){lags=[];lastGroup=name;}
  if(rows.length&&rows.every(r=>r.Lag!=="")){
    const sum=rows.reduce((n,r)=>n+BigInt(r.Lag),0n);
    lags.push({value:Number(sum),label:String(sum),at:Date.now()});lags=lags.slice(-60);
    plot($("history"),T("Total lag").toLowerCase(),lags);
  }else{
    const missing=rows.filter(r=>r.Lag==="").length;lags=[];
    $("history").replaceChildren(...missing?[node("p",T("Total lag is not known. Partitions without a usable commit")+": "+missing)]:[]);
  }
  apiGet("members?"+new URLSearchParams({group:name})).then(({State:state,Members:members})=>{
    if(epoch!==lagEpoch)return;
    const box=node("div","");
    box.append(node("h3",T("Members")+(state?" ("+state+")":"")),members.length?grid([["Client"],["Host"],["Assigned"]],members.map(m=>{
      const client=node("span",m.Client);client.title=m.ID;
      return [client,m.Host,(m.Assignment||[]).map(a=>a.Topic+" ["+a.Partitions.join(", ")+"]").join(", ")];
    })):node("p",T("No active members")));
    $("lagData").append(box);
  }).catch(e=>{if(epoch===lagEpoch)$("lagData").append(node("p",e.message));});
  whenIdle(10000,()=>epoch===lagEpoch&&group===name,()=>view!=="groups"||following||!!scan||!!loading||document.hidden,id=>lagTimer=id,showLag);
}
// Which brokers hold replicas but are gone, and which partitions lack a copy. Redpanda
// goes on counting a stopped broker as in sync, so only the listed ones count.
function replicaState(topics,brokers){
  const up=new Set((brokers||[]).map(b=>b.NodeID)),away=new Set(),missing=[];
  for(const x of topics){
    const partitions=x.Partitions.filter(p=>{
      for(const id of p.Replicas||[])if(!up.has(id))away.add(id);
      return p.Leader<0||(p.ISR||[]).filter(id=>up.has(id)).length<(p.Replicas||[]).length;
    }).map(p=>p.Partition);
    if(partitions.length)missing.push({name:x.Name,partitions});
  }
  return {away:[...away].sort((a,b)=>a-b),missing};
}
async function monitor(){
  clearTimeout(monitorTimer);const epoch=++monitorEpoch,t=selected;
  let known=false,measured=false;
  try{
    const health=await apiGet("health");
    const meta=await apiGet("cluster");
    if(epoch!==monitorEpoch)return;
    if(meta.cluster!==cluster)throw Error("Cluster changed");
    const {away,missing}=replicaState(meta.topics,meta.brokers),count=missing.reduce((n,x)=>n+x.partitions.length,0);
    const replicas=node("p",count?T("Partitions missing a replica")+" ("+count+"): "+missing.map(x=>x.name+" ["+x.partitions.join(", ")+"]").join(", "):T("All partitions are fully replicated"));
    const unseen=meta.topics.filter(x=>x.Problem).map(x=>x.Name);
    if(unseen.length)replicas.textContent=(count?replicas.textContent+". ":"")+T("Topics that could not be checked")+" ("+unseen.length+"): "+unseen.join(", ");
    replicas.className="state"+(count||unseen.length?" bad":"");
    $("health").replaceChildren(grid([["Broker"],["Address"],["State"]],health.map(b=>{
      const state=node("span",b.Status);state.className="state"+(b.Status==="OK"?"":" bad");
      return ["#"+b.ID,b.Address,state];
    }).concat(away.map(id=>{
      const state=node("span",T("Not in the cluster now, yet it holds replicas"));state.className="state bad";
      return ["#"+id,"–",state];
    }))),node("p",""),replicas);
    known=true;
    if(t){
      const ends=await apiGet(topicPath(t,"end"));
      if(epoch!==monitorEpoch)return;
      const now=performance.now(),total=Object.values(ends).reduce((s,n)=>s+BigInt(n),0n);
      if(lastRate&&lastRate.count===Object.keys(ends).length&&total>=lastRate.total){
        const rate=Number(total-lastRate.total)*1000/(now-lastRate.now);
        samples.push({value:rate,label:rate.toFixed(rate<10?2:0),at:Date.now()});samples=samples.slice(-60);
        plot($("rate"),(turkish?"mesaj/sn, ":"messages/s, ")+t.Name+(turkish?" (offset artışından tahmin)":" (estimated from offsets)"),samples);
      }else $("rate").textContent=T("Loading…");
      lastRate={now,total,count:Object.keys(ends).length};measured=true;
      const sizes=await apiGet(topicPath(t,"disk"));
      if(epoch!==monitorEpoch)return;
      const held=meta.topics.find(x=>x.Name===t.Name)?.Partitions.flatMap(p=>p.Replicas||[])||[];
      const silent=[...new Set(held)].filter(id=>!(id in sizes)).sort((a,b)=>a-b);
      $("storage").textContent=t.Name+(turkish?" diskte (replikalar dahil): ":" on disk (including replicas): ")+Object.entries(sizes).map(([id,n])=>"broker #"+id+" "+(n/1048576).toFixed(2)+" MiB").concat(silent.map(id=>"broker #"+id+" "+T("no answer"))).join(", ");
    }
  }catch(e){
    if(epoch!==monitorEpoch)return;
    $("storage").textContent=e.message;
    // What could not be read again is not shown as if it still held.
    if(!known)$("health").replaceChildren(node("p",T("State unknown")));
    if(!measured){$("rate").replaceChildren();lastRate=null;samples=[];}
  }
  finally{if(epoch===monitorEpoch)whenIdle(5000,()=>epoch===monitorEpoch,()=>document.hidden||view!=="monitor"||!!scan,id=>monitorTimer=id,monitor);}
}
$("monitor").onclick=()=>{setView("monitor");monitor();};
// One panel, for one thing at a time.
for(const button of $("finders").children)button.onclick=()=>{
  const part=button.dataset.find, open=!button.classList.contains("on");
  $("find").hidden=!open;
  for(const row of $("find").children)row.hidden=row.dataset.part!==part;
  for(const b of $("finders").children){const on=open&&b===button;b.classList.toggle("on",on);b.setAttribute("aria-expanded",String(on));}
  if(open)$({go:"offset",search:"query",export:"json"}[part]).focus();
};
$("query").onkeydown=e=>{if(e.key==="Enter")$("apply").click();};
$("offset").onkeydown=e=>{if(e.key==="Enter")$("go").click();};
$("sample").onclick=monitor;
$("all").onclick=scanAll;
$("cancelScan").onclick=()=>scan?.abort();
$("apply").onclick=()=>applyFilter(filterSpec());
$("saveFilter").onclick=()=>{
  const f=filterSpec();if(!f.query)return;
  preferences.filters=[f,...preferences.filters.filter(x=>x.mode!==f.mode||x.query!==f.query)].slice(0,25);savePrefs();savedOptions();notice("Saved");
};
$("saved").onchange=()=>{
  const f=preferences.filters[$("saved").value];if(!f)return;
  $("query").value=f.query;$("match").value=f.mode;applyFilter(f);
};
$("favorite").onclick=()=>{
  const a=preferences.favorites;
  if(a.includes(selected.Name))a.splice(a.indexOf(selected.Name),1);else a.push(selected.Name);
  $("favorite").textContent=a.includes(selected.Name)?"★":"☆";savePrefs();list();
};
$("stars").onclick=()=>{favoritesOnly=!favoritesOnly;$("stars").classList.toggle("active",favoritesOnly);$("stars").setAttribute("aria-pressed",String(favoritesOnly));list();};
$("seek").onclick=()=>{
  try{
    const ms=dateMS();clearRecords();
    // The place is the first record from then on, which stands on top when the newest come first.
    load(topicPath(selected,"time",{ms}),starts=>{
      const at=Object.entries(starts).filter(([p])=>partition==="all"||Number(p)===partition).map(([p,n])=>p+":"+(newestFirst()?BigInt(n)+1n:n));
      if(at.length)read(at.join(","));else notice("Partition unavailable",true);
    });
  }catch(e){notice(e.message,true);}
};
for(const b of $("ago").children)b.onclick=()=>{
  const at=new Date(Date.now()-60000*Number(b.dataset.minutes));
  $("date").value=new Date(at-60000*at.getTimezoneOffset()).toISOString().slice(0,19);
  $("seek").onclick();
};
$("json").onclick=()=>download("json");$("csv").onclick=()=>download("csv");$("compare").onclick=compareRows;
$("dismiss").onclick=()=>$("modal").close();
document.addEventListener("keydown",e=>{
  if($("modal").open||e.altKey||e.ctrlKey||e.metaKey||/INPUT|SELECT|TEXTAREA/.test(e.target.tagName))return;
  if(e.key==="/"){e.preventDefault();$("filter").focus();}
  if(e.key==="n")$("next").click();
  if(e.key==="f")$("live").click();
  if(e.key==="r")refresh();
  if(e.key==="Escape")scan?.abort();
});
refresh();
