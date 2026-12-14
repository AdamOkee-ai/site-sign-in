/* Site Sign-In app. Talks to the database only through window.__siBackend (see firebase-shim.js and db-adapter.js). */
(function(){
"use strict";

/* ---------- helpers ---------- */
const $ = (s,r=document)=>r.querySelector(s);
function h(tag,attrs,...kids){
  const e=document.createElement(tag);
  if(attrs) for(const k in attrs){
    const v=attrs[k];
    if(v==null||v===false) continue;
    if(k==="class") e.className=v;
    else if(k.startsWith("on")) e.addEventListener(k.slice(2),v);
    else if(k==="text") e.textContent=v;
    else if(v===true) e.setAttribute(k,"");
    else e.setAttribute(k,v);
  }
  for(const c of kids.flat()){ if(c==null||c===false) continue; e.append(c.nodeType?c:document.createTextNode(c)); }
  return e;
}
const pad2=n=>String(n).padStart(2,"0");
const todayStr=()=>{const d=new Date();return d.getFullYear()+"-"+pad2(d.getMonth()+1)+"-"+pad2(d.getDate());};
const nowHM=()=>{const d=new Date();return pad2(d.getHours())+":"+pad2(d.getMinutes());};
const parseDate=s=>{const [y,m,d]=s.split("-").map(Number);return new Date(y,m-1,d);};
const dayName=s=>parseDate(s).toLocaleDateString("en-GB",{weekday:"long"});
const dateLong=s=>parseDate(s).toLocaleDateString("en-GB",{day:"numeric",month:"long",year:"numeric"});
const slug=s=>String(s).toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"").slice(0,60)||"x";
const fullName=p=>((p.f||"")+" "+(p.l||"")).replace(/\s+/g," ").trim();
const cmpTime=(a,b)=>(a||"99:99").localeCompare(b||"99:99");
function store(k,v){try{if(v===undefined)return localStorage.getItem(k);localStorage.setItem(k,v);}catch(e){return null;}}

let toastTimer;
function toast(msg){
  document.querySelectorAll(".toast").forEach(t=>t.remove());
  const t=h("div",{class:"toast",role:"status",text:msg});
  document.body.append(t); clearTimeout(toastTimer); toastTimer=setTimeout(()=>t.remove(),2600);
}

/* ---------- state ---------- */
const S={
  db:null,user:null,downloads:null,
  canWrite:true,isAdmin:false,
  today:todayStr(),date:todayStr(),
  tab:"sign",
  members:[],isSuper:false,sigs:{},B:null,sortBy:"time",
  projects:[],project:null,mode:"in",view:"",
  openAll:[],muster:new Set(),onData:null,
  roster:[],        // companies [{id,name,order,people:[]}]
  att:[],           // attendance docs for S.date [{_id,_v,...}]
  site:"",
  company:store("signin.company")||"",
  q:"", listQ:"",
  loaded:{roster:false,att:false,projects:false},
  unsubAtt:null,unsubSigs:null, connectTimer:null, reachable:true
};

/* ---------- tabs ---------- */
function staleRows(){
  const v=viewId();
  return S.openAll.filter(r=>r.date<S.today&&(v==="all"||r.project===v)).sort((a,b)=>b.date.localeCompare(a.date)||(a.company||"").localeCompare(b.company||"")||a.name.localeCompare(b.name));
}
function tabDefs(){
  const t=[{id:"sign",label:"Sign in",sub:"Add yourself"}];
  if(S.isAdmin||S.isSuper) t.push({id:"list",label:"On site",sub:"Who is here"});
  if(S.isAdmin){const nStale=staleRows().length; t.push({id:"teams",label:"Teams",sub:"Areas"});t.push({id:"summary",label:"Summary",sub:nStale?nStale+" to fix":"Site team"});t.push({id:"setup",label:"Setup",sub:"Manage"});}
  return t;
}
function renderTabs(){
  const box=$("#tabs"); box.replaceChildren();
  const defs=tabDefs();
  document.querySelector("nav.tabs").hidden=defs.length<2;
  document.body.classList.toggle("solo",defs.length<2);
  if(!defs.find(d=>d.id===S.tab)) S.tab="sign";
  defs.forEach(d=>box.append(h("button",{role:"tab","aria-selected":String(S.tab===d.id),onclick:()=>{S.tab=d.id;render();window.scrollTo(0,0);}},d.label,h("small",{text:d.sub}))));
  ["sign","list","teams","summary","setup"].forEach(id=>{$("#pane-"+id).hidden=(id!==S.tab);});
}

/* ---------- data selectors ---------- */
const att=()=>viewRows();
const coById=id=>S.roster.find(c=>c.id===id);
/* Contractor phones do not listen to the whole day's list: every sign-in would be re-read by every phone and the free daily read limit runs out. They fetch only what they need. */
function lite(){return !S.isAdmin&&!S.isSuper;}
S.liteOpen={proj:"",rows:[],at:0,loading:false};
S.sumOpen=new Set();
async function fetchLiteOpen(force,ttl){
  const L=S.liteOpen; if(!S.db||!S.project||L.loading) return;
  if(!force&&L.proj===S.project&&Date.now()-L.at<(ttl||45000)) return;
  L.loading=true; L.proj=S.project;
  try{
    const sn=await S.db.collection("attendance").where("date","==",S.today).where("project","==",S.project).where("timeOut","==","").get();
    L.rows=sn.docs.map(d=>({...d.data(),_id:d.id})); L.at=Date.now();
  }catch(e){ L.at=Date.now()-30000; }
  L.loading=false; if(S.tab==="sign") render(true);
}
function recFor(personId){return S.att.find(a=>a.personId===personId&&a.project===S.project);}
const projById=id=>S.projects.find(p=>p.id===id);
const projName=id=>(projById(id)&&projById(id).name)||id||"";
const viewId=()=>S.view||S.project||"all";
function viewRows(){const v=viewId();return S.att.filter(a=>v==="all"||a.project===v);}
function projBar(){
  if(S.projects.length<2) return null;
  const v=viewId();
  const mk=(id,label)=>h("button",{"aria-pressed":String(v===id),onclick:()=>{S.view=id;render();}},label);
  return h("div",{class:"seg",role:"group","aria-label":"Project"},mk("all","All projects"),...S.projects.map(p=>mk(p.id,p.name)));
}
function personOf(r){const co=S.roster.find(c=>c.id===r.companyId); return (co&&co.people.find(p=>p.id===r.personId))||null;}
const numOf=r=>{const p=personOf(r); return p&&p.n?String(p.n):"";};
const numTag=p=>p&&p.n?h("span",{class:"tag",text:"No. "+p.n}):null;
function nameParts(r){const p=personOf(r); if(p&&(p.f||p.l)) return [String(p.f||"").trim(),String(p.l||"").trim()]; const w=String(r.name||"").trim().split(/\s+/); return [w[0]||"",w.slice(1).join(" ")];}
function cmpName(a,b){
  const x=nameParts(a), y=nameParts(b);
  if(S.sortBy==="first") return x[0].localeCompare(y[0])||x[1].localeCompare(y[1]);
  if(S.sortBy==="last") return x[1].localeCompare(y[1])||x[0].localeCompare(y[0]);
  return cmpTime(a.timeIn,b.timeIn)||a.name.localeCompare(b.name);
}
const discOf = r => { const t = String(r || '').trim(); if (!t) return 'Not set'; if (/^(SPK|SPOT|SPOTTER|SP|SPE)\??$/i.test(t)) return 'Spotter'; return t.length <= 3 ? t.toUpperCase() : t.charAt(0).toUpperCase() + t.slice(1); };
const discCounts = rows => { const m = new Map(); rows.forEach(r => { const k = discOf(r.role); m.set(k, (m.get(k) || 0) + 1); }); return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])); };
function absentGroups(){
  const seen=new Set(S.att.map(a=>a.companyId+"|"+a.personId));
  return S.roster.map(c=>({id:c.id,name:c.name,people:(c.people||[]).filter(p=>!seen.has(c.id+"|"+p.id)).map(p=>({name:fullName(p),r:p.r||"",num:p.n?String(p.n):""})).sort((a,b)=>a.name.localeCompare(b.name))})).filter(g=>g.people.length);
}
function groupByCompany(rows){
  const m=new Map();
  rows.forEach(r=>{const k=r.company||"Other";if(!m.has(k))m.set(k,[]);m.get(k).push(r);});
  return [...m.entries()].sort((a,b)=>a[0].localeCompare(b[0])).map(([name,rows])=>({name,rows:rows.sort(cmpName)}));
}

/* ---------- signature ---------- */
const SIG_W=320,SIG_H=110;
function sigSVG(sig,cls){
  let strokes=[];try{strokes=JSON.parse(sig||"[]");}catch(e){}
  const ns="http://www.w3.org/2000/svg";
  const svg=document.createElementNS(ns,"svg");
  svg.setAttribute("viewBox","0 0 "+SIG_W+" "+SIG_H); svg.setAttribute("class",cls||"sigthumb");
  svg.setAttribute("role","img"); svg.setAttribute("aria-label","Signature");
  strokes.forEach(s=>{
    if(!Array.isArray(s)||!s.length) return;
    const p=document.createElementNS(ns,"path");
    let d="M"+s[0][0]+" "+s[0][1];
    if(s.length===1) d+="l0.1 0.1"; else for(let i=1;i<s.length;i++) d+="L"+s[i][0]+" "+s[i][1];
    p.setAttribute("d",d); p.setAttribute("fill","none"); p.setAttribute("stroke","currentColor");
    p.setAttribute("stroke-width","3.2"); p.setAttribute("stroke-linecap","round"); p.setAttribute("stroke-linejoin","round");
    svg.append(p);
  });
  return svg;
}
function sigPad(){
  const wrap=h("div",{class:"sigwrap"});
  const cv=h("canvas",{"aria-label":"Signature pad. Draw your signature with your finger."});
  const hint=h("div",{class:"hint",text:"Sign here with your finger"});
  wrap.append(cv,h("div",{class:"baseline"}),hint);
  const strokes=[]; let cur=null, ctx=null;
  function size(){
    const r=wrap.getBoundingClientRect(); const dpr=window.devicePixelRatio||1;
    cv.width=Math.max(1,Math.round(r.width*dpr)); cv.height=Math.max(1,Math.round(r.height*dpr));
    ctx=cv.getContext("2d"); ctx.setTransform(cv.width/SIG_W,0,0,cv.height/SIG_H,0,0);
    ctx.lineWidth=3.2; ctx.lineCap="round"; ctx.lineJoin="round";
    ctx.strokeStyle=getComputedStyle(document.body).color; redraw();
  }
  function redraw(){
    if(!ctx) return; ctx.clearRect(0,0,SIG_W,SIG_H);
    strokes.forEach(s=>{ctx.beginPath();ctx.moveTo(s[0][0],s[0][1]);if(s.length===1)ctx.lineTo(s[0][0]+.1,s[0][1]+.1);for(let i=1;i<s.length;i++)ctx.lineTo(s[i][0],s[i][1]);ctx.stroke();});
  }
  function pt(e){const r=cv.getBoundingClientRect();return [Math.round((e.clientX-r.left)/r.width*SIG_W),Math.round((e.clientY-r.top)/r.height*SIG_H)];}
  cv.addEventListener("pointerdown",e=>{e.preventDefault();try{cv.setPointerCapture(e.pointerId);}catch(_){}cur=[pt(e)];strokes.push(cur);hint.hidden=true;redraw();});
  cv.addEventListener("pointermove",e=>{if(!cur)return;e.preventDefault();const p=pt(e),l=cur[cur.length-1];if(Math.abs(p[0]-l[0])+Math.abs(p[1]-l[1])<2)return;cur.push(p);redraw();});
  const end=()=>{cur=null;};
  cv.addEventListener("pointerup",end);cv.addEventListener("pointercancel",end);
  requestAnimationFrame(size); window.addEventListener("resize",size);
  return {
    el:wrap,
    clear(){strokes.length=0;hint.hidden=false;redraw();},
    isValid(){return strokes.reduce((n,s)=>n+s.length,0)>=6;},
    value(){
      /* The database rejects signatures over 20000 characters (a heavy scribble can reach that): thin the points out until it fits */
      let st=strokes.map(x=>x.slice()), out=JSON.stringify(st), n=0;
      while(out.length>14000&&n++<8){
        st=st.map(x=>x.length<=3?x:x.filter((_,i)=>i===0||i===x.length-1||i%2===0));
        out=JSON.stringify(st);
      }
      if(out.length>19000){ /* last resort: keep the first strokes only */
        let k=st.length; while(k>1&&JSON.stringify(st.slice(0,k)).length>19000)k--; out=JSON.stringify(st.slice(0,k));
      }
      return out;
    }
  };
}

/* ---------- sheets ---------- */
function openSheet(build){
  const prevFocus=document.activeElement;
  const scrim=h("div",{class:"scrim"});
  const sheet=h("div",{class:"sheet",role:"dialog","aria-modal":"true"});
  const close=()=>{scrim.remove();if(prevFocus&&prevFocus.focus)try{prevFocus.focus();}catch(e){}};
  build(sheet,close);
  scrim.append(sheet);
  scrim.addEventListener("pointerdown",e=>{if(e.target===scrim)close();});
  document.addEventListener("keydown",function k(e){if(e.key==="Escape"){document.removeEventListener("keydown",k);close();}});
  document.body.append(scrim);
  const first=sheet.querySelector("input,select,button"); if(first&&!sheet.querySelector("canvas")) first.focus();
  return close;
}

/* ---------- writes ---------- */
/* Writes while the signal is down: the database keeps them on the phone and sends them when the signal returns, but never answers until then.
   So after a few seconds we stop waiting, tell the person it is saved on the phone, and keep a "waiting to send" note on screen. */
const PAGE_T0=Date.now();
function pendList(){ try{return JSON.parse(localStorage.getItem("si.pending")||"[]");}catch(e){return [];} }
function pendSet(l){ try{localStorage.setItem("si.pending",JSON.stringify(l));}catch(e){} }
function pendDrop(id){ pendSet(pendList().filter(x=>x.id!==id)); render(true); }
function pendStale(){ const l=pendList(); const keep=l.filter(x=>x.at>=PAGE_T0); if(keep.length!==l.length){ pendSet(keep); render(true); } }
async function writeOrQueue(work,label){
  const id=label+"|"+Date.now();
  const p=Promise.resolve().then(work);
  const wait=(typeof navigator!=="undefined"&&navigator.onLine===false)?1500:7000;
  const first=await Promise.race([p.then(()=>"ok"),new Promise(r=>setTimeout(()=>r("slow"),wait))]);
  if(first==="slow"){
    pendSet(pendList().concat([{id,label,at:Date.now()}])); render(true);
    p.then(()=>{pendDrop(id);toast("Sent: "+label);},e=>{pendDrop(id); if(!(e&&e.already)) toast("Could not send: "+label+". Please try again.");});
    return "queued";
  }
  return "ok";
}
/* who signed a person out: site-team sign-outs are stamped with outBy; a contractor's own carries only outAt (the moment they tapped).
   Older records (before this was added) are left unlabelled. */
const OUT_LABEL_FROM="2026-12-14T08:30:00Z";
function hm(iso){const d=new Date(iso);return isFinite(d)?String(d.getHours()).padStart(2,"0")+":"+String(d.getMinutes()).padStart(2,"0"):"";}
function outNote(r){
  if(!r||!r.timeOut) return "";
  if(r.outBy) return "Signed out by site team ("+String(r.outBy).split("@")[0]+")"+(r.outAt?", entered at "+hm(r.outAt):"");
  if(r.outAt&&r.outAt>=OUT_LABEL_FROM) return "Signed out by themselves at "+hm(r.outAt);
  return "";
}
async function safeWrite(fn,okMsg){
  try{await fn(); if(okMsg) toast(okMsg); return true;}
  catch(e){
    const c=(e&&e.code)||"";
    if(e&&e.already){ toast("Already signed in today. Check the sheet."); return true; }
    if(c.includes("permission-denied")) toast("You do not have permission to do that.");
    else if(c.includes("resource-exhausted")||c.includes("quota")) toast("The database limit has been reached. Tell the site team.");
    else if(c.includes("not-found")) toast("That record no longer exists. Reload and try again.");
    else toast("Could not save. Check your signal and try again.");
    return false;
  }
}

