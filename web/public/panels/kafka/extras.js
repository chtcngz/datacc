"use strict";
const turkish = new URLSearchParams(location.hash.slice(1)).get("lang") === "tr";
const tr = {
  "Read only":"Salt okunur","Changes allowed":"Değişiklik açık","Manage":"Yönet","Manage…":"Yönet…","Refresh cluster (r)":"Kümeyi yenile (r)","Refresh cluster":"Kümeyi yenile","Refresh":"Yenile",
  "Messages":"Mesajlar","Favorites only":"Yalnızca favoriler","Favorite":"Favori","Last 50":"Son 50","Next page":"Sonraki sayfa",
  "Pick a topic on the left to read its messages.":"Mesajlarını okumak için soldan bir topic seçin.","Start or pause live view":"Canlı takibi başlat veya duraklat",
  "Filter this page":"Bu sayfayı filtrele","Export":"Dışa aktar","First offset":"İlk offset","Last offset":"Son offset","End offset":"Son","records":"kayıt",
  "Order":"Sıralama","Newest first":"En yeni önce","Oldest first":"En eski önce","Counted from offsets. A compacted or transactional topic holds fewer records.":"Offset'lerden hesaplanır. Compact ya da transaction kullanan topic'lerde gerçek kayıt sayısı daha azdır.","Offset":"Offset","Time":"Zaman",
  "Filter type":"Filtre türü","records on screen":"kayıt ekranda","leader":"lider","replicas":"replikalar",
  "At most 100 records or about 12 MiB are kept on screen":"Ekranda en çok 100 kayıt veya yaklaşık 12 MiB tutulur",
  "Committed":"Commit","End":"Son","Lag":"Gecikme","Lag is the high watermark minus the committed offset":"Gecikme, high watermark ile commit arasındaki farktır",
  "Members":"Üyeler","Client":"İstemci","Assigned":"Atanan partition’lar","No active members":"Etkin üye yok","Broker":"Broker","Address":"Adres","State":"Durum",
  "All partitions are fully replicated":"Bütün partition’ların replikaları eşit","Partitions missing a replica":"Replikası eksik partition’lar",
  "Total lag":"Toplam gecikme","Data":"Veri","Destructive":"Geri alınamaz","Change":"Değişiklik",
  "Filter topics":"Topic filtrele","Cluster":"Küme","Consumer groups":"Tüketici grupları",
  "Refresh lag":"Gecikmeyi yenile","Select a topic":"Topic seç","Earliest":"İlk kayıt","Last 50 offsets":"Son 50 offset",
  "Go":"Git","Show more":"Devamını göster","Follow":"Canlı takip","Pause":"Duraklat","Search & export":"Ara ve dışa aktar",
  "Go to time":"Zamana git","Scan all partitions":"Tüm partition’ları tara","Stop scan":"Taramayı durdur",
  "Search displayed records":"Gösterilen kayıtlarda ara","Filter":"Filtrele","Save filter":"Filtreyi kaydet",
  "Export JSON":"JSON indir","Export CSV":"CSV indir","Compare selected":"Seçilenleri karşılaştır","Close":"Kapat",
  "Refresh metrics":"Ölçümleri yenile","Text":"Metin","Select two records":"İki kayıt seç",
  "Resend":"Düzenle ve gönder","Topic":"Topic","Configuration":"Yapılandırma","Cancel":"İptal",
  "Create topic":"Topic oluştur","Delete topic":"Topic sil","Add partitions":"Partition sayısını artır",
  "Edit config":"Ayarı değiştir","Produce":"Mesaj gönder","Reset offset":"Offset sıfırla","Delete group":"Grup sil",
  "Add ACL":"ACL ekle","Remove ACL":"ACL kaldır","Operation":"İşlem","Confirm":"Onayla","Group":"Grup",
  "Loading…":"Yükleniyor…","Following…":"İzleniyor…","No committed offsets":"Kaydedilmiş offset yok",
  "No visible groups":"Görünür grup yok","No records at this offset.":"Bu offset’te kayıt yok.",
  "Partition count":"Partition sayısı","Replication factor":"Replika sayısı","Saved filters":"Kayıtlı filtreler",
  "Text, regex or $.order.id":"Metin, regex veya $.order.id","Retry":"Tekrar dene","End of scan":"Tarama bitti",
  "No matching records":"Eşleşen kayıt yok","Compare":"Karşılaştır",
  "Permission":"İzin","Principal":"Kullanıcı","Host":"Adres","Apply change":"Değişikliği uygula",
  "Key":"Anahtar","Value":"Değer","All partitions":"Tüm partition’lar","Start time":"Başlangıç zamanı",
  "Null key":"Null anahtar","Null value":"Null değer","Topic settings":"Topic ayarları","New total":"Yeni toplam",
  "Filter applied":"Filtre uygulandı","Show ACLs":"ACL listesini göster","Type to confirm":"Onaylamak için yaz",
  "Saved":"Kaydedildi","Stop":"Durdur","Clear":"Temizle","No data":"Veri yok","topics":"topic","offsets not committed yet (open transaction)":"offset henüz commit edilmedi (açık transaction)","Partition unavailable":"Partition şu an erişilemiyor",
  "Connection settings":"Bağlantı ayarları","Reconnecting…":"Bağlantı yeniden deneniyor…","Incomplete request":"Eksik yanıt","Schema error":"Şema hatası","Saved filter":"Kayıtlı filtre","Search":"Ara","This topic or cluster is no longer the one that was listed.":"Bu topic veya küme, listelenenle artık aynı değil.","Topic name":"Topic adı","View":"Görünüm","Consumer group":"Tüketici grubu",
  "Decoded key":"Çözülen anahtar","Key schema error":"Anahtar şema hatası","Decoded":"Çözülen değer",
  "Following · next offset":"İzleniyor · sonraki offset","Paused · next offset":"Duraklatıldı · sonraki offset",
  "No partitions available.":"Partition yok.",
  "This topic is not in the cluster any more":"Bu topic artık kümede yok",
  "Different keys":"Anahtarlar farklı","Different headers":"Header'lar farklı","Same value":"Değerler aynı","Same key, value and headers":"Anahtar, değer ve header'lar aynı","Same content, different bytes in the value":"Değerin içeriği aynı, baytları farklı",
  "Total lag is not known. Partitions without a usable commit":"Toplam gecikme bilinmiyor. Geçerli commit'i olmayan partition",
  "This topic has new partitions. Refresh the cluster.":"Bu topic'e yeni partition eklenmiş. Listeyi yenileyin.",
  "This broker gives topics no id: a topic deleted and made again with the same name cannot be told apart.":"Bu broker topic'lere kimlik vermiyor: silinip aynı adla yeniden oluşturulan topic ayırt edilemez.",
  "Depth":"Derinlik","All":"Hepsi","Open {0} deep":"{0} derinliğe kadar aç","Open everything":"Hepsini aç","Copy":"Kopyala","Copy the whole JSON":"JSON'un tamamını kopyala","Copy this value":"Bu değeri kopyala","Expand":"Aç","Collapse":"Kapat","{0} keys":"{0} alan","{0} items":"{0} öğe","… {0} more":"… {0} tane daha","… {0} more characters":"… {0} karakter daha","Not all of it is open: it is too long.":"Hepsi açılmadı: çok uzun.",
  "Topics that could not be checked":"Denetlenemeyen topic","State unknown":"Durum bilinmiyor","Not in the cluster now, yet it holds replicas":"Şu an kümede değil, ama replikaları var","no answer":"yanıt yok","brokers":"broker",
  "Topics":"Topic'ler","Listeners":"Dinleyenler","Partitions":"Partition'lar","Search topic":"Topic'te ara","Go to":"Git","5 min ago":"5 dk önce","15 min ago":"15 dk önce","1 hour ago":"1 saat önce","Go to offset":"Offset'e git","Newest":"En yeni","Older":"Daha eski","Newer":"Daha yeni",
  "From the time under Go to, if one is set":"Git bölümünde zaman seçiliyse oradan başlar","Select a consumer group":"Tüketici grubu seç","Filter groups":"Grup filtrele","Choose a partition first":"Önce partition seçin","This topic is empty.":"Bu topic boş.",
  "Partitions that cannot be read":"Okunamayan partition'lar","Paused":"Duraklatıldı","Records":"Kayıt","Leader":"Lider","Replicas":"Replikalar","In sync":"Eşit olanlar (ISR)","member":"üye","members":"üye",
  "Nobody is listening now":"Şu an dinleyen yok","Lag unknown":"Gecikme bilinmiyor","behind":"kayıt geride","Up to date":"Güncel","Open group":"Grubu aç","Listener":"Dinleyen","no commit":"commit yok","commit expired":"commit silinmiş aralıkta","commit beyond high watermark":"commit, son offset'in ötesinde",
  "No consumer group reads this topic. A reader without a group cannot be seen here.":"Bu topic'i okuyan tüketici grubu yok. Grupsuz okuyanlar burada görünmez.","Groups that could not be read":"Okunamayan gruplar","Settings":"Ayarlar","Setting":"Ayar","Without it":"Bu olmasaydı","Comes from":"Nereden geliyor","Set on this topic":"Bu topic'e özel","Taken from the cluster":"Genelden gelenler","This topic":"Bu topic","Kafka's default":"Kafka varsayılanı","Not told by the broker":"Broker bildirmiyor",
  "Nothing is set on this topic itself. All of it comes from the broker or from Kafka.":"Bu topic'e özel ayar yok. Hepsi broker'dan ya da Kafka varsayılanından geliyor.","hidden":"gizli","(empty)":"(boş)","no limit":"sınırsız","same as the topic's retention":"topic'in saklama ayarıyla aynı","days":"gün","hours":"saat","minutes":"dakika","seconds":"saniye",
  "Stable":"Çalışıyor","Empty":"Üyesiz"
};
function T(s) { return turkish && Object.hasOwn(tr,s) ? tr[s] : s; }
JsonView.settings.t = s => T(s);
// The theme can change while the page is open: the address then changes after its "#".
function applyTheme() {
  const now = new URLSearchParams(location.hash.slice(1)), root = document.documentElement;
  if (["dark","light"].includes(now.get("theme"))) root.dataset.theme = now.get("theme");
  root.dataset.palette = now.get("palette") || "";
  const size = Number(now.get("fs"));
  if (size >= 0.7 && size <= 2) root.style.setProperty("--fs",size);
  for (const [from,to] of Object.entries({bg:"bg",panel:"panel",border:"line",muted:"dim",accent:"accent",text:"text"})) {
    const color = now.get(from);
    if (color && CSS.supports("color",color)) root.style.setProperty("--"+to,color);
    else root.style.removeProperty("--"+to);
  }
}
applyTheme();
window.addEventListener("hashchange",applyTheme);
if (turkish) {
  document.documentElement.lang="tr";
  for (const el of document.querySelectorAll("button,option,h2,input,select,span,label,p,dd,nav,div[aria-label]")) {
    if (el.childElementCount===0 && el.textContent) el.textContent=T(el.textContent);
    for (const attr of ["placeholder","aria-label","title"]) if (el.hasAttribute(attr)) el.setAttribute(attr,T(el.getAttribute(attr)));
  }
}