function sheetSignIn(opts){
  /* opts: {company, companyId, person|null (walk-in)} */
  openSheet((sheet,close)=>{
    const p=opts.person;
    const walk=!p;
    const first=h("input",{type:"text",id:"wf",autocomplete:"off",placeholder:"First name"});
    const last=h("input",{type:"text",id:"wl",autocomplete:"off",placeholder:"Surname"});
    const coName=h("input",{type:"text",id:"wc",autocomplete:"off",placeholder:"Company name",value:opts.company||""});
    const role=h("input",{type:"text",id:"wr",autocomplete:"off",placeholder:"e.g. GO, SPK, Spotter (optional)"});
    const tin=h("input",{type:"time",id:"tin",value:nowHM()});
    const pad=sigPad();
    const proj=projById(S.project)||{name:S.project,areas:[]};
    const areaSel=(proj.areas&&proj.areas.length)?h("select",{id:"area"},h("option",{value:""},"Not specified"),...proj.areas.map(a=>h("option",{value:a},a))):null;
    const err=h("div",{class:"err",role:"alert"});
    const go=h("button",{class:"btn primary",id:"goIn"},"Sign in");
    sheet.append(...[
      h("h2",null,walk?"Not on the list":fullName(p),h("small",null,walk?"Add your details and sign in to "+proj.name+".":(proj.name+"  ·  "+opts.company+(p.r?"  ·  "+p.r:"")+(p.n?"  ·  No. "+p.n:"")))),
      walk?h("div",{style:"display:grid;gap:12px"},
        h("label",{class:"f",for:"wf"},"First name",first),
        h("label",{class:"f",for:"wl"},"Surname",last),
        h("label",{class:"f",for:"wc"},"Company",coName),
        h("label",{class:"f",for:"wr"},"Role",role)):null,
      areaSel?h("label",{class:"f",for:"area"},"Working area (optional)",areaSel):null,
      h("label",{class:"f",for:"tin"},"Time in",tin),
      h("div",{style:"display:grid;gap:6px"},h("div",{style:"font-weight:600;font-size:14px"},"Signature"),pad.el),
      err,
      h("div",{class:"row end"},
        h("button",{class:"btn",onclick:()=>pad.clear()},"Clear"),
        h("button",{class:"btn",onclick:close},"Cancel"),
        go)
    ].filter(Boolean));
    go.addEventListener("click",async()=>{
      err.textContent="";
      let rec;
      if(walk){
        const f=first.value.trim(),l=last.value.trim(),c=coName.value.trim();
        if(!f||!l){err.textContent="Enter your first name and surname.";return;}
        if(!c){err.textContent="Enter your company name.";return;}
        rec={personId:"w-"+slug(c)+"-"+slug(f+" "+l),company:c,companyId:"w-"+slug(c),name:fullName({f,l}),role:role.value.trim(),walkIn:true};
      }else{
        rec={personId:p.id,company:opts.company,companyId:opts.companyId,name:fullName(p),role:p.r||"",walkIn:false};
      }
      if(!tin.value){err.textContent="Enter your time in.";return;}
      if(!pad.isValid()){err.textContent="Sign in the box before you sign in.";return;}
      if(S.date!==S.today){err.textContent="Switch back to today to sign in.";return;}
      if(!lite()&&recFor(rec.personId)){err.textContent="This person is already signed in today.";return;}
      go.disabled=true;
      if(lite()){
        try{ const ex=await S.db.doc("attendance/"+S.today+"_"+S.project+"_"+rec.personId).get(); if(ex&&ex.exists){ err.textContent=rec.name+" is already signed in today. Use Sign out to leave site."; go.disabled=false; return; } }catch(e){ /* offline: the database refuses a second sign-in anyway */ }
      }
      const doc={...rec,date:S.today,day:dayName(S.today),project:S.project,projectName:proj.name,area:areaSel?areaSel.value:"",timeIn:tin.value,timeOut:"",signedAt:new Date().toISOString()};
      const docId=S.today+"_"+S.project+"_"+rec.personId;
      /* A retry after a dropped signal may find the signature already saved (contractors cannot overwrite it): carry on to the attendance record */
      let queued=false;
      const ok=await safeWrite(async()=>{ const rs=await writeOrQueue(async()=>{
        try{ await S.db.doc("sigs/"+docId).set({date:S.today,sig:pad.value()}); }   /* signatures are kept apart so only supervisors can read them */
        catch(e){ if(!(e&&String(e.code||"").includes("permission-denied"))) throw e; }
        try{ await S.db.doc("attendance/"+docId).set(doc); }
        catch(e){
          if(e&&String(e.code||"").includes("permission-denied")){
            let ex=false; try{ const s=await S.db.doc("attendance/"+docId).get(); ex=!!(s&&s.exists); }catch(_){}
            if(ex){ const a=new Error("already"); a.already=true; throw a; }
          }
          throw e;
        }
      },"sign-in for "+rec.name); queued=rs==="queued"; },null);
      if(ok) toast(queued?"No connection. Saved on this phone and will send when your signal returns. Do not sign in again.":"Signed in: "+rec.name);
      if(ok&&lite()) S.liteOpen.at=0;
      if(ok) close();
      else go.disabled=false;
    });
  });
}

function sheetSignOut(r){
  openSheet((sheet,close)=>{
    const tout=h("input",{type:"time",id:"tout",value:r.date===S.today?nowHM():""});
    const err=h("div",{class:"err",role:"alert"});
    const go=h("button",{class:"btn dark"},"Sign out");
    sheet.append(...[
      h("h2",null,r.name,h("small",null,(r.projectName||"")+"  ·  "+r.company+"  ·  In at "+r.timeIn)),
      r.date!==S.today?h("div",{class:"banner warn"},"This entry is from "+dateLong(r.date)+". Enter the time the person actually left site."):null,
      h("label",{class:"f",for:"tout"},"Time out",tout),
      err,
      h("div",{class:"row end"},h("button",{class:"btn",onclick:close},"Cancel"),go)
    ].filter(Boolean));
    /* soon after signing in, ask once more: this stops accidental sign-outs (site team are not asked) */
    if(!S.isAdmin&&r.date===S.today){
      const t0=r.signedAt?Date.parse(r.signedAt):NaN;
      const mins=isFinite(t0)?Math.round((Date.now()-t0)/60000):null;
      if(mins!==null&&mins<120){
        const ago=mins<60?mins+" minute"+(mins===1?"":"s"):Math.floor(mins/60)+" h "+(mins%60)+" min";
        sheet.insertBefore(h("div",{class:"banner warn",role:"alert"},"You signed in at "+r.timeIn+" ("+ago+" ago). Are you sure you are leaving site?"),sheet.querySelector("label.f"));
        go.textContent="Yes, I am leaving site";
      }
    }
    go.addEventListener("click",async()=>{
      if(!tout.value){err.textContent="Enter your time out.";return;}
      if(tout.value<r.timeIn){err.textContent="Time out is earlier than time in ("+r.timeIn+").";return;}
      go.disabled=true; err.textContent="";
      const stamp={timeOut:tout.value,outAt:new Date().toISOString()};
      if(S.isAdmin||S.isSuper) stamp.outBy=(S.B&&S.B.email)||"site team";
      let res;
      try{ res=await writeOrQueue(()=>S.db.doc("attendance/"+r._id).update(stamp),"sign-out for "+r.name); }
      catch(e){ go.disabled=false; await explainSignOutFail(e,r,sheet,close,err); return; }
      if(lite()){ S.liteOpen.rows=S.liteOpen.rows.filter(x=>x._id!==r._id); S.liteOpen.at=0; }
      showSignOutDone(sheet,close,r,stamp.timeOut,res==="queued");
    });
  });
}
/* the "it worked" (or "NOT sent yet") screen: big and clear so the person, and anyone watching, can see what happened */
function showSignOutDone(sheet,close,r,timeOut,queued){
  const now=new Date(), ss=hm(now.toISOString())+":"+String(now.getSeconds()).padStart(2,"0");
  const box=queued
    ?h("div",{style:"background:var(--warn-bg);color:var(--warn);border-radius:12px;padding:22px;text-align:center;display:grid;gap:8px",role:"alert"},
        h("div",{style:"font-size:22px;font-weight:800"},"NOT SENT YET"),
        h("div",null,"No connection. Your sign-out is saved on this phone only and will send when your signal returns."),
        h("div",{style:"font-weight:700"},"Keep this page open. Do not sign out again. Try switching Wi-Fi off and using mobile data."))
    :h("div",{style:"background:var(--good-bg);color:var(--good);border-radius:12px;padding:22px;text-align:center;display:grid;gap:6px",role:"status"},
        h("div",{style:"font-size:34px;line-height:1"},"✓"),
        h("div",{style:"font-size:22px;font-weight:800"},"Signed out"),
        h("div",{style:"font-weight:700"},r.name),
        h("div",null,r.company+"  ·  Time out "+timeOut),
        h("div",{class:"small"},"Saved on the site system at "+ss));
  sheet.replaceChildren(box,h("div",{class:"row end",style:"margin-top:14px"},h("button",{class:"btn primary",onclick:close},"Done")));
}
/* a failed sign-out: say what really happened instead of a vague "no permission" */
async function explainSignOutFail(e,r,sheet,close,err){
  const c=String((e&&e.code)||"");
  if(S.db&&(c.includes("permission-denied")||c.includes("failed-precondition")||c.includes("not-found"))){
    let doc=null,known=false;
    try{ const sn=await S.db.doc("attendance/"+r._id).get(); known=true; doc=sn&&sn.exists?sn.data():null; }catch(_){}
    if(known&&!doc){ err.textContent="No sign-in was found for "+r.name+" today. Ask the site team."; if(lite()){S.liteOpen.at=0; fetchLiteOpen(true);} return; }
    if(known&&doc&&doc.timeOut){
      if(lite()){ S.liteOpen.rows=S.liteOpen.rows.filter(x=>x._id!==r._id); S.liteOpen.at=0; fetchLiteOpen(true); }
      const how=outNote(doc);
      sheet.replaceChildren(
        h("div",{style:"background:var(--sunk);border:1px solid var(--line);border-radius:12px;padding:22px;text-align:center;display:grid;gap:8px",role:"status"},
          h("div",{style:"font-size:20px;font-weight:800"},"Already signed out"),
          h("div",{style:"font-weight:700"},r.name),
          h("div",null,"Signed out at "+doc.timeOut+" today."),
          how?h("div",{class:"small"},how+"."):null,
          h("div",{class:"small"},"Nothing more to do. If that is wrong, tell the site team.")),
        h("div",{class:"row end",style:"margin-top:14px"},h("button",{class:"btn primary",onclick:close},"Close")));
      return;
    }
    if(known&&doc){ err.textContent="This phone was refused when signing you out. Close the page, open it again and try once more. If it still fails, tell the site team."; return; }
  }
  err.textContent="Could not reach the system. Check your signal (try switching Wi-Fi off and using mobile data) and tap again. You are NOT signed out yet.";
}

/* ---------- Sign in pane ---------- */
function renderSign(){
  const pane=$("#pane-sign"); pane.replaceChildren();
  if(S.date!==S.today){
    pane.append(h("div",{class:"banner warn"},"You are viewing "+dateLong(S.date)+". Signing in is only for today."),
      h("button",{class:"btn primary",onclick:()=>{S.date=S.today;subscribeAtt();render();}},"Go to today"));
    return;
  }
  /* step 1: project */
  if(S.project&&!projById(S.project)&&S.loaded.projects) S.project=null;
  if(!S.project){
    pane.append(h("h2",null,"Which project are you on?"));
    if(!S.projects.length&&S.projectsOffline) pane.append(h("div",{class:"card empty"},h("b",null,"Cannot reach the sign-in system."),h("br"),"This phone is not getting through to the database, even though the signal may be fine. Try switching Wi-Fi off and using mobile data (or the other way round), turn off any VPN, private relay or ad blocker, then reload.",h("br"),h("button",{class:"btn primary",style:"margin-top:12px",onclick:()=>location.reload()},"Try again")));
    else if(!S.projects.length) pane.append(h("div",{class:"card empty"},S.loaded.projects?"No projects are set up yet.":"Loading projects...",h("br"),S.isAdmin&&S.loaded.projects?"Open Setup to add them.":""));
    S.projects.forEach(p=>pane.append(h("button",{class:"projbtn",onclick:()=>{S.project=p.id;S.company="";S.q="";S.view="";render();}},h("b",{text:p.name}),h("span",{"aria-hidden":"true"},"›"))));
    return;
  }
  const proj=projById(S.project);
  pane.append(h("div",{class:"card pad row",style:"justify-content:space-between"},
    h("div",null,h("div",{class:"muted small"},"Project"),h("b",{style:"font:700 24px/1 var(--display)",text:proj.name})),
    S.projects.length>1?h("button",{class:"btn sm",onclick:()=>{S.project=null;render();}},"Change project"):null));
  /* step 2: sign in or out */
  const seg=h("div",{class:"seg",role:"group","aria-label":"Action"},
    h("button",{"aria-pressed":String(S.mode==="in"),onclick:()=>{S.mode="in";S.q="";renderSign();}},"Sign in"),
    h("button",{"aria-pressed":String(S.mode==="out"),onclick:()=>{S.mode="out";S.q="";renderSign();}},"Sign out"));
  pane.append(seg);
  if(S.mode==="out") return renderSignOut(pane);
  if(!S.roster.length && S.loaded.roster){
    pane.append(h("div",{class:"card empty"},"No contractors are set up yet.",h("br"),S.isAdmin?"Open Setup to add them.":"Ask the site team to add your company."));
  }
  const sel=h("select",{id:"co","aria-label":"Company",onchange:e=>{S.company=e.target.value;S.q="";renderSign();}},
    h("option",{value:""},"Choose your company"),
    ...S.roster.map(c=>h("option",{value:c.id,selected:c.id===S.company},c.name)));
  pane.append(h("div",{class:"card pad",style:"display:grid;gap:12px"},
    h("h2",null,"Who are you signing in for?"),
    h("label",{class:"f",for:"co"},"Company",sel)));
  const co=coById(S.company);
  if(co){
    const inCount=lite()?0:co.people.filter(p=>recFor(p.id)).length;
    const q=h("input",{type:"search",id:"q",placeholder:"Search name",value:S.q,"aria-label":"Search names",autocomplete:"off"});
    const listBox=h("div",{class:"card"});
    q.addEventListener("input",()=>{S.q=q.value;drawList();});
    function drawList(){
      listBox.replaceChildren();
      const term=S.q.trim().toLowerCase();
      const ppl=co.people.filter(p=>!term||fullName(p).toLowerCase().includes(term))
        .sort((a,b)=>(fullName(a)).localeCompare(fullName(b)));
      const wrap=h("div",{class:"list"});
      ppl.forEach(p=>{
        const r=lite()?null:recFor(p.id);
        const meta=h("div",{class:"meta"},p.r?h("span",{class:"tag",text:p.r}):null,numTag(p));
        let right;
        if(!r) right=h("span",{class:"pill out",text:"Tap to sign in"});
        else if(!r.timeOut) right=h("span",{class:"pill in",text:"In "+r.timeIn+" · sign out"});
        else right=h("span",{class:"pill out",text:r.timeIn+"–"+r.timeOut});
        const row=h("button",{class:"person",onclick:()=>{
          if(!S.canWrite){toast("Read only.");return;}
          if(!r) sheetSignIn({company:co.name,companyId:co.id,person:p});
          else if(!r.timeOut) sheetSignOut(r);
          else toast(r.name+" has already signed out today.");
        }},h("div",{class:"who"},h("div",{class:"nm",text:fullName(p)}),meta),right);
        wrap.append(row);
      });
      if(!ppl.length) wrap.append(h("div",{class:"empty"},"No match for that search."));
      listBox.append(wrap);
    }
    drawList();
    pane.append(
      h("div",{class:"row",style:"justify-content:space-between"},
        h("h3",null,co.name),lite()?null:h("span",{class:"muted small",text:inCount+" of "+co.people.length+" signed in"})),
      q,listBox);
  }
  pane.append(h("p",{class:"muted small",style:"text-align:center;margin:14px 0 0"},"Can't find your name? Ask the site team to add you."));
}
function renderSignOut(pane){
  if(lite()) fetchLiteOpen(false,15000); /* fresh list each time the tab is opened */
  const here=(lite()?(S.liteOpen.proj===S.project?S.liteOpen.rows:[]):S.att.filter(a=>a.project===S.project&&!a.timeOut)).slice().sort((a,b)=>a.name.localeCompare(b.name));
  const q=h("input",{type:"search",id:"q",placeholder:"Search your name or company",value:S.q,"aria-label":"Search people on site",autocomplete:"off"});
  const box=h("div",{class:"card"});
  q.addEventListener("input",()=>{S.q=q.value;draw();});
  function draw(){
    box.replaceChildren();
    const t=S.q.trim().toLowerCase();
    const f=here.filter(r=>!t||(r.name+" "+r.company).toLowerCase().includes(t));
    const wrap=h("div",{class:"list"});
    f.forEach(r=>wrap.append(h("button",{class:"person",onclick:()=>{
        if(!S.canWrite){toast("Read only.");return;}
        sheetSignOut(r);}},
      h("div",{class:"who"},h("div",{class:"nm",text:r.name}),h("div",{class:"meta"},h("span",{text:r.company}))),
      h("span",{class:"pill in",text:"In "+r.timeIn}))));
    if(!f.length) wrap.append(h("div",{class:"empty"},lite()&&S.liteOpen.loading&&!S.liteOpen.at?"Loading...":here.length?"No match for that search.":"Nobody is signed in on this project yet."));
    box.append(wrap);
  }
  draw();
  pane.append(h("div",{class:"row",style:"justify-content:space-between"},h("h2",null,"Leaving site?"),h("span",{class:"muted small",text:here.length+" on site"})),
    h("div",{class:"muted small"},"Find your name, tap it and confirm your time out."),q,box,
    lite()?h("div",{class:"row",style:"margin-top:10px"},h("button",{class:"btn sm",onclick:()=>fetchLiteOpen(true)},"Refresh list")):null);
}

/* ---------- On site (today list) ---------- */
function dateBar(){
  if(!S.isAdmin) return null;
  const inp=h("input",{type:"date",id:"dpick",value:S.date,max:S.today,"aria-label":"Date",onchange:e=>{if(!e.target.value)return;S.date=e.target.value;subscribeAtt();render();}});
  return h("div",{class:"row"},h("div",{style:"flex:1;min-width:150px"},inp),
    S.date!==S.today?h("button",{class:"btn sm",onclick:()=>{S.date=S.today;subscribeAtt();render();}},"Today"):null);
}
function renderList(){
  const pane=$("#pane-list"); pane.replaceChildren();
  const rows=att();
  const on=rows.filter(r=>!r.timeOut).length;
  pane.append(h("div",{class:"row",style:"justify-content:space-between"},
    h("h2",null,S.date===S.today?"On site today":"On site "+dateLong(S.date)),
    h("span",{class:"pill in",text:on+" here now"})));
  if(S.date===S.today) pane.append(h("button",{class:"btn danger",style:"border-width:2px;font-weight:700",onclick:openRollCall},"Emergency roll call"));
  const db=dateBar(); if(db) pane.append(db);
  const pb=projBar(); if(pb) pane.append(pb);
  const teamMode=S.listBy==="team"&&viewId()!=="all";
  if(viewId()!=="all"){S.tproj=viewId(); ensureAlloc();}
  if(viewId()!=="all") pane.append(h("div",{class:"seg",role:"group","aria-label":"Group by"},
    h("button",{"aria-pressed":String(!teamMode),onclick:()=>{S.listBy="company";render();}},"By company"),
    h("button",{"aria-pressed":String(teamMode),onclick:()=>{S.listBy="team";render();}},"By team and area")));
  function listGroups(f){
    if(!teamMode) return groupByCompany(f);
    const gs=(A.doc&&A.doc.groups)||[]; if(S.date!==S.today||!gs.length) return groupByCompany(f);
    const by=new Map(f.map(r=>[r.personId,r])); const used=new Set(); const out=[];
    gs.forEach((g,i)=>{
      const ids=(g.sup?[g.sup.id]:[]).concat((g.m||[]).map(x=>x.id)); ids.forEach(x=>used.add(x));
      const rs=ids.map(x=>by.get(x)).filter(Boolean);
      if(rs.length) out.push({name:g.name||g.area||("Team "+(i+1)),sub:(g.name&&g.area?g.area+" · ":"")+(g.sup?"Supervisor: "+g.sup.n:""),rows:rs});
    });
    const rest=f.filter(r=>!used.has(r.personId)); if(rest.length) out.push({name:"Not in a team",sub:"",rows:rest.sort(cmpName)});
    return out;
  }
  const q=h("input",{type:"search",id:"lq",placeholder:"Search name or company","aria-label":"Search the list",value:S.listQ,autocomplete:"off"});
  const out=h("div",{style:"display:flex;flex-direction:column;gap:14px"});
  q.addEventListener("input",()=>{S.listQ=q.value;draw();});
  pane.append(q,out);
  function draw(){
    out.replaceChildren();
    const t=S.listQ.trim().toLowerCase();
    const f=rows.filter(r=>!t||(r.name+" "+r.company).toLowerCase().includes(t));
    if(!f.length){out.append(h("div",{class:"card empty"},rows.length?"No match for that search.":"Nobody has signed in yet."));return;}
    listGroups(f).forEach(g=>{
      const inN=g.rows.filter(r=>!r.timeOut).length;
      const list=h("div",{class:"list"});
      g.rows.forEach(r=>{
        const actions=[];
        if(S.canWrite&&!r.timeOut&&(S.date===S.today||S.isAdmin)) actions.push(h("button",{class:"btn sm",onclick:()=>sheetSignOut(r)},S.date===S.today?"Sign out":"Set time out"));
        if(S.isAdmin&&r.timeOut) actions.push(h("button",{class:"btn sm",onclick:async()=>{await safeWrite(()=>S.db.doc("attendance/"+r._id).update({timeOut:"",outAt:"",outBy:""}),"Sign-out removed");}},"Undo out"));
        if(S.isAdmin&&r.walkIn&&!(coById(r.companyId)&&coById(r.companyId).people.some(p=>p.id===r.personId))) actions.push(h("button",{class:"btn sm",onclick:()=>addWalkInToRoster(r)},"Add to roster"));
        if(S.isAdmin) actions.push(h("button",{class:"btn sm danger",onclick:()=>confirmDelete(r)},"Delete"));
        list.append(h("div",{class:"person",style:"flex-wrap:wrap"},
          h("div",{class:"who"},h("div",{class:"nm",text:r.name}),
            h("div",{class:"meta"},numOf(r)?h("span",{class:"tag",text:"No. "+numOf(r)}):null,r.role?h("span",{class:"tag",text:r.role}):null,r.walkIn?h("span",{class:"tag",text:"Not on list"}):null,viewId()==="all"&&r.project?h("span",{class:"tag",text:r.projectName||projName(r.project)}):null,r.area?h("span",{class:"tag",text:r.area}):null)),
          h("div",{style:"display:flex;flex-direction:column;align-items:flex-end;gap:4px"},
            h("span",{class:"pill "+(r.timeOut?"out":"in"),text:r.timeOut?"Out":"On site"}),
            h("span",{class:"times",text:r.timeIn+" – "+(r.timeOut||"…")}),S.isAdmin&&outNote(r)?h("span",{class:"muted small",style:"text-align:right",text:outNote(r)}):null),
          S.sigs[r._id]?sigSVG(S.sigs[r._id]):null,
          actions.length?h("div",{class:"row end",style:"width:100%"},actions):null));
      });
      out.append(h("div",{class:"card group"},h("div",{class:"grouphead"},h("h3",null,g.name),h("span",null,(g.sub?g.sub+" · ":"")+inN+" on site · "+g.rows.length+" signed in")),list));
    });
  }
  draw();
}
function confirmDelete(r){
  openSheet((sheet,close)=>{
    const go=h("button",{class:"btn danger"},"Delete entry");
    sheet.append(h("h2",null,"Delete this entry?",h("small",null,r.name+" · "+r.company+" · in at "+r.timeIn)),
      h("div",{class:"row end"},h("button",{class:"btn",onclick:close},"Keep it"),go));
    go.addEventListener("click",async()=>{go.disabled=true;const ok=await safeWrite(()=>S.db.doc("attendance/"+r._id).delete(),"Entry deleted");if(ok)close();else go.disabled=false;});
  });
}
async function addWalkInToRoster(r){
  let co=S.roster.find(c=>slug(c.name)===slug(r.company));
  const parts=r.name.split(" ");const f=parts.shift()||"",l=parts.join(" ");
  const person={id:"n"+Date.now().toString(36),f,l,r:r.role||"",n:""};
  if(co){
    const people=co.people.concat([person]);
    await safeWrite(()=>S.db.doc("roster/"+co.id).update({people}),"Added to "+co.name+" roster");
  }else{
    const id=slug(r.company);
    await safeWrite(()=>S.db.doc("roster/"+id).set({name:r.company,order:S.roster.length+1,people:[person]}),"Created "+r.company+" and added "+r.name);
  }
}

/* ---------- Emergency roll call ---------- */
function rollRows(){return viewRows().filter(r=>!r.timeOut&&r.date===S.today);}
function rollText(){
  const rows=rollRows(); const v=viewId();
  const lines=["EMERGENCY ROLL CALL","Okee Electrics - "+(v==="all"?"All projects":projName(v))+" - "+dateLong(S.today)+" "+nowHM(),"On site now: "+rows.length,""];
  groupByCompany(rows).forEach(g=>{lines.push(g.name.toUpperCase()+" ("+g.rows.length+")");g.rows.forEach(r=>lines.push("  [ ] "+r.name+(numOf(r)?" (No. "+numOf(r)+")":"")+(r.area?" ("+r.area+")":"")+"  in "+r.timeIn));lines.push("");});
  return lines.join("\n");
}
function openRollCall(){
  const ov=h("div",{class:"roll",role:"dialog","aria-modal":"true","aria-label":"Emergency roll call"});
  const close=()=>{S.onData=null;ov.remove();};
  const draw=()=>{
    const rows=rollRows(); const v=viewId();
    const ok=rows.filter(r=>S.muster.has(r._id)).length;
    ov.replaceChildren(
      h("div",{class:"rbar"},h("div",{class:"rbar-in"},
        h("div",null,h("h2",null,"Emergency roll call"),h("div",{class:"small",text:(v==="all"?"All projects":projName(v))+" · "+nowHM()})),
        h("div",{style:"text-align:right"},h("div",{class:"big",text:ok+" / "+rows.length}),h("div",{class:"small",style:"white-space:nowrap"},"accounted")),
        h("button",{class:"btn sm",onclick:close},"Close"))),
      h("div",{class:"rbody"},
        h("div",{class:"row"},
          h("button",{class:"btn sm",onclick:()=>{S.muster.clear();draw();}},"Clear ticks"),
          h("button",{class:"btn sm",onclick:async()=>{try{await navigator.clipboard.writeText(rollText());toast("List copied");}catch(e){showText(rollText());}}},"Copy list"),
          h("span",{class:"muted small"},"Ticks stay on this phone only.")),
        rows.length?groupByCompany(rows).map(g=>{
          const gok=g.rows.filter(r=>S.muster.has(r._id)).length;
          return h("div",{class:"card group"},h("div",{class:"grouphead"},h("h3",null,g.name),h("span",null,gok+" of "+g.rows.length+" accounted for")),
            h("div",{class:"list"},...g.rows.map(r=>h("div",{class:"person"},
              h("button",{class:"tick","aria-pressed":String(S.muster.has(r._id)),"aria-label":"Accounted for: "+r.name,onclick:()=>{S.muster.has(r._id)?S.muster.delete(r._id):S.muster.add(r._id);draw();}},"\u2713"),
              h("div",{class:"who"},h("div",{class:"nm",style:"font-size:18px",text:r.name}),
                h("div",{class:"meta"},r.role?h("span",{class:"tag",text:r.role}):null,v==="all"&&r.projectName?h("span",{class:"tag",text:r.projectName}):null,r.area?h("span",{class:"tag",text:r.area}):null)),
              h("span",{class:"times",text:"In "+r.timeIn})))));
        }):h("div",{class:"card empty"},"Nobody is signed in right now."))
    );
  };
  S.onData=draw; draw(); document.body.append(ov); ov.scrollTop=0;
}

/* ---------- Summary (site team) ---------- */