let preferences = {favorites:[], filters:[]}, favoritesOnly=false, writable=false, scan, currentFilter;
function savePrefs() {
  parent.postMessage({type:"kafka-save",cluster,prefs:preferences},"*");
}
window.addEventListener("message",e=>{
  const data=e.data;
  if (e.source!==parent || data?.type!=="kafka-settings" || data.cluster!==cluster || !data.prefs) return;
  if (Array.isArray(data.prefs.filters) && Array.isArray(data.prefs.favorites)) {
    const was=newestFirst(); preferences=data.prefs; savedOptions(); list();
    if(was!==newestFirst()) reverseRows();
  }
});
// A topic found in the search of the page around this one. One that is not in the list may be new.
let wantedTopic="";
window.addEventListener("message",e=>{
  if (e.source!==parent || e.origin!==location.origin || e.data?.type!=="kafka-open" || typeof e.data.name!=="string") return;
  wantedTopic=e.data.name;
  if (!openWanted() && (topics.length || !loading)) refresh();
});
function openWanted() {
  const t=topics.find(t=>t.Name===wantedTopic);
  if (!t) return false;
  wantedTopic="";
  if (!t.Name.toLowerCase().includes($("filter").value.toLowerCase())) $("filter").value="";
  selectTopic(t);
  $("topics").querySelector(".selected")?.scrollIntoView({block:"nearest"});
  return true;
}
function savedOptions() {
  $("saved").replaceChildren(new Option(T("Saved filters"),""),...preferences.filters.map((f,i)=>new Option(f.mode+": "+f.query,i)));
}
function onCluster(data) {
  writable=data.manage;
  $("mode").textContent=T(writable?"Changes allowed":"Read only");
  $("mode").classList.toggle("write",writable);
  $("manage").hidden=!writable;$("newTopic").hidden=!writable||view==="groups";
  parent.postMessage({type:"kafka-load",cluster},"*");
  savedOptions();
}
function notice(s,failed=false) {
  $("status").textContent=T(s); $("status").className=failed?"error":"";
}
function action(label,fn) {
  const b=node("button",T(label));b.type="button";b.onclick=fn;return b;
}
function modal(title) {
  const body=$("dialogBody"); body.replaceChildren(node("h2",T(title)));
  if (!$("modal").open) $("modal").showModal();
  return body;
}
function apiGet(path,signal) { return fetchJSON(path,signal); }
function topicPath(t,view,params={}) {
  return "stats?"+new URLSearchParams({topic:t.Name,id:t.ID,cluster,view,...params});
}
function decodedValue(r) {
  return r.Decoded ? r.Decoded.replace(/^schema \d+ · /,"") : decode(r.Value);
}
function searchable(r) {
  return {text:[r.Offset,r.Time,decode(r.Key),decode(r.Value),r.Decoded,r.KeyDecoded,...(r.Headers||[]).flatMap(h=>[h.Key,decode(h.Value)])].join("\n"),value:decodedValue(r)};
}
function matchBatch(records,f) {
  if(!f.query) return Promise.resolve(records.map(()=>true));
  return new Promise((resolve,reject)=>{
    const worker=new Worker("matcher.js");
    const finish=(result)=>{ clearTimeout(timeout);worker.terminate();if(result.error) reject(Error(result.error));else resolve(result.hits); };
    const timeout=setTimeout(()=>finish({error:"Filter timed out"}),2500);
    worker.onerror=e=>finish({error:e.message});
    worker.onmessage=e=>finish(e.data);
    worker.postMessage({...f,records:records.map(searchable)});
  });
}
function visibleRows() {
  return Array.from($("records").children).filter(el=>!el.hidden);
}
function download(format) {
  const rows=visibleRows().map(el=>el.record);
  if(!rows.length) return notice("No matching records",true);
  const csv=v=>'"'+String(v??"").replace(/"/g,'""')+'"';
  const body=format==="json"? JSON.stringify({cluster,topic:selected.Name,encoding:"base64",records:rows},null,2):
    ["Partition,Offset,UTC,KeyBase64,ValueBase64,KeyNull,ValueNull,HeadersJSON",...rows.map(r=>[r.Partition,r.Offset,r.Time,r.Key,r.Value,r.Key===null,r.Value===null,JSON.stringify(r.Headers)].map(csv).join(","))].join("\r\n");
  parent.dataccSave(new Blob([body],{type:format==="json"?"application/json":"text/csv"}),selected.Name+"."+format);
}

// Preserve large JSON number tokens. Only the raw view and base64 are used for replay.
function pretty(text) {
  try {JSON.parse(text);} catch {return text;}
  let s="",depth=0,quote=false,slash=false;
  for(const c of text) {
    if(quote){s+=c;if(!slash&&c==='"') quote=false;slash=c==="\\"&&!slash;continue;}
    if(c==='"')quote=true;
    if(c==="{"||c==="["){if(++depth>80)return text;s+=c+"\n"+"  ".repeat(depth);}
    else if(c==="}"||c==="]")s+="\n"+"  ".repeat(--depth)+c;
    else if(c===",")s+=",\n"+"  ".repeat(depth);
    else if(c===":")s+=": ";
    else if(!/\s/.test(c))s+=c;
    if(s.length>2e6)return text;
  }
  return s;
}
const pad=(n,w=2)=>String(n).padStart(w,"0");
// Local time: it is read next to other local logs. The tooltip and exports are UTC.
function localTime(iso) {
  const d=new Date(iso);
  if(!/^\d{4}-\d\d-\d\dT/.test(iso)||Number.isNaN(d.getTime()))return String(iso);
  const day=pad(d.getMonth()+1)+"-"+pad(d.getDate());
  return (d.toDateString()===new Date().toDateString()?"":d.getFullYear()+"-"+day+" ")+pad(d.getHours())+":"+pad(d.getMinutes())+":"+pad(d.getSeconds())+"."+pad(d.getMilliseconds(),3);
}
// One width for every row: the longest offset, and a date only where one is needed.
function fitColumns() {
  let offset=6,dated=false;
  for(const {record} of $("records").children){
    offset=Math.max(offset,record.Offset.length);
    dated||=localTime(record.Time).length>12;
  }
  $("table").style.setProperty("--offset",offset+1+"ch");
  $("table").classList.toggle("dates",dated);
}
// Comparing needs two records: say how many are marked where they are marked.
function marked() {
  const n=Array.from($("records").children).filter(el=>el.querySelector("input")?.checked).length;
  $("compare").hidden=!n;
  $("compare").disabled=n!==2;
  $("compare").textContent=n===2?T("Compare selected"):T("Select two records")+" ("+n+"/2)";
}
function pair(list,name,value,cls,asJson) {
  const dt=node("dt",name),dd=node("dd","");
  if(cls)dd.className=cls;
  dd.append(typeof value==="string"?node("pre",value):value);
  if(asJson)JsonView.upgrade(dd.firstChild);
  list.append(dt,dd);
}
// One record, read as JSON (a tree, colored), exact text or its raw bytes.
function recordDetail(r) {
  const box=node("div",""),bar=node("div",""),modes=node("div",""),list=node("dl","");
  box.className="detail";bar.className="bar";modes.className="seg";
  const structured=[r.Value===null?"":decodedValue(r),r.KeyDecoded||decode(r.Key),...(r.Headers||[]).map(h=>decode(h.Value))].some(JsonView.is);
  function show(mode) {
    for(const b of modes.children){b.classList.toggle("on",b.mode===mode);b.setAttribute("aria-pressed",String(b.mode===mode));}
    const text=v=>mode==="raw"?(v===null?"∅ null":v===""?'"" (empty)':v):decode(v);
    list.replaceChildren();
    if(r.KeyDecoded&&mode!=="raw")pair(list,T("Decoded key"),r.KeyDecoded,"",mode==="json");
    if(r.KeyError)pair(list,T("Key schema error"),r.KeyError,"error");
    pair(list,T("Key"),text(r.Key),"",mode==="json");
    for(const h of r.Headers||[])pair(list,h.Key,text(h.Value),"",mode==="json");
    if(r.DecodeError)pair(list,T("Schema error"),r.DecodeError,"error");
    if(r.Decoded&&mode==="json")pair(list,"Schema",r.Decoded.split(" · ")[0].replace("schema ","#"));
    pair(list,T("Value"),mode==="json"&&r.Value!==null?pretty(decodedValue(r)):text(r.Value),"",mode==="json");
  }
  for(const [mode,label] of [["json","JSON"],["text","Text"],["raw","Base64"]]){
    const b=action(label,()=>show(mode));b.mode=mode;
    b.disabled=mode==="json"&&!structured;
    modes.append(b);
  }
  bar.append(modes);
  if(writable)bar.append(action("Resend",()=>management(r)));
  box.append(bar,list);
  show(structured?"json":"text");
  return box;
}
// A table: columns are [title, class], cells are text or an element.
function grid(columns,rows) {
  const table=node("table",""),line=(tag,cells)=>{
    const tr=node("tr","");
    cells.forEach((c,i)=>{
      const el=c instanceof Node?node(tag,""):node(tag,c);
      if(c instanceof Node)el.append(c);
      if(columns[i][1])el.className=columns[i][1];
      tr.append(el);
    });
    return tr;
  };
  const head=node("thead",""),body=node("tbody","");
  head.append(line("th",columns.map(c=>T(c[0]))));
  body.append(...rows.map(r=>line("td",r)));
  table.append(head,body);
  return table;
}
function lagBar(value,peak) {
  const bar=node("i","");
  bar.style.width=(value?Math.max(1,100*value/peak):0)+"%";
  return bar;
}
// What differs between two records, the parts not on screen included.
function difference(x,y){
  const [a,b]=[x,y].map(r=>pretty(decodedValue(r)).split("\n")),lines=[],said=[];
  for(let i=0;i<Math.max(a.length,b.length);i++){
    if(a[i]===b[i])continue;
    if(i<a.length)lines.push("- "+(i+1)+"  "+a[i]);
    if(i<b.length)lines.push("+ "+(i+1)+"  "+b[i]);
  }
  const headers=r=>JSON.stringify(r.Headers||[]);
  if(x.Key!==y.Key)said.push(T("Different keys")+": "+decode(x.Key)+" / "+decode(y.Key));
  if(headers(x)!==headers(y))said.push(T("Different headers"));
  if(!lines.length&&x.Value!==y.Value)said.push(T("Same content, different bytes in the value"));
  if(!lines.length&&x.Value===y.Value)said.push(T(said.length?"Same value":"Same key, value and headers"));
  return said.concat(lines).join("\n");
}
function compareRows(){
  const rows=visibleRows().filter(el=>el.querySelector("input")?.checked);
  if(rows.length!==2)return notice("Select two records",true);
  // What changed is told from the older record to the newer one.
  if(newestFirst()) rows.reverse();
  modal("Compare").append(node("pre",difference(rows[0].record,rows[1].record)));
}