/* ---------- PDF report ---------- */
function pdfAscii(t){return String(t==null?"":t).normalize("NFD").replace(/[̀-ͯ]/g,"").replace(/[^\x20-\x7E]/g,"?");}
async function makePdfBytes(opt){
  opt=Object.assign({group:true,teams:true,absent:true,disc:true},opt||{});
  const L=window.PDFLib; if(!L) return null;
  const {PDFDocument,StandardFonts,rgb}=L;
  const doc=await PDFDocument.create();
  const fR=await doc.embedFont(StandardFonts.Helvetica), fB=await doc.embedFont(StandardFonts.HelveticaBold);
  const MM=72/25.4, PW=210, PH=297;
  const absentData=(opt.absent&&S.roster.length)?absentGroups():[];
  let teamsData=null;
  if(opt.teams&&viewId()!=="all"&&S.db){ try{ const sn=await S.db.doc("config/alloc-"+viewId()+"-"+S.date).get(); if(sn&&sn.exists&&sn.data&&Array.isArray(sn.data().groups)&&sn.data().groups.length) teamsData=sn.data().groups; }catch(e){} }
  const rows=att(), v=viewId(), showProj=v==="all", hasArea=rows.some(r=>r.area), hasNum=rows.some(r=>numOf(r));
  const M=14,W=PW-2*M,RH=11;
  const C=(a)=>rgb(a[0]/255,a[1]/255,a[2]/255);
  const INK=[20,23,27],RED=[225,16,10],GREY=[90,98,108],LINE=[211,216,222],WHITE=[255,255,255],PALE=[238,240,243];
  const cols=[{k:"name",t:"Name",w:0}].concat(hasNum?[{k:"num",t:"No.",w:12}]:[]).concat(opt.group?[]:[{k:"co",t:"Company",w:30}]).concat([{k:"role",t:"Role",w:20}]).concat(hasArea?[{k:"area",t:"Area",w:22}]:[]).concat(showProj?[{k:"proj",t:"Project",w:18}]:[]).concat([{k:"in",t:"In",w:14},{k:"out",t:"Out",w:14},{k:"sig",t:"Signature",w:30}]);
  cols[0].w=W-cols.reduce((n,c)=>n+c.w,0);
  const xs=[];let xx=M;cols.forEach(c=>{xs.push(xx);xx+=c.w;});
  let pg=doc.addPage([PW*MM,PH*MM]), y=M;
  const Y=mm=>(PH-mm)*MM, X=mm=>mm*MM;
  const txt=(str,x,base,size,bold,col,right)=>{
    str=pdfAscii(str); const f=bold?fB:fR;
    const w=f.widthOfTextAtSize(str,size);
    pg.drawText(str,{x:right?X(x)-w:X(x),y:Y(base),size,font:f,color:C(col)});
  };
  const rect=(x,top,w,h,col)=>pg.drawRectangle({x:X(x),y:Y(top+h),width:X(w),height:h*MM,color:C(col)});
  const hline=(x1,x2,yy,col,th)=>pg.drawLine({start:{x:X(x1),y:Y(yy)},end:{x:X(x2),y:Y(yy)},thickness:th,color:C(col)});
  const fit=(t,w)=>{t=pdfAscii(t);const max=(w-3)*MM;if(fR.widthOfTextAtSize(t,9.5)<=max)return t;while(t.length>1&&fR.widthOfTextAtSize(t+"...",9.5)>max)t=t.slice(0,-1);return t+"...";};
  /* title block */
  try{
    const img=document.querySelector(".top-row img");
    if(img&&img.src){const png=await doc.embedPng(await (await fetch(img.src)).arrayBuffer()); pg.drawImage(png,{x:X(M),y:Y(y+14.6),width:12*MM,height:14.6*MM});}
  }catch(e){}
  txt("DAILY SITE ATTENDANCE RECORD",M+16,y+6,16,true,INK);
  txt((v==="all"?"All projects":projName(v))+"   |   "+dayName(S.date)+" "+dateLong(S.date),M+16,y+12.5,10.5,false,GREY);
  y+=19; hline(M,M+W,y,RED,2.2); y+=7;
  let inN=rows.filter(r=>!r.timeOut).length, groups=groupByCompany(rows); const nCo=groups.length;
  if(!opt.group) groups=[{name:"All companies",rows:rows.slice().sort((a,b)=>String(a.name).localeCompare(String(b.name)))}];
  txt("Signed in: "+rows.length+"      "+(S.date<S.today?"No time out: ":"On site now: ")+inN+"      Signed out: "+(rows.length-inN)+"      Companies: "+nCo,M,y,10,true,INK);
  y+=6;
  const dc=opt.disc?discCounts(rows):[]; if(dc.length){ txt('By discipline:  '+dc.map(([k,n])=>k+' '+n).join('   |   '),M,y,8.5,false,GREY); y+=5; }
  const colHead=()=>{rect(M,y,W,7,PALE);cols.forEach((c,i)=>txt(c.t.toUpperCase(),xs[i]+1.5,y+4.8,8.5,true,GREY));y+=7;};
  const groupHead=(g,cont)=>{
    rect(M,y,W,8,INK); rect(M,y+8,W,0.7,RED);
    txt(g.name.toUpperCase()+(cont?"  (continued)":""),M+2,y+5.6,11,true,WHITE);
    txt(g.rows.filter(r=>!r.timeOut).length+" on site  |  "+g.rows.length+" signed in",M+W-2,y+5.5,9,false,WHITE,true);
    y+=8.7; colHead();
  };
  const sigDraw=(sig,bx,by,bw,bh)=>{
    let st=[];try{st=JSON.parse(sig||"[]");}catch(e){}
    const k=Math.min(bw/SIG_W,bh/SIG_H);
    st.forEach(s=>{
      if(!Array.isArray(s)||s.length<2) return;
      let d="M"+s[0][0]+" "+s[0][1]; for(let i=1;i<s.length;i++) d+=" L"+s[i][0]+" "+s[i][1];
      pg.drawSvgPath(d,{x:X(bx),y:Y(by),scale:k*MM,borderWidth:0.7,borderColor:C(INK),borderLineCap:L.LineCapStyle.Round});
    });
  };
  let anyWalk=false;
  groups.forEach(g=>{
    if(y+8.7+7+RH>PH-16){pg=doc.addPage([PW*MM,PH*MM]);y=M;}
    groupHead(g,false);
    g.rows.forEach(r=>{
      if(y+RH>PH-16){pg=doc.addPage([PW*MM,PH*MM]);y=M;groupHead(g,true);}
      if(r.walkIn) anyWalk=true;
      const vals={name:fit(r.name+(r.walkIn?" *":""),cols[0].w),num:fit(numOf(r),12),co:fit(r.company||"",30),role:fit(r.role||"",20),area:fit(r.area||"",22),proj:fit(r.projectName||projName(r.project),18),in:r.timeIn||"",out:r.timeOut||"-"};
      cols.forEach((c,i)=>{ if(c.k!=="sig") txt(vals[c.k],xs[i]+1.5,y+6.6,9.5,false,(c.k==="out"&&!r.timeOut)?RED:INK); });
      const si=cols.length-1; sigDraw(S.sigs[r._id],xs[si]+1.5,y+1,cols[si].w-3,RH-2);
      hline(M,M+W,y+RH,LINE,0.6); y+=RH;
    });
    y+=5;
  });
  if(!groups.length) txt("Nobody signed in on this day.",M,y,10,false,GREY);
  if(anyWalk) txt("* Not on the company roster",M,Math.min(y+2,PH-20),8.5,false,GREY);

  /* teams and areas page */
  if (teamsData && teamsData.length) {
    const byId = new Map(rows.map(r => [r.personId, r]));
    const used = new Set(); teamsData.forEach(g => { if (g.sup) used.add(g.sup.id); (g.m || []).forEach(x => used.add(x.id)); });
    const loose = rows.filter(r => !used.has(r.personId));
    pg = doc.addPage([PW * MM, PH * MM]); y = M;
    txt('TEAMS AND AREAS', M, y + 6, 16, true, INK); y += 9;
    txt((v==="all"?"All projects":projName(v)) + '   |   ' + dayName(S.date) + ' ' + dateLong(S.date), M, y + 3, 10.5, false, GREY); y += 6; hline(M, M + W, y, RED, 2.2); y += 6;
    const TR = 7.5;
    const tcols = [{ t: 'Name', x: M + 1.5 }, { t: 'Company', x: M + 78 }, { t: 'No.', x: M + 118 }, { t: 'In', x: M + 138 }, { t: 'Out', x: M + 158 }];
    const trow = (nm, co, num, tin, tout, bold, red) => {
      if (y + TR > PH - 16) { pg = doc.addPage([PW * MM, PH * MM]); y = M; }
      txt(fit(nm, 76), tcols[0].x, y + 5.2, 9.5, bold, INK); txt(fit(co || '', 38), tcols[1].x, y + 5.2, 9.5, false, INK);
      txt(fit(num || '', 18), tcols[2].x, y + 5.2, 9.5, false, INK); txt(tin || '', tcols[3].x, y + 5.2, 9.5, false, INK); txt(tout || '', tcols[4].x, y + 5.2, 9.5, false, red ? RED : INK);
      hline(M, M + W, y + TR, LINE, 0.6); y += TR;
    };
    const thead = (title, right, grey) => {
      if (y + 8.7 + 7 + TR * 2 > PH - 16) { pg = doc.addPage([PW * MM, PH * MM]); y = M; }
      rect(M, y, W, 8, grey ? GREY : INK); rect(M, y + 8, W, 0.7, RED);
      txt(title.toUpperCase(), M + 2, y + 5.6, 11, true, WHITE); txt(right, M + W - 2, y + 5.5, 9, false, WHITE, true); y += 8.7;
      rect(M, y, W, 6, PALE); tcols.forEach(c => txt(c.t.toUpperCase(), c.x, y + 4.2, 8, true, GREY)); y += 6;
    };
    const line = (x, role) => {
      const r = byId.get(x.id);
      const num = r ? numOf(r) : '';
      trow(x.n + (role ? '  (' + role + ')' : ''), x.c || (r && r.company) || '', num, r ? (r.timeIn || '') : 'not signed in', r ? (r.timeOut || '-') : '', !!role, r && !r.timeOut);
    };
    teamsData.forEach((g, i) => {
      const n = (g.m || []).length + (g.sup ? 1 : 0);
      thead(g.name || g.area || ('Team ' + (i + 1)), (g.name && g.area ? g.area + '  |  ' : '') + (g.sup ? 'Supervisor: ' + g.sup.n + '  |  ' : '') + n + ' people', false);
      if (g.sup) line(g.sup, 'Supervisor');
      (g.m || []).forEach(x => line(x, ''));
      if (!n) trow('Nobody in this team', '', '', '', '', false, false);
      y += 5;
    });
    if (loose.length) {
      thead('Not in a team', loose.length + ' people', true);
      loose.forEach(r => trow(r.name, r.company, numOf(r), r.timeIn || '', r.timeOut || '-', false, !r.timeOut));
    }
  }

  /* not signed in page */
  if (absentData && absentData.length) {
    const total = absentData.reduce((n, g) => n + g.people.length, 0);
    const npg = () => { pg = doc.addPage([PW * MM, PH * MM]); y = M; };
    npg();
    txt('NOT SIGNED IN', M, y + 6, 16, true, INK); y += 9;
    txt(total + ' people on the company lists have not signed in on any project   |   ' + dayName(S.date) + ' ' + dateLong(S.date), M, y + 3, 9.5, false, GREY); y += 6; hline(M, M + W, y, RED, 2.2); y += 6;
    const AR = 7;
    const ahead = (g, cont) => {
      rect(M, y, W, 8, INK); rect(M, y + 8, W, 0.7, RED);
      txt(g.name.toUpperCase() + (cont ? '  (continued)' : ''), M + 2, y + 5.6, 11, true, WHITE); txt(g.people.length + ' not signed in', M + W - 2, y + 5.5, 9, false, WHITE, true); y += 8.7;
      rect(M, y, W, 6, PALE); txt('NAME', M + 1.5, y + 4.2, 8, true, GREY); txt('ROLE', M + 104, y + 4.2, 8, true, GREY); txt('NO.', M + 150, y + 4.2, 8, true, GREY); y += 6;
    };
    absentData.forEach(g => {
      if (y + 8.7 + 6 + AR * 2 > PH - 16) npg();
      ahead(g, false);
      g.people.forEach(p => {
        if (y + AR > PH - 16) { npg(); ahead(g, true); }
        txt(fit(p.name, 100), M + 1.5, y + 5, 9.5, false, INK); txt(fit(p.r || '', 44), M + 104, y + 5, 9.5, false, INK); txt(fit(p.num || '', 26), M + 150, y + 5, 9.5, false, INK);
        hline(M, M + W, y + AR, LINE, 0.6); y += AR;
      });
      y += 5;
    });
  }

  const pages=doc.getPages();
  pages.forEach((p,i)=>{pg=p;txt("Okee Electrics  |  Site Sign-In",M,PH-8,8,false,GREY);txt("Page "+(i+1)+" of "+pages.length+"  |  Created "+nowHM(),M+W,PH-8,8,false,GREY,true);});
  return await doc.save();
}
function askPdfOptions(){
  return new Promise(res=>{
    let saved={}; try{saved=JSON.parse(localStorage.getItem("si.pdfopts")||"{}");}catch(e){}
    const o=Object.assign({group:true,teams:true,absent:true,disc:true},saved);
    let done=false; const fin=v=>{ if(done) return; done=true; res(v); };
    const items=[["group","Group by company","Off = one list of everyone with a Company column"],["disc","Discipline counts","The 'By discipline' line at the top"],["teams","Teams and areas page","Only when teams are set up for the day"],["absent","Not signed in page","People on the company lists who have not signed in"]];
    const boxes={};
    const close=openSheet((sheet,close)=>{
      sheet.append(h("h2",null,"Create PDF",h("small",null,"Choose what to include in the report.")));
      items.forEach(([k,t,d])=>{
        const cb=h("input",{type:"checkbox",id:"po-"+k}); cb.checked=!!o[k]; boxes[k]=cb;
        sheet.append(h("label",{style:"display:flex;gap:12px;align-items:flex-start;padding:10px 0;border-bottom:1px solid var(--line,#ddd)",for:"po-"+k},cb,h("span",null,h("div",{style:"font-weight:600"},t),h("div",{class:"muted small"},d))));
      });
      sheet.append(h("div",{class:"row end",style:"margin-top:14px"},
        h("button",{class:"btn",onclick:()=>{close();fin(null);}},"Cancel"),
        h("button",{class:"btn primary",onclick:()=>{const v={}; items.forEach(([k])=>v[k]=boxes[k].checked); try{localStorage.setItem("si.pdfopts",JSON.stringify(v));}catch(e){} close(); fin(v);}},"Create PDF")));
    });
    document.addEventListener("pointerdown",function f(e){ if(done){document.removeEventListener("pointerdown",f);return;} if(e.target&&e.target.classList&&e.target.classList.contains("scrim")){ fin(null); } },true);
  });
}
function summaryText(){
  const rows=att(); const lines=[];
  lines.push("DAILY SITE ATTENDANCE RECORD");
  lines.push((viewId()==="all"?"All projects":projName(viewId()))+" - "+dayName(S.date)+" "+dateLong(S.date));
  lines.push("Signed in: "+rows.length+" | On site now: "+rows.filter(r=>!r.timeOut).length+" | Signed out: "+rows.filter(r=>r.timeOut).length+" | Companies: "+new Set(rows.map(r=>r.company)).size);
  lines.push("");
  groupByCompany(rows).forEach(g=>{
    lines.push(g.name.toUpperCase()+" ("+g.rows.length+")");
    g.rows.forEach(r=>lines.push("  "+r.name+(numOf(r)?" (No. "+numOf(r)+")":"")+(r.area?" ("+r.area+")":"")+(viewId()==="all"&&r.projectName?" {"+r.projectName+"}":"")+"  "+r.timeIn+" - "+(r.timeOut||"not signed out")));
    lines.push("");
  });
  return lines.join("\n");
}
function csvText(){
  const esc=v=>{v=String(v==null?"":v);return /[",\n]/.test(v)?'"'+v.replace(/"/g,'""')+'"':v;};
  const head=["Date","Day","Project","Area","Company","Name","Clock no.","Role","Time in","Time out","Signed out by","Not on roster"];
  const out=[head.map(esc).join(",")];
  groupByCompany(att()).forEach(g=>g.rows.forEach(r=>out.push([r.date,r.day,r.projectName||projName(r.project),r.area||"",r.company,r.name,numOf(r),r.role,r.timeIn,r.timeOut,outNote(r),r.walkIn?"Yes":""].map(esc).join(","))));
  return "﻿"+out.join("\r\n");
}
function renderSummary(){
  const pane=$("#pane-summary"); pane.replaceChildren();
  const rows=att();
  const inN=rows.filter(r=>!r.timeOut).length, outN=rows.length-inN;
  const groups=groupByCompany(rows);
  const open=S.date<S.today?inN:0;
  pane.append(h("h2",null,"Daily summary"));
  const db=dateBar(); if(db) pane.append(db);
  const pb=projBar(); if(pb) pane.append(pb);
  const stale=staleRows();
  if(stale.length){
    const byDate=new Map(); stale.forEach(r=>{if(!byDate.has(r.date))byDate.set(r.date,[]);byDate.get(r.date).push(r);});
    const card=h("div",{class:"card group",style:"border-color:var(--bad)"},
      h("div",{class:"grouphead",style:"background:var(--bad)"},h("h3",null,"Forgotten sign-outs"),h("span",null,stale.length+" to fix")));
    const list=h("div",{class:"list"});
    byDate.forEach((rows,d)=>{
      list.append(h("div",{class:"muted small",style:"padding:10px 14px 0;font-weight:700"},dayName(d)+" "+dateLong(d)));
      rows.forEach(r=>list.append(h("div",{class:"person",style:"min-height:56px"},
        h("div",{class:"who"},h("div",{class:"nm",text:r.name}),h("div",{class:"meta"},h("span",{text:r.company}),r.projectName?h("span",{class:"tag",text:r.projectName}):null,h("span",{text:"In "+r.timeIn}))),
        S.canWrite?h("button",{class:"btn sm",onclick:()=>sheetSignOut(r)},"Set time out"):null)));
    });
    card.append(list); pane.append(card);
  }
  pane.append(h("div",{class:"tiles"},
    h("div",{class:"card tile t-total"},h("b",{text:rows.length}),h("span",null,"Signed in")),
    h("div",{class:"card tile t-in"},h("b",{text:inN}),h("span",null,S.date<S.today?"No time out":"On site now")),
    h("div",{class:"card tile"},h("b",{text:outN}),h("span",null,"Signed out")),
    h("div",{class:"card tile"},h("b",{text:groups.length}),h("span",null,"Companies"))));
  if(open) pane.append(h("div",{class:"banner warn"},open+" "+(open===1?"person has":"people have")+" no time out recorded for this day."));
  const walk=rows.filter(r=>r.walkIn).length;
  if(walk) pane.append(h("div",{class:"banner warn"},walk+" "+(walk===1?"person is":"people are")+" not on a roster. Check the On site tab."));
  const tail=[];
  if(!rows.length){pane.append(h("div",{class:"card empty"},"Nobody has signed in on "+dateLong(S.date)+"."));}
  else{
    const max=Math.max(...groups.map(g=>g.rows.length));
    const bars=h("div",{class:"bars"});
    groups.slice().sort((a,b)=>b.rows.length-a.rows.length||a.name.localeCompare(b.name)).forEach(g=>{
      const gi=g.rows.filter(r=>!r.timeOut).length, go=g.rows.length-gi;
      const ins=g.rows.map(r=>r.timeIn).sort()[0];
      const isOpen=S.sumOpen.has(g.name);
      bars.append(h("button",{type:"button",class:"bar","aria-expanded":String(isOpen),style:"width:100%;text-align:left;background:none;border:0;padding:0;cursor:pointer;font:inherit;color:inherit",
        onclick:()=>{ if(S.sumOpen.has(g.name)) S.sumOpen.delete(g.name); else S.sumOpen.add(g.name); render(); }},
        h("div",null,h("div",{class:"nm",text:(isOpen?"▾ ":"▸ ")+g.name}),h("div",{class:"muted small",text:"First in "+ins}),h("div",{class:"muted small",text:discCounts(g.rows).map(([k,n])=>k+" "+n).join(" · ")})),
        h("div",{class:"track",role:"img","aria-label":g.name+": "+gi+" on site, "+go+" signed out"},
          h("div",{class:"seg-in",style:"width:"+(gi/max*100)+"%"}),h("div",{class:"seg-out",style:"width:"+(go/max*100)+"%"})),
        h("div",{class:"n",text:g.rows.length})));
      if(isOpen){
        const list=h("div",{class:"list",style:"margin:2px 0 10px;border:1px solid var(--line);border-radius:8px;overflow:hidden"});
        g.rows.forEach(r=>{
          const actions=[];
          if(S.canWrite&&!r.timeOut&&(S.date===S.today||S.isAdmin)) actions.push(h("button",{class:"btn sm",onclick:()=>sheetSignOut(r)},S.date===S.today?"Sign out":"Set time out"));
          if(S.isAdmin&&r.timeOut) actions.push(h("button",{class:"btn sm",onclick:async()=>{await safeWrite(()=>S.db.doc("attendance/"+r._id).update({timeOut:"",outAt:"",outBy:""}),"Sign-out removed");}},"Undo out"));
          list.append(h("div",{class:"person",style:"flex-wrap:wrap"},
            h("div",{class:"who"},h("div",{class:"nm",text:r.name}),h("div",{class:"meta"},numOf(r)?h("span",{class:"tag",text:"No. "+numOf(r)}):null,r.role?h("span",{class:"tag",text:discOf(r.role)}):null,viewId()==="all"&&r.projectName?h("span",{class:"tag",text:r.projectName}):null)),
            h("div",{style:"display:flex;flex-direction:column;align-items:flex-end;gap:4px"},h("span",{class:"pill "+(r.timeOut?"out":"in"),text:r.timeOut?"Out":"On site"}),h("span",{class:"times",text:r.timeIn+" – "+(r.timeOut||"…")}),S.isAdmin&&outNote(r)?h("span",{class:"muted small",style:"text-align:right",text:outNote(r)}):null),
            actions.length?h("div",{class:"row end",style:"width:100%"},actions):null));
        });
        bars.append(list);
      }
    });
    pane.append(h("div",{class:"card pad",style:"display:grid;gap:12px"},
      h("h3",null,"By contractor"),bars,
      h("div",{class:"legend"},h("span",null,h("i",{style:"background:var(--good)"}),S.date<S.today?"No time out":"On site"),h("span",null,h("i",{style:"background:var(--muted);opacity:.55"}),"Signed out"))));
    const dBars=h("div",{class:"bars"}); const dAll=discCounts(rows); const dMax=Math.max(...dAll.map(x=>x[1]));
    dAll.forEach(([k,n])=>{ const inD=rows.filter(r=>discOf(r.role)===k&&!r.timeOut).length;
      dBars.append(h("div",{class:"bar"},h("div",null,h("div",{class:"nm",text:k}),h("div",{class:"muted small",text:inD+(S.date<S.today?" no time out":" on site now")})),
        h("div",{class:"track",role:"img","aria-label":k+": "+n},h("div",{class:"seg-in",style:"width:"+(n/dMax*100)+"%"})),h("div",{class:"n",text:n}))); });
    pane.append(h("div",{class:"card pad",style:"display:grid;gap:12px"},h("h3",null,"By discipline"),dBars));
    const act=h("div",{class:"row"},
      h("button",{class:"btn primary",onclick:async()=>{
        try{await navigator.clipboard.writeText(summaryText());toast("Report copied");}
        catch(e){showText(summaryText());}}},"Copy report"),
      S.downloads?h("button",{class:"btn",onclick:async()=>{
        const opt=await askPdfOptions(); if(!opt) return;
        let blob=null; try{blob=await makePdfBytes(opt);}catch(e){console.error(e);}
        if(!blob){toast("PDF is not available right now.");return;}
        try{await S.downloads.save({filename:"site-attendance-"+(viewId()==="all"?"all":projName(viewId()))+"-"+S.date+".pdf",data:blob});toast("PDF ready");}
        catch(e){if(!e||e.code!=="declined")toast("Could not create the PDF.");}}},"Download PDF"):null,
      S.downloads?h("button",{class:"btn",onclick:async()=>{
        try{await S.downloads.save({filename:"site-attendance-"+(viewId()==="all"?"all":projName(viewId()))+"-"+S.date+".csv",data:csvText()});}
        catch(e){if(!e||e.code!=="declined")toast("Could not create the file.");}}},"Download CSV"):null);
    tail.push(h("div",{class:"row",style:"align-items:center;gap:10px"},h("span",{class:"muted small",text:"Sort names in each company by"}),
      h("div",{class:"seg",role:"group","aria-label":"Sort names by"},...[["time","Time in"],["first","First name"],["last","Surname"]].map(([id,label])=>
        h("button",{"aria-pressed":String(S.sortBy===id),onclick:()=>{S.sortBy=id;render();safeWrite(()=>S.db.doc("config/report").set({sort:id}));}},label)))));
    tail.push(act);
  }
  const ab=absentGroups();
  if(S.roster.length){
    const tot=ab.reduce((n,g)=>n+g.people.length,0);
    const card=h("div",{class:"card group"},h("div",{class:"grouphead",style:"background:var(--muted,#5b6770)"},h("h3",null,"Not signed in"),h("span",null,tot+" on the company lists")));
    if(!tot) card.append(h("div",{class:"muted small",style:"padding:12px 14px"},"Everyone on the company lists has signed in."));
    ab.forEach(g=>{ const d=h("details",{style:"border-top:1px solid var(--line)"},h("summary",{style:"padding:12px 14px;cursor:pointer;font-weight:700"},g.name+" ("+g.people.length+")"),
      h("div",{class:"list"},...g.people.map(p=>h("div",{class:"person"},h("div",{class:"who"},h("div",{class:"nm",text:p.name}),h("div",{class:"meta"},p.r?h("span",{class:"tag",text:p.r}):null,p.num?h("span",{class:"tag",text:"No. "+p.num}):null)))))); card.append(d); });
    pane.append(card);
  }
  pane.append(...tail);
}
function showText(t){
  openSheet((sheet,close)=>{
    const ta=h("textarea",{readonly:true,style:"width:100%;min-height:240px;font:13px/1.4 monospace;padding:10px;border:1.5px solid var(--line);border-radius:8px;background:var(--bg);color:var(--text)"});
    ta.value=t;
    sheet.append(h("h2",null,"Report","",h("small",null,"Select all and copy.")),ta,h("div",{class:"row end"},h("button",{class:"btn",onclick:close},"Close")));
    ta.focus();ta.select();
  });
}

/* ---------- Setup (site team) ---------- */
function renderSetup(){
  const pane=$("#pane-setup"); pane.replaceChildren();
  pane.append(h("h2",null,"Setup"));
  pane.append(projectsCard());
  pane.append(accessCard(), membersCard(), importCard(), numbersCard(), syncCard(), rolesCard());
  const box=h("div",{class:"card"});
  S.roster.forEach(co=>{
    const nf=h("input",{type:"text",placeholder:"First name","aria-label":"First name"});
    const nl=h("input",{type:"text",placeholder:"Surname","aria-label":"Surname"});
    const nr=h("input",{type:"text",placeholder:"Role (optional)","aria-label":"Role",style:"grid-column:1/-1"});
    const nn=h("input",{type:"text",placeholder:"Clock number (optional)","aria-label":"Clock number",inputmode:"numeric",autocomplete:"off",style:"grid-column:1/-1"});
    const people=h("div");
    const sq=h("input",{type:"search",placeholder:"Search "+co.name+" people","aria-label":"Search "+co.name+" people",autocomplete:"off"});
    sq.addEventListener("input",()=>{const t=sq.value.trim().toLowerCase();people.querySelectorAll(".rrow").forEach(r=>{r.hidden=!!t&&!r.dataset.n.includes(t);});});
    co.people.slice().sort((a,b)=>fullName(a).localeCompare(fullName(b))).forEach(p=>{
      people.append(h("div",{class:"rrow","data-n":fullName(p).toLowerCase()},h("span",null,fullName(p),p.r?" ":"",p.r?h("span",{class:"tag",text:p.r}):null,p.n?" ":"",numTag(p)),
        h("button",{class:"btn sm",onclick:()=>sheetEditPerson(co.id,p.id),"aria-label":"Edit "+fullName(p)},"Edit")));
    });
    box.append(h("details",{class:"co","data-id":co.id},
      h("summary",null,h("span",null,co.name),h("span",{class:"muted small",text:co.people.length+(co.people.length===1?" person":" people")})),
      h("div",{class:"inner"},
        h("div",{class:"row",style:"justify-content:space-between"},h("b",null,"Add a person"),
          h("button",{class:"btn sm",onclick:()=>sheetRenameCompany(co.id)},"Rename company")),
        h("div",{style:"display:grid;gap:8px;grid-template-columns:1fr 1fr"},nf,nl,nr,nn),
        h("button",{class:"btn sm primary",onclick:async()=>{
          const f=nf.value.trim(),l=nl.value.trim(); if(!f||!l){toast("Enter a first name and surname.");return;}
          const cur=coById(co.id); if(!cur)return;
          const p={id:"n"+Date.now().toString(36),f,l,r:nr.value.trim(),n:nn.value.trim()};
          await safeWrite(()=>S.db.doc("roster/"+co.id).update({people:cur.people.concat([p])}),"Added "+fullName(p));
        }},"Add person"),
        co.people.length>8?sq:null,
        people,
        h("button",{class:"btn sm danger",onclick:()=>confirmRemoveCompany(co)},"Remove company"))));
  });
  pane.append(h("h3",null,"Contractors"),box);
  const cn=h("input",{type:"text",id:"newco",placeholder:"New contractor name",autocomplete:"off"});
  pane.append(h("div",{class:"card pad",style:"display:grid;gap:10px"},h("label",{class:"f",for:"newco"},"Add a contractor",cn),
    h("div",{class:"row end"},h("button",{class:"btn sm primary",onclick:async()=>{
      const n=cn.value.trim(); if(!n){toast("Enter a company name.");return;}
      const id=slug(n); if(S.roster.some(c=>c.id===id)){toast("That company already exists.");return;}
      await safeWrite(()=>S.db.doc("roster/"+id).set({name:n,order:S.roster.length+1,people:[]}),"Added "+n);
    }},"Add contractor"))));
  /* keep open details open across live re-render */
}
function sheetEditPerson(coId,pid){
  const co0=coById(coId); const p0=co0&&co0.people.find(x=>x.id===pid); if(!p0) return;
  openSheet((sheet,close)=>{
    const f=h("input",{type:"text",id:"ef",value:p0.f||"",autocomplete:"off"});
    const l=h("input",{type:"text",id:"el",value:p0.l||"",autocomplete:"off"});
    const r=h("input",{type:"text",id:"er",value:p0.r||"",autocomplete:"off",placeholder:"e.g. GO, SPK, Spotter"});
    const n=h("input",{type:"text",id:"en",value:p0.n||"",autocomplete:"off",inputmode:"numeric",placeholder:"Optional"});
    const coSel=h("select",{id:"eco"},...S.roster.map(c=>h("option",{value:c.id,selected:c.id===coId},c.name)));
    const err=h("div",{class:"err",role:"alert"});
    const save=h("button",{class:"btn primary"},"Save changes");
    const del=h("button",{class:"btn danger"},"Remove person");
    sheet.append(h("h2",null,"Edit person",h("small",null,co0.name)),
      h("label",{class:"f",for:"ef"},"First name",f),h("label",{class:"f",for:"el"},"Surname",l),h("label",{class:"f",for:"er"},"Role (optional)",r),h("label",{class:"f",for:"en"},"Clock number",n),h("label",{class:"f",for:"eco"},"Company",coSel),err,
      h("div",{class:"row",style:"justify-content:space-between"},del,h("div",{class:"row"},h("button",{class:"btn",onclick:close},"Cancel"),save)));
    save.addEventListener("click",async()=>{
      const fv=f.value.trim(),lv=l.value.trim(); if(!fv||!lv){err.textContent="Enter a first name and surname.";return;}
      const cur=coById(coId); if(!cur){close();return;}
      save.disabled=true;
      const upd={...p0,f:fv,l:lv,r:r.value.trim(),n:n.value.trim()};
      const toId=coSel.value;
      if(toId!==coId){
        const dest=coById(toId); if(!dest){err.textContent="That company no longer exists.";save.disabled=false;return;}
        let ok=true;
        if(!dest.people.some(x=>x.id===pid)) ok=await safeWrite(()=>S.db.doc("roster/"+toId).update({people:dest.people.concat([upd])}),"Added "+fv+" "+lv+" to "+dest.name);
        if(ok) ok=await safeWrite(()=>S.db.doc("roster/"+coId).update({people:cur.people.filter(x=>x.id!==pid)}),"Moved "+fv+" "+lv+" to "+dest.name);
        if(ok) close(); else save.disabled=false;
        return;
      }
      const ok=await safeWrite(()=>S.db.doc("roster/"+coId).update({people:cur.people.map(x=>x.id===pid?upd:x)}),"Saved "+fv+" "+lv);
      if(ok) close(); else save.disabled=false;
    });
    let armed=false;
    del.addEventListener("click",async()=>{
      if(!armed){armed=true;del.textContent="Tap again to remove";return;}
      const cur=coById(coId); if(!cur){close();return;}
      del.disabled=true;
      const ok=await safeWrite(()=>S.db.doc("roster/"+coId).update({people:cur.people.filter(x=>x.id!==pid)}),"Removed "+fullName(p0));
      if(ok) close(); else del.disabled=false;
    });
  });
}
function sheetRenameCompany(coId){
  const co0=coById(coId); if(!co0) return;
  openSheet((sheet,close)=>{
    const n=h("input",{type:"text",id:"cn",value:co0.name,autocomplete:"off"});
    const err=h("div",{class:"err",role:"alert"});
    const save=h("button",{class:"btn primary"},"Save name");
    sheet.append(h("h2",null,"Rename company",h("small",null,"Earlier sign-ins keep the name they were made under.")),
      h("label",{class:"f",for:"cn"},"Company name",n),err,
      h("div",{class:"row end"},h("button",{class:"btn",onclick:close},"Cancel"),save));
    save.addEventListener("click",async()=>{
      const v=n.value.trim(); if(!v){err.textContent="Enter a company name.";return;}
      if(S.roster.some(c=>c.id!==coId&&c.name.toLowerCase()===v.toLowerCase())){err.textContent="Another company already has that name.";return;}
      save.disabled=true;
      const ok=await safeWrite(()=>S.db.doc("roster/"+coId).update({name:v}),"Renamed to "+v);
      if(ok) close(); else save.disabled=false;
    });
  });
}
function saveProjects(list,msg){return safeWrite(()=>S.db.doc("config/projects").set({list}),msg||"Saved");}
function projectsCard(){
  const card=h("div",{class:"card pad",style:"display:grid;gap:12px"});
  card.append(h("h3",null,"Projects and working areas"),
    h("div",{class:"muted small"},"Each project appears on the first Sign in screen. Add working areas to a project and people will be asked which area they are working in. Leave a project without areas to hide that question."));
  S.projects.forEach(p=>{
    const areas=h("div",{class:"row"});
    (p.areas||[]).forEach(a=>areas.append(h("button",{class:"tag",style:"min-height:32px;padding:4px 10px;font-size:13px","aria-label":"Remove area "+a,onclick:()=>saveProjects(S.projects.map(x=>x.id===p.id?{...x,areas:x.areas.filter(y=>y!==a)}:x),"Area removed")},a+"  ✕")));
    const ai=h("input",{type:"text",placeholder:"Add a working area","aria-label":"Add working area to "+p.name,autocomplete:"off"});
    card.append(h("div",{style:"border-top:1px solid var(--line);padding-top:12px;display:grid;gap:8px"},
      h("div",{class:"row",style:"justify-content:space-between"},h("b",{style:"font:700 20px/1 var(--display)",text:p.name}),
        h("button",{class:"btn sm danger",onclick:()=>confirmRemoveProject(p)},"Remove project")),
      areas.children.length?areas:h("div",{class:"muted small"},"No areas. The area question is hidden."),
      h("div",{class:"row"},h("div",{style:"flex:1;min-width:150px"},ai),h("button",{class:"btn sm",onclick:()=>{
        const v=ai.value.trim(); if(!v)return; if((p.areas||[]).includes(v)){toast("That area exists.");return;}
        saveProjects(S.projects.map(x=>x.id===p.id?{...x,areas:(x.areas||[]).concat([v])}:x),"Area added");}},"Add area"))));
  });
  const ni=h("input",{type:"text",id:"newproj",placeholder:"New project, e.g. HEL18",autocomplete:"off","aria-label":"New project name"});
  card.append(h("div",{style:"border-top:1px solid var(--line);padding-top:12px;display:grid;gap:8px"},ni,
    h("div",{class:"row end"},h("button",{class:"btn sm primary",onclick:()=>{
      const n=ni.value.trim(); if(!n){toast("Enter a project name.");return;}
      const id=slug(n); if(S.projects.some(x=>x.id===id)){toast("That project exists.");return;}
      saveProjects(S.projects.concat([{id,name:n,areas:[]}]),"Added "+n);}},"Add project"))));
  return card;
}
function confirmRemoveProject(p){
  openSheet((sheet,close)=>{
    const go=h("button",{class:"btn danger"},"Remove project");
    sheet.append(h("h2",null,"Remove "+p.name+"?",h("small",null,"People can no longer choose it. Past sign-ins stay in the daily records.")),
      h("div",{class:"row end"},h("button",{class:"btn",onclick:close},"Keep it"),go));
    go.addEventListener("click",async()=>{go.disabled=true;const ok=await saveProjects(S.projects.filter(x=>x.id!==p.id),p.name+" removed");if(ok)close();else go.disabled=false;});
  });
}
function accessCard(){
  return h("div",{class:"card pad",style:"display:grid;gap:8px"},
    h("h3",null,"Who can do what"),
    h("div",{class:"small"},h("b",null,"Contractors: "),"just open the link on their phone. No account. They see Sign in only."),
    h("div",{class:"small"},h("b",null,"Supervisors: "),"sign in with Google or email (link at the bottom of the page) once you add their email below. They also see On site and can sign people out."),
    h("div",{class:"small"},h("b",null,"OKEE site team: "),"added below as site team, or listed as an owner in the security rules. They see everything, including Summary and Setup. Site team can change anyone's level below."));
}
function roleBtn(m){
  const to=m.role==="site"?"supervisor":"site";
  const label=to==="site"?"Make site team":"Make supervisor";
  const b=h("button",{class:"btn sm",onclick:()=>{
    if(!b.dataset.armed){b.dataset.armed="1";b.textContent="Tap again to confirm";setTimeout(()=>{if(b.isConnected){delete b.dataset.armed;b.textContent=label;}},4000);return;}
    b.disabled=true;
    safeWrite(()=>S.db.doc("members/"+m.id).update({role:to}),m.id+" is now "+(to==="site"?"OKEE site team":"a supervisor")).then(ok=>{if(!ok)b.disabled=false;});
  }},label);
  return b;
}
function membersCard(){
  const card=h("div",{class:"card pad",style:"display:grid;gap:10px"});
  card.append(h("h3",null,"Supervisors and site team"));
  const me=S.B&&S.B.email;
  const list=h("div");
  if(!S.members.length) list.append(h("div",{class:"muted small"},"Nobody added yet. Owners listed in the security rules always have site team access."));
  S.members.slice().sort((a,b)=>a.id.localeCompare(b.id)).forEach(m=>list.append(h("div",{class:"rrow",style:"flex-wrap:wrap"},
    h("span",null,m.id," ",h("span",{class:"tag",text:m.role==="site"?"Site team":"Supervisor"})),
    h("div",{class:"row"},
      m.id===me?h("span",{class:"muted small",text:"You"}):roleBtn(m),
      h("button",{class:"btn sm danger",onclick:()=>safeWrite(()=>S.db.doc("members/"+m.id).delete(),"Removed "+m.id)},"Remove")))));
  const em=h("input",{type:"email",id:"memail",placeholder:"Their email address","aria-label":"Email address",autocomplete:"off",inputmode:"email"});
  const rl=h("select",{id:"mrole","aria-label":"Level"},h("option",{value:"supervisor"},"Supervisor"),h("option",{value:"site"},"OKEE site team"));
  card.append(list,em,rl,h("div",{class:"row end"},h("button",{class:"btn sm primary",onclick:async()=>{
    const v=em.value.trim().toLowerCase(); if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)){toast("Enter a valid email address.");return;}
    const ok=await safeWrite(()=>S.db.doc("members/"+v).set({role:rl.value}),"Added "+v); if(ok) em.value="";
  }},"Add person")));
  return card;
}
/* ---------- import people ---------- */
function parseLines(text){
  const map=new Map();
  text.split(/\r?\n/).forEach(line=>{
    const parts=line.split(",").map(x=>x.trim()); if(parts.length<2||!parts[0]||!parts[1]) return;
    const bits=parts[1].split(/\s+/); const f=bits.shift(), l=bits.join(" "); if(!f||!l) return;
    if(!map.has(parts[0])) map.set(parts[0],[]);
    map.get(parts[0]).push({f,l,r:parts[2]||""});
  });
  return [...map.entries()].map(([name,people])=>({name,people}));
}
async function importRoster(list){
  let added=0,created=0;
  for(const c of list){
    if(!c||!c.name||!Array.isArray(c.people)) continue;
    const id=slug(c.name), cur=S.roster.find(x=>x.id===id);
    const seen=new Set(cur?cur.people.map(p=>fullName(p).toLowerCase()):[]);
    const fresh=[];
    c.people.forEach((p,i)=>{const f=String(p.f||"").trim(),l=String(p.l||"").trim(); if(!f||!l)return; const k=(f+" "+l).toLowerCase(); if(seen.has(k))return; seen.add(k);
      fresh.push({id:"i"+Date.now().toString(36)+"-"+fresh.length+"-"+i,f,l,r:String(p.r||"").trim(),n:String(p.n==null?"":p.n).trim()});});
    if(!fresh.length) continue;
    const ok=cur?await safeWrite(()=>S.db.doc("roster/"+id).update({people:cur.people.concat(fresh)})):await safeWrite(()=>S.db.doc("roster/"+id).set({name:c.name,order:S.roster.length+created+1,people:fresh}));
    if(!ok) return toast("Import stopped. "+added+" people were added first.");
    added+=fresh.length; if(!cur) created++;
  }
  toast("Imported "+added+" "+(added===1?"person":"people")+(created?" and "+created+" new "+(created===1?"company":"companies"):""));
}
function importCard(){
  const card=h("div",{class:"card pad",style:"display:grid;gap:10px"});
  const file=h("input",{type:"file",accept:".json,application/json","aria-label":"Choose a roster file"});
  const ta=h("textarea",{rows:"4",placeholder:"One per line:\nCompany, First Surname, Role (optional)",style:"width:100%;padding:10px;border:1.5px solid var(--line);border-radius:8px;background:var(--card);color:var(--text);font:inherit"});
  card.append(h("h3",null,"Import people"),
    h("div",{class:"muted small"},"Add many people at once. Companies and people that already exist are skipped."),
    h("label",{class:"f"},"Roster file (.json)",file),
    h("div",{class:"row end"},h("button",{class:"btn sm primary",onclick:async()=>{
      const f=file.files&&file.files[0]; if(!f){toast("Choose a file first.");return;}
      let data; try{data=JSON.parse(await f.text());}catch(e){toast("That file could not be read.");return;}
      if(!Array.isArray(data)){toast("That file is not a roster.");return;}
      await importRoster(data); file.value="";}},"Import file")),
    h("label",{class:"f"},"Or paste a list",ta),
    h("div",{class:"row end"},h("button",{class:"btn sm primary",onclick:async()=>{
      const list=parseLines(ta.value); if(!list.length){toast("Nothing to import. Use: Company, First Surname");return;}
      await importRoster(list); ta.value="";}},"Import list")));
  return card;
}
async function applyNumbers(list){
  let set=0; const miss=[];
  const key=(f,l)=>(String(f||"")+" "+String(l||"")).replace(/\s+/g," ").trim().toLowerCase();
  for(const c of list){
    if(!c||!c.name||!Array.isArray(c.people)) continue;
    const cur=S.roster.find(x=>x.id===slug(c.name))||S.roster.find(x=>String(x.name).trim().toLowerCase()===String(c.name).trim().toLowerCase());
    if(!cur){c.people.forEach(p=>{if(String(p.n==null?"":p.n).trim()) miss.push(c.name+": "+fullName(p));}); continue;}
    const byName=new Map(cur.people.map(p=>[key(p.f,p.l),p]));
    const nums=new Map();
    c.people.forEach(p=>{
      const n=String(p.n==null?"":p.n).trim(); if(!n) return;
      const m=byName.get(key(p.f,p.l)); if(!m){miss.push(c.name+": "+fullName(p));return;}
      if(String(m.n||"")!==n) nums.set(m.id,n);
    });
    if(!nums.size) continue;
    const ok=await safeWrite(()=>S.db.doc("roster/"+cur.id).update({people:cur.people.map(p=>nums.has(p.id)?{...p,n:nums.get(p.id)}:p)}));
    if(!ok) return toast("Stopped. "+set+" numbers were added first.");
    set+=nums.size;
  }
  toast(set+" clock "+(set===1?"number":"numbers")+" added"+(miss.length?". "+miss.length+" not matched.":"."));
  if(miss.length) showText("Not matched (check the spelling in Setup):\n"+miss.join("\n"));
}
/* ---------- Update roster from file (site team): add, update numbers/roles, and offer to remove people not in the file ---------- */
const nkey=p=>(String(p.f||"")+String(p.l||"")).toLowerCase().normalize("NFKD").replace(/[^\p{L}]/gu,"");
function planSync(list){
  const plan=[];
  for(const c of list){
    if(!c||!c.name||!Array.isArray(c.people)) continue;
    const id=slug(c.name), cur=S.roster.find(x=>x.id===id)||S.roster.find(x=>String(x.name).trim().toLowerCase()===String(c.name).trim().toLowerCase());
    const fm=new Map();
    c.people.forEach(p=>{const f=String(p.f||"").trim(),l=String(p.l||"").trim(); if(!f||!l) return; const k=nkey({f,l}); if(!fm.has(k)) fm.set(k,{f,l,r:String(p.r||"").trim(),n:String(p.n==null?"":p.n).trim()});});
    const e={id:cur?cur.id:id,name:cur?cur.name:c.name,isNew:!cur,adds:[],changes:[],removes:[]};
    const seen=new Set();
    if(cur) cur.people.forEach(p=>{
      const k=nkey(p), m=fm.get(k);
      if(!m){e.removes.push(p);return;}
      seen.add(k);
      const nn=m.n&&m.n!==String(p.n||"")?m.n:null, rr=m.r&&m.r.toLowerCase()!==String(p.r||"").toLowerCase()?m.r:null;
      if(nn!==null||rr!==null) e.changes.push({id:p.id,p,n:nn,r:rr});
    });
    fm.forEach((m,k)=>{if(!seen.has(k)) e.adds.push(m);});
    if(e.adds.length||e.changes.length||e.removes.length) plan.push(e);
  }
  return plan;
}
function sheetSync(plan){
  openSheet((sheet,close)=>{
    const nAdd=plan.reduce((a,e)=>a+e.adds.length,0), nChg=plan.reduce((a,e)=>a+e.changes.length,0), nRem=plan.reduce((a,e)=>a+e.removes.length,0);
    const boxes=[];
    sheet.append(h("h2",null,"Check before updating",h("small",null,nAdd+" to add, "+nChg+" to update, "+nRem+" not in the file. Nothing changes until you tap Apply.")));
    if(!plan.length){sheet.append(h("p",null,"The roster already matches the file."),h("div",{class:"row end"},h("button",{class:"btn",onclick:close},"Close")));return;}
    plan.forEach(e=>{
      const box=h("div",{class:"card pad",style:"display:grid;gap:6px;margin:8px 0"},h("b",null,e.name+(e.isNew?" (new company)":"")));
      if(e.adds.length) box.append(h("div",{class:"small"},h("b",null,"Add ("+e.adds.length+"): "),e.adds.map(m=>fullName(m)+(m.n?" #"+m.n:"")).join(", ")));
      if(e.changes.length) box.append(h("div",{class:"small"},h("b",null,"Update ("+e.changes.length+"): "),e.changes.map(c=>fullName(c.p)+(c.n!==null?" #"+(c.p.n||"none")+" to #"+c.n:"")+(c.r!==null?" role "+(c.p.r||"none")+" to "+c.r:"")).join(", ")));
      if(e.removes.length){
        box.append(h("div",{class:"small"},h("b",null,"Not in the file. Tick to remove ("+e.removes.length+"):")));
        e.removes.forEach(p=>{const cb=h("input",{type:"checkbox",checked:true,"aria-label":"Remove "+fullName(p)}); boxes.push({e,p,cb});
          box.append(h("label",{class:"rrow",style:"display:flex;gap:8px;align-items:center"},cb,h("span",null,fullName(p),p.r?" ":"",p.r?h("span",{class:"tag",text:p.r}):null,p.n?" ":"",numTag(p))));});
      }
      sheet.append(box);
    });
    sheet.append(h("div",{class:"muted small"},"Earlier sign-ins keep their names, so past reports do not change."));
    const go=h("button",{class:"btn primary"},"Apply changes");
    sheet.append(h("div",{class:"row end"},h("button",{class:"btn",onclick:close},"Cancel"),go));
    go.addEventListener("click",async()=>{
      go.disabled=true; let a=0,u=0,r=0;
      for(const e of plan){
        const gone=new Set(boxes.filter(b=>b.e===e&&b.cb.checked).map(b=>b.p.id));
        const upd=new Map(e.changes.map(c=>[c.id,c]));
        const fresh=e.adds.map((m,i)=>({id:"i"+Date.now().toString(36)+"-"+i,f:m.f,l:m.l,r:m.r,n:m.n}));
        const cur=coById(e.id);
        let ok;
        if(!cur){ ok=await safeWrite(()=>S.db.doc("roster/"+e.id).set({name:e.name,order:S.roster.length+1,people:fresh})); }
        else{
          const keep=cur.people.filter(p=>!gone.has(p.id)).map(p=>{const c=upd.get(p.id); return c?{...p,n:c.n!==null?c.n:p.n,r:c.r!==null?c.r:p.r}:p;});
          if(!fresh.length&&!upd.size&&!gone.size) continue;
          ok=await safeWrite(()=>S.db.doc("roster/"+e.id).update({people:keep.concat(fresh)}));
        }
        if(!ok){toast("Stopped. "+a+" added, "+u+" updated, "+r+" removed first.");go.disabled=false;return;}
        a+=fresh.length; u+=e.changes.length; r+=gone.size;
      }
      close(); toast("Roster updated: "+a+" added, "+u+" updated, "+r+" removed");
    });
  });
}
function syncCard(){
  const card=h("div",{class:"card pad",style:"display:grid;gap:10px"});
  const file=h("input",{type:"file",accept:".json,application/json","aria-label":"Choose an updated roster file"});
  card.append(h("h3",null,"Update roster from file"),
    h("div",{class:"muted small"},"Make the roster match a file. New people are added, clock numbers and roles are updated, and anyone not in the file is listed so you can remove them. You see everything first and nothing changes until you tap Apply."),
    h("label",{class:"f"},"Updated roster file (.json)",file),
    h("div",{class:"row end"},h("button",{class:"btn sm primary",onclick:async()=>{
      const f=file.files&&file.files[0]; if(!f){toast("Choose a file first.");return;}
      let data; try{data=JSON.parse(await f.text());}catch(e){toast("That file could not be read.");return;}
      if(!Array.isArray(data)){toast("That file is not a roster.");return;}
      sheetSync(planSync(data)); file.value="";}},"Check file")));
  return card;
}
function numbersCard(){
  const file=h("input",{type:"file",accept:".json,application/json","aria-label":"Choose a clock numbers file"});
  return h("div",{class:"card pad",style:"display:grid;gap:10px"},
    h("h3",null,"Import clock numbers"),
    h("div",{class:"muted small"},"Adds a clock number to people already on the roster, matched by company and name. Numbers can also be typed in by tapping Edit on a person below."),
    h("label",{class:"f"},"Clock numbers file (.json)",file),
    h("div",{class:"row end"},h("button",{class:"btn sm primary",onclick:async()=>{
      const f=file.files&&file.files[0]; if(!f){toast("Choose a file first.");return;}
      let data; try{data=JSON.parse(await f.text());}catch(e){toast("That file could not be read.");return;}
      if(!Array.isArray(data)){toast("That file is not a clock numbers list.");return;}
      await applyNumbers(data); file.value="";}},"Import numbers")));
}
/* ---------- Check roles in Excel (site team): download everyone with a role dropdown, fix it, import it back ---------- */
const ROLE_SHEET_ROWS=80;
function roleChoices(roster){
  const seen=new Map();
  const add=v=>{const t=String(v||"").trim(); if(!t) return; const k=t.toLowerCase(); seen.set(k,(seen.get(k)||{t,n:0})); seen.get(k).n++;};
  roster.forEach(c=>(c.people||[]).forEach(p=>add(p.r)));
  roster.forEach(c=>(c.people||[]).forEach(p=>{const d=discOf(p.r); if(d&&d!=="Not set") add(d);}));
  return [...seen.values()].sort((a,b)=>b.n-a.n||a.t.localeCompare(b.t)).map(x=>x.t).slice(0,ROLE_SHEET_ROWS-5);
}
function buildRoleBook(XL,roster){
  const wb=new XL.Workbook();
  const ws=wb.addWorksheet("Roster",{views:[{state:"frozen",ySplit:1}]});
  ws.columns=[{header:"Company",width:30},{header:"First name",width:18},{header:"Surname",width:22},{header:"Clock no.",width:11},{header:"Current role",width:20},{header:"Correct role (choose from the list)",width:30},{header:"Changed?",width:11},{header:"Person ID (do not edit)",width:24}];
  const hd=ws.getRow(1); hd.font={bold:true,color:{argb:"FFFFFFFF"}}; hd.fill={type:"pattern",pattern:"solid",fgColor:{argb:"FF14171B"}}; hd.height=22;
  const list=[]; roster.forEach(c=>(c.people||[]).forEach(p=>list.push({c,p})));
  list.sort((a,b)=>String(a.c.name).localeCompare(String(b.c.name))||String(a.p.l||"").localeCompare(String(b.p.l||""))||String(a.p.f||"").localeCompare(String(b.p.f||"")));
  list.forEach(({c,p},i)=>{
    const r=i+2, cur=String(p.r||"").trim();
    ws.addRow([c.name,p.f||"",p.l||"",p.n==null?"":p.n,cur,cur,{formula:'IF(AND(F'+r+'<>"",LOWER(F'+r+')<>LOWER(E'+r+')),"CHANGE","")',result:""},p.id]);
    ws.getCell("F"+r).dataValidation={type:"list",allowBlank:true,formulae:["Roles!$A$2:$A$"+ROLE_SHEET_ROWS],showErrorMessage:true,errorStyle:"warning",errorTitle:"Not in the list",error:"That role is not on the Roles sheet. Add it there first, or choose Yes to use it anyway."};
    ws.getCell("E"+r).font={color:{argb:"FF6B7280"}}; ws.getCell("H"+r).font={color:{argb:"FF9CA3AF"},size:9};
    ws.getCell("F"+r).fill={type:"pattern",pattern:"solid",fgColor:{argb:"FFF3F4F6"}};
  });
  const last=Math.max(2,list.length+1);
  ws.autoFilter="A1:H"+last;
  ws.addConditionalFormatting({ref:"A2:H"+last,rules:[{type:"expression",formulae:['$G2="CHANGE"'],style:{fill:{type:"pattern",pattern:"solid",bgColor:{argb:"FFFFF2CC"}}}}]});
  const rs=wb.addWorksheet("Roles");
  rs.columns=[{header:"Roles (the dropdown list)",width:34},{header:"",width:4},{header:"Notes",width:70}];
  rs.getRow(1).font={bold:true};
  roleChoices(roster).forEach((t,i)=>rs.getCell("A"+(i+2)).value=t);
  rs.getCell("C2").value="Add any new role at the bottom of column A. It then appears in the dropdown on the Roster sheet.";
  const hw=wb.addWorksheet("How to use");
  hw.columns=[{width:100}];
  ["How to use this file","1. On the Roster sheet, change the Correct role column (column F) for anyone whose role is wrong. Use the dropdown.","2. Leave it as it is for people whose role is already right. Rows that differ from Current role turn yellow and say CHANGE.","3. Do not change the Person ID column and do not rename the sheets or the column headings.","4. Save the file, then in the app go to Setup > Check roles and choose Import roles from Excel. You see every change before anything is saved."].forEach((t,i)=>{hw.getCell("A"+(i+1)).value=t; if(!i) hw.getCell("A1").font={bold:true,size:14};});
  return wb;
}
async function readRoleBook(XL,buf){
  const wb=new XL.Workbook(); await wb.xlsx.load(buf);
  const ws=wb.getWorksheet("Roster")||wb.worksheets[0]; if(!ws) return null;
  const val=c=>{const v=c&&c.value; if(v==null) return ""; if(typeof v==="object"){ if(v.result!=null) return String(v.result).trim(); if(v.richText) return v.richText.map(x=>x.text).join("").trim(); if(v.text!=null) return String(v.text).trim(); return ""; } return String(v).trim();};
  const col={}; ws.getRow(1).eachCell((c,i)=>{const t=val(c).toLowerCase(); if(t.startsWith("company")) col.co=i; else if(t.startsWith("first")) col.f=i; else if(t.startsWith("surname")) col.l=i; else if(t.startsWith("correct role")) col.r=i; else if(t.startsWith("person id")) col.id=i; else if(t.startsWith("current role")) col.cur=i;});
  if(!col.co||!col.r||!(col.id||(col.f&&col.l))) return null;
  const rows=[]; ws.eachRow((row,n)=>{ if(n===1) return; const o={co:val(row.getCell(col.co)),f:col.f?val(row.getCell(col.f)):"",l:col.l?val(row.getCell(col.l)):"",id:col.id?val(row.getCell(col.id)):"",r:val(row.getCell(col.r))}; if(o.co&&(o.id||(o.f&&o.l))) rows.push(o); });
  return rows;
}
function planRoles(rows){
  const plan=new Map(), unmatched=[]; let same=0,blank=0;
  rows.forEach(x=>{
    const co=S.roster.find(c=>String(c.name).trim().toLowerCase()===x.co.trim().toLowerCase());
    let p=co&&(co.people||[]).find(q=>x.id&&q.id===x.id);
    if(co&&!p) p=(co.people||[]).find(q=>nkey(q)===nkey({f:x.f,l:x.l}));
    if(!co||!p){ unmatched.push(x); return; }
    if(!x.r){ blank++; return; }
    if(x.r.toLowerCase()===String(p.r||"").trim().toLowerCase()){ same++; return; }
    if(!plan.has(co.id)) plan.set(co.id,{id:co.id,name:co.name,changes:[]});
    plan.get(co.id).changes.push({id:p.id,p,r:x.r});
  });
  return {plan:[...plan.values()],unmatched,same,blank};
}
function sheetRoles(res){
  openSheet((sheet,close)=>{
    const n=res.plan.reduce((a,e)=>a+e.changes.length,0);
    sheet.append(h("h2",null,"Check before updating roles",h("small",null,n+" role"+(n===1?"":"s")+" to change. "+res.same+" already right. Nothing changes until you tap Apply.")));
    if(!n){ sheet.append(h("p",null,"No roles are different from the roster."),h("div",{class:"row end"},h("button",{class:"btn",onclick:close},"Close"))); return; }
    res.plan.forEach(e=>{
      const box=h("div",{class:"card pad",style:"display:grid;gap:4px;margin:8px 0"},h("b",null,e.name+" ("+e.changes.length+")"));
      e.changes.forEach(c=>box.append(h("div",{class:"small"},fullName(c.p)+":  "+(c.p.r||"no role")+"  →  ",h("b",null,c.r))));
      sheet.append(box);
    });
    if(res.unmatched.length) sheet.append(h("div",{class:"banner warn small"},res.unmatched.length+" row"+(res.unmatched.length===1?"":"s")+" in the file did not match anyone on the roster and will be ignored: "+res.unmatched.slice(0,8).map(x=>(x.f+" "+x.l).trim()||x.id).join(", ")+(res.unmatched.length>8?"…":"")));
    const today=h("input",{type:"checkbox",checked:true,id:"rl-today"});
    sheet.append(h("label",{style:"display:flex;gap:10px;align-items:flex-start;margin:10px 0"},today,h("span",null,"Also correct today's sign-ins for these people. Earlier days keep the role they were signed in with, so past reports do not change.")));
    const go=h("button",{class:"btn primary"},"Apply changes");
    sheet.append(h("div",{class:"row end"},h("button",{class:"btn",onclick:close},"Cancel"),go));
    go.addEventListener("click",async()=>{
      go.disabled=true; let done=0;
      for(const e of res.plan){
        const cur=coById(e.id); if(!cur) continue;
        const m=new Map(e.changes.map(c=>[c.id,c.r]));
        const ok=await safeWrite(()=>S.db.doc("roster/"+e.id).update({people:cur.people.map(p=>m.has(p.id)?{...p,r:m.get(p.id)}:p)}));
        if(!ok){ toast("Stopped after "+done+" change"+(done===1?"":"s")+". Nothing else was changed."); go.disabled=false; return; }
        done+=e.changes.length;
        if(today.checked) for(const a of S.att.filter(a=>a.date===S.today&&a.companyId===e.id&&m.has(a.personId)&&String(a.role||"")!==m.get(a.personId))){
          try{ await S.db.doc("attendance/"+a._id).update({role:m.get(a.personId)}); }catch(_){}
        }
      }
      close(); toast(done+" role"+(done===1?"":"s")+" updated");
    });
  });
}
let XL_P=null;
function loadExcelJS(){
  if(window.ExcelJS) return Promise.resolve(window.ExcelJS);
  if(XL_P) return XL_P;
  XL_P=new Promise((res,rej)=>{const s=document.createElement("script"); s.src="https://cdnjs.cloudflare.com/ajax/libs/exceljs/4.4.0/exceljs.min.js"; s.onload=()=>window.ExcelJS?res(window.ExcelJS):rej(new Error("x")); s.onerror=()=>{XL_P=null;rej(new Error("x"));}; document.head.append(s);});
  return XL_P;
}
function rolesCard(){
  const file=h("input",{type:"file",accept:".xlsx","aria-label":"Choose the corrected roles file"});
  return h("div",{class:"card pad",style:"display:grid;gap:10px"},
    h("h3",null,"Check roles"),
    h("div",{class:"muted small"},"Download everyone on the roster in an Excel file with a dropdown to pick the correct role. Fix the roles, save the file, then import it back. You see every change first and nothing is saved until you tap Apply."),
    h("div",{class:"row"},h("button",{class:"btn sm",onclick:async()=>{
      if(!S.downloads){toast("Downloads are not available here.");return;}
      if(!S.roster.length){toast("The roster is empty.");return;}
      try{ const XL=await loadExcelJS(); const buf=await buildRoleBook(XL,S.roster).xlsx.writeBuffer();
        await S.downloads.save({filename:"roster-roles-"+S.today+".xlsx",data:buf}); }
      catch(e){ if(!e||e.code!=="declined") toast("Could not create the Excel file. Check your signal and try again."); }}},"Download roster (Excel)")),
    h("label",{class:"f"},"Corrected file (.xlsx)",file),
    h("div",{class:"row end"},h("button",{class:"btn sm primary",onclick:async()=>{
      const f=file.files&&file.files[0]; if(!f){toast("Choose a file first.");return;}
      let rows; try{ const XL=await loadExcelJS(); rows=await readRoleBook(XL,await f.arrayBuffer()); }catch(e){ toast("That file could not be read."); return; }
      if(!rows){ toast("That is not the roles file. Download a fresh one and use that."); return; }
      sheetRoles(planRoles(rows)); file.value="";}},"Import roles from Excel")));
}
function confirmRemoveCompany(co){
  openSheet((sheet,close)=>{
    const go=h("button",{class:"btn danger"},"Remove company");
    sheet.append(h("h2",null,"Remove "+co.name+"?",h("small",null,"Its roster of "+co.people.length+" people is deleted. Past sign-ins stay in the daily records.")),
      h("div",{class:"row end"},h("button",{class:"btn",onclick:close},"Keep it"),go));
    go.addEventListener("click",async()=>{go.disabled=true;const ok=await safeWrite(()=>S.db.doc("roster/"+co.id).delete(),co.name+" removed");if(ok)close();else go.disabled=false;});
  });
}

/* ---------- footer: staff sign-in ---------- */
function renderFoot(){
  const ft=$("#foot"); if(!ft||!S.B) return;
  ft.replaceChildren();
  if(S.B.email) ft.append(h("span",{class:"muted small",text:"Signed in as "+S.B.email}),h("button",{class:"btn sm",onclick:()=>S.B.signOut()},"Sign out"));
  else ft.append(h("button",{class:"btn sm",onclick:()=>S.B.signIn()},"OKEE Site Team Sign-In"));
}

/* ---------- render ---------- */
function render(soft){
  if(S.onData) S.onData();
  $("#dayName").textContent=dayName(S.date);
  $("#dateLong").textContent=dateLong(S.date);
  $("#siteTitle").textContent="Site Sign-In";
  $("#subTxt").textContent=(S.project&&projById(S.project)?projName(S.project)+" · ":"")+"Okee Electrics";
  const chip=$("#roleChip"); const rl=S.isAdmin?"OKEE site team":(S.isSuper?"Supervisor":"");
  chip.hidden=!rl; chip.textContent=rl;
  const st=$("#status");
  if(!S.booted){st.hidden=true;}
  else if(pendList().length){const n=pendList().length;st.hidden=false;st.className="banner warn";st.textContent=n+(n===1?" entry is":" entries are")+" waiting to send. Saved on this phone, it will send when your signal returns. Do not enter it again. Tip: switch Wi-Fi off and use mobile data.";}
  else if(!S.db){st.hidden=false;st.className="banner bad";st.textContent="The sign-in list is not available. Check your signal and reload the page.";}
  else if(!S.reachable){st.hidden=false;st.className="banner warn";st.textContent="Cannot reach the shared list yet. What you see may be out of date.";}
  else st.hidden=true;
  renderTabs();
  renderFoot();
  const keepOpen=[...document.querySelectorAll("#pane-setup details[open]")].map(d=>d.dataset.id);
  const ae=document.activeElement; const typing=ae&&ae.tagName==="INPUT"&&ae.closest("#main");
  const rendersByTab={sign:renderSign,list:renderList,teams:renderTeams,summary:renderSummary,setup:renderSetup};
  if(soft && typing) return; // live updates must not wipe what someone is typing
  rendersByTab[S.tab]();
  if(S.tab==="setup") document.querySelectorAll("#pane-setup details").forEach(d=>{if(keepOpen.includes(d.dataset.id))d.open=true;});
}


/* ---------- teams: group people by supervisor and area for today ---------- */
const A={key:"",doc:null,latest:null,u1:null,u2:null,seeded:""};
function tproj(){
  if(S.tproj&&projById(S.tproj)) return S.tproj;
  const v=viewId(); if(v&&v!=="all"&&projById(v)) return v;
  return (S.project&&projById(S.project)?S.project:(S.projects[0]&&S.projects[0].id))||"";
}
function ensureAlloc(){
  const p=tproj(); const key=p?p+"|"+S.today:"";
  if(key===A.key) return;
  if(A.u1){A.u1();A.u1=null;} if(A.u2){A.u2();A.u2=null;}
  A.key=key; A.doc=null; A.latest=null; A.seeded="";
  if(!key||!S.db) return;
  A.u1=S.db.doc("config/alloc-"+p+"-"+S.today).onSnapshot(snap=>{A.doc=snap.exists?snap.data():null;A.loadedDoc=true;maybeSeed();if(S.tab==="teams")render(true);},()=>{});
  A.u2=S.db.doc("config/alloc-"+p+"-latest").onSnapshot(snap=>{A.latest=snap.exists?snap.data():null;A.loadedLatest=true;maybeSeed();},()=>{});
}
/* first visit of the day: carry the last set of teams forward (supervisors and areas), the site team then adjusts */
function maybeSeed(){
  if(!S.isAdmin||A.doc||!A.latest||!A.loadedDoc||!A.loadedLatest||A.seeded===A.key) return;
  if(!A.latest.date||A.latest.date>=S.today||!Array.isArray(A.latest.groups)||!A.latest.groups.length) return;
  A.seeded=A.key;
  saveAlloc(A.latest.groups,"Teams copied from "+dateLong(A.latest.date));
}
function saveAlloc(groups,msg){
  const p=tproj(); const body={project:p,date:S.today,groups};
  A.doc=body; render(true);
  return safeWrite(async()=>{
    await S.db.doc("config/alloc-"+p+"-"+S.today).set(body);
    await S.db.doc("config/alloc-"+p+"-latest").set(body);
  },msg||"Saved");
}
function teamPool(){
  const p=tproj(); const m=new Map();
  S.att.filter(a=>a.project===p).forEach(a=>{if(!m.has(a.personId)) m.set(a.personId,{id:a.personId,n:a.name,c:a.company||""});});
  return m;
}
function teamNumbers(groups,pool){
  const used=new Set(); groups.forEach(g=>{if(g.sup) used.add(g.sup.id); (g.m||[]).forEach(x=>used.add(x.id));});
  return {used,free:[...pool.values()].filter(x=>!used.has(x.id)).sort((a,b)=>a.n.localeCompare(b.n))};
}
function sheetAddToTeam(gid){
  openSheet((sheet,close)=>{
    const groups=(A.doc&&A.doc.groups)||[]; const pool=teamPool(); const {free}=teamNumbers(groups,pool);
    const q=h("input",{type:"search",placeholder:"Search by name or company",autocomplete:"off","aria-label":"Search"});
    const list=h("div",{class:"list",style:"max-height:46vh;overflow:auto"}); const chosen=new Set();
    const go=h("button",{class:"btn primary"},"Add to team");
    const draw=()=>{
      list.replaceChildren(); const t=q.value.trim().toLowerCase();
      const rows=free.filter(x=>!t||(x.n+" "+x.c).toLowerCase().includes(t));
      if(!rows.length) list.append(h("div",{class:"muted small",style:"padding:12px"},free.length?"No match.":"Everyone signed in is already in a team."));
      rows.forEach(x=>{
        const cb=h("input",{type:"checkbox",checked:chosen.has(x.id),onchange:e=>{e.target.checked?chosen.add(x.id):chosen.delete(x.id);go.textContent=chosen.size?"Add "+chosen.size+" to team":"Add to team";}});
        list.append(h("label",{class:"person",style:"cursor:pointer"},cb,h("div",{class:"who"},h("div",{class:"nm"},x.n),h("div",{class:"meta"},x.c))));
      });
    };
    q.addEventListener("input",draw); draw();
    go.addEventListener("click",async()=>{
      if(!chosen.size){close();return;}
      const adds=free.filter(x=>chosen.has(x.id));
      const next=((A.doc&&A.doc.groups)||[]).map(g=>g.id===gid?{...g,m:(g.m||[]).concat(adds)}:g);
      close(); await saveAlloc(next,"Added "+adds.length);
    });
    sheet.append(h("h2",null,"Add people",h("small",null,"Only people signed in today")),q,list,h("div",{class:"row end"},h("button",{class:"btn",onclick:close},"Cancel"),go));
  });
}
function renderTeams(){
  const pane=$("#pane-teams"); pane.replaceChildren();
  ensureAlloc();
  pane.append(h("h2",null,"Teams and areas"));
  if(S.date!==S.today){
    pane.append(h("div",{class:"card pad",style:"display:grid;gap:10px"},h("div",null,"Teams are set for today. You are looking at "+dateLong(S.date)+"."),
      h("button",{class:"btn primary",onclick:()=>{S.date=S.today;subscribeAtt();render();}},"Go to today")));
    return;
  }
  if(S.projects.length>1){
    const v=tproj();
    pane.append(h("div",{class:"seg",role:"group","aria-label":"Project"},...S.projects.map(p=>h("button",{"aria-pressed":String(v===p.id),onclick:()=>{S.tproj=p.id;render();}},p.name))));
  }
  const p=tproj(); const proj=projById(p);
  if(!proj){pane.append(h("div",{class:"muted"},"No project yet."));return;}
  const groups=(A.doc&&A.doc.groups)||[]; const pool=teamPool(); const {free}=teamNumbers(groups,pool);
  const allocated=pool.size-free.length;
  pane.append(h("div",{class:"muted small",style:"margin:6px 0 10px"},pool.size+" signed in · "+allocated+" in a team · "+free.length+" not in a team"));
  const areas=proj.areas||[];
  const peopleOpts=g=>{
    const opts=[...pool.values()]; if(g.sup&&!pool.has(g.sup.id)) opts.push(g.sup);
    return opts.sort((a,b)=>a.n.localeCompare(b.n));
  };
  const update=(gid,fn,msg)=>saveAlloc(groups.map(g=>g.id===gid?fn(g):g),msg);
  groups.forEach((g,i)=>{
    const m=g.m||[]; const total=m.length+(g.sup?1:0); const here=m.filter(x=>pool.has(x.id)).length+(g.sup&&pool.has(g.sup.id)?1:0);
    const supSel=h("select",{"aria-label":"Supervisor"},h("option",{value:""},"No supervisor"),...peopleOpts(g).map(x=>h("option",{value:x.id,selected:g.sup&&g.sup.id===x.id},x.n+(x.c?" · "+x.c:""))));
    supSel.addEventListener("change",()=>{
      const id=supSel.value; const per=id?(pool.get(id)||(g.sup&&g.sup.id===id?g.sup:null)):null;
      saveAlloc(groups.map(x=>{
        if(x.id===g.id) return {...x,sup:per,m:(x.m||[]).filter(y=>!per||y.id!==per.id)};
        return {...x,sup:x.sup&&per&&x.sup.id===per.id?null:x.sup,m:(x.m||[]).filter(y=>!per||y.id!==per.id)};
      }),"Supervisor set");
    });
    let areaEl;
    if(areas.length){
      areaEl=h("select",{"aria-label":"Area"},h("option",{value:""},"Area not set"),...(g.area&&!areas.includes(g.area)?[g.area]:[]).concat(areas).map(a=>h("option",{value:a,selected:g.area===a},a)));
      areaEl.addEventListener("change",()=>update(g.id,x=>({...x,area:areaEl.value}),"Area set"));
    }else{
      areaEl=h("input",{type:"text",value:g.area||"",placeholder:"Area or zone, e.g. Data hall 2","aria-label":"Area",autocomplete:"off"});
      areaEl.addEventListener("change",()=>update(g.id,x=>({...x,area:areaEl.value.trim()}),"Area set"));
    }
    const nameEl=h("input",{type:"text",value:g.name||"",placeholder:g.area||("Team "+(i+1)),"aria-label":"Team name",autocomplete:"off",maxlength:"60"});
    nameEl.addEventListener("change",()=>update(g.id,x=>({...x,name:nameEl.value.trim()}),"Name saved"));
    const head=h("div",{class:"grouphead"},h("h3",null,g.name||g.area||("Team "+(i+1))),h("span",null,total+" people · "+here+" here"));
    const body=h("div",{class:"pad",style:"display:grid;gap:8px;padding:12px 14px"},
      h("label",{class:"f"},"Team name (optional)",nameEl),h("label",{class:"f"},"Supervisor",supSel),h("label",{class:"f"},"Area",areaEl));
    const list=h("div",{class:"list"});
    if(g.sup) list.append(h("div",{class:"person"},h("div",{class:"who"},h("div",{class:"nm"},g.sup.n),h("div",{class:"meta"},g.sup.c||"")),h("span",{class:"tag",text:"Supervisor"}),pool.has(g.sup.id)?null:h("span",{class:"tag",text:"not signed in"})));
    m.forEach(x=>list.append(h("div",{class:"person"},h("div",{class:"who"},h("div",{class:"nm"},x.n),h("div",{class:"meta"},x.c||"")),
      pool.has(x.id)?null:h("span",{class:"tag",text:"not signed in"}),
      h("button",{class:"btn sm","aria-label":"Remove "+x.n,onclick:()=>update(g.id,y=>({...y,m:(y.m||[]).filter(z=>z.id!==x.id)}),"Removed")},"✕"))));
    if(!g.sup&&!m.length) list.append(h("div",{class:"muted small",style:"padding:12px 14px"},"Nobody in this team yet."));
    const acts=h("div",{class:"row",style:"padding:12px 14px"},
      h("button",{class:"btn primary",onclick:()=>sheetAddToTeam(g.id)},"Add people"),
      h("button",{class:"btn danger",onclick:()=>{ if(!total||confirm("Delete this team? Its "+total+" people go back to not in a team.")) saveAlloc(groups.filter(x=>x.id!==g.id),"Team deleted"); }},"Delete team"));
    pane.append(h("div",{class:"card group",style:"margin-bottom:12px"},head,body,list,acts));
  });
  pane.append(h("button",{class:"btn primary",style:"width:100%;margin:4px 0 14px",onclick:()=>saveAlloc(groups.concat([{id:"t"+Date.now().toString(36),sup:null,area:"",m:[]}]),"Team added")},"Add team"));
  const un=h("div",{class:"card group"},h("div",{class:"grouphead",style:"background:var(--muted,#5b6770)"},h("h3",null,"Not in a team"),h("span",null,free.length+" people")));
  const ul=h("div",{class:"list"});
  free.forEach(x=>ul.append(h("div",{class:"person"},h("div",{class:"who"},h("div",{class:"nm"},x.n),h("div",{class:"meta"},x.c)))));
  if(!free.length) ul.append(h("div",{class:"muted small",style:"padding:12px 14px"},pool.size?"Everyone signed in is in a team.":"Nobody has signed in on "+proj.name+" yet."));
  un.append(ul); pane.append(un);
}

/* ---------- subscriptions ---------- */
function subscribeAtt(){
  if(S.unsubAtt){S.unsubAtt();S.unsubAtt=null;}
  S.att=[]; S.loaded.att=false;
  if(!S.db) return;
  if(S.unsubSigs){S.unsubSigs();S.unsubSigs=null;} S.sigs={};
  if(lite()){ S.loaded.att=true; return; }
  if(S.isAdmin||S.isSuper) S.unsubSigs=S.db.collection("sigs").where("date","==",S.date).onSnapshot(snap=>{
    const m={}; snap.docs.forEach(d=>{m[d.id]=d.data().sig;}); S.sigs=m; render(true);
  },()=>{});
  S.unsubAtt=S.db.collection("attendance").where("date","==",S.date).onSnapshot(snap=>{
    S.att=snap.docs.map(d=>({...d.data(),_id:d.id}));
    S.loaded.att=true; if(!snap.metadata.fromCache){S.reachable=true;clearTimeout(S.connectTimer);}
    render(true);
  },e=>{S.reachable=false;render(true);});
}
function subscribe(){
  S.connectTimer=setTimeout(()=>{S.reachable=false;render(true);},10000);
  S.db.collection("roster").onSnapshot(snap=>{
    S.roster=snap.docs.map(d=>({...d.data(),id:d.id})).sort((a,b)=>(a.order||999)-(b.order||999)||a.name.localeCompare(b.name));
    S.loaded.roster=true; if(!snap.metadata.fromCache){S.reachable=true;clearTimeout(S.connectTimer);setTimeout(pendStale,15000);} render(true);
  },()=>{S.reachable=false;render(true);});
  if(S.isAdmin) S.db.collection("members").onSnapshot(snap=>{
    S.members=snap.docs.map(d=>({id:d.id,role:d.data().role,reports:d.data().reports})); render(true);
  },()=>{});
  if(S.isAdmin) S.db.collection("attendance").where("timeOut","==","").onSnapshot(snap=>{
    S.openAll=snap.docs.map(d=>({...d.data(),_id:d.id})); render(true);
  },()=>{});
  S.db.doc("config/projects").onSnapshot(snap=>{
    /* an empty answer from the phone's own cache means "could not reach the database", not "no projects" */
    if(!snap.exists&&snap.metadata&&snap.metadata.fromCache){ S.reachable=false; S.projectsOffline=true; render(true); return; }
    S.projectsOffline=false;
    S.projects=(snap.exists&&Array.isArray(snap.data().list))?snap.data().list:[];
    S.loaded.projects=true; render(true);
  },()=>{S.reachable=false;S.projectsOffline=true;render(true);});
  S.db.doc("config/report").onSnapshot(snap=>{
    const s=snap.exists?snap.data().sort:""; S.sortBy=(s==="first"||s==="last")?s:"time"; render(true);
  },()=>{});
  subscribeAtt();
}

/* roll to a new day if the page stays open overnight */
document.addEventListener("visibilitychange",()=>{
  if(document.visibilityState!=="visible") return;
  const t=todayStr();
  if(t!==S.today){const was=S.date===S.today;S.today=t;if(was){S.date=t;subscribeAtt();}render();}
});

/* ---------- boot ---------- */
async function boot(){
  render(true);
  let B=null; try{ B=await window.__siBackend; }catch(e){ B=null; }
  if(B){
    S.B=B; S.db=B.db; S.isAdmin=B.role==="site"; S.isSuper=B.role==="supervisor";
    S.downloads={save:o=>B.download(o.filename,o.data)};
  }
  S.booted=true;
  render();
  if(S.db) subscribe();
}
boot();
})();