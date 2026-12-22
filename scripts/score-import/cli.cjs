#!/usr/bin/env node
// Score import CLI (no dependencies)
//  parse <in.mxl|in.musicxml> <model.json>          OMR-MusicXML -> melody model (+ measure numbers)
//  build <model.json> <template.dorico> <out-base> [proto.dorico]  model -> <out-base>.musicxml + <out-base>.dorico (proto = gefüllte Vorlage als Knoten-Muster)
const fs=require("fs");const path=require("path");
const {readZip}=require("./ziplib.cjs");const {readMusicXML,cmp,add}=require("./musicxml-read.cjs");
const {writeMusicXML,bars}=require("./musicxml-write.cjs");const {fillTemplate}=require("./dorico-write.cjs");
function loadXml(f){const b=fs.readFileSync(f);if(b[0]===0x50&&b[1]===0x4b){const z=readZip(b);const c=z.find(e=>e.name==="META-INF/container.xml");
 const root=c?/full-path="([^"]+)"/.exec(c.data.toString())[1]:z.find(e=>/\.(xml|musicxml)$/i.test(e.name)&&!e.name.startsWith("META")).name;return z.find(e=>e.name===root).data.toString("utf8")}return b.toString("utf8")}
const [,,cmd,...a]=process.argv;
try{
 if(cmd==="parse"){const xml=loadXml(a[0]);const m=require("./satb-read.cjs").readSATB(xml)||readMusicXML(xml);const bs=bars(m);
  m.notes.forEach(n=>{const i=bs.findIndex(b=>cmp(n.pos,b.start)>=0&&cmp(n.pos,add(b.start,b.len))<0);n.measure=m.pickup?i:i+1});
  m.measureCount=bs.length;
  fs.writeFileSync(a[1],JSON.stringify(m));console.log(JSON.stringify({ok:true,notes:m.notes.length,measures:bs.length,satb:!!m.satb,repeats:(m.barlines||[]).length,endings:(m.endings||[]).length}));}
 else if(cmd==="build"){const m=JSON.parse(fs.readFileSync(a[0],"utf8"));
  fs.writeFileSync(a[2]+".musicxml",writeMusicXML(m));
  const plan={};fs.writeFileSync(a[2]+".dorico",fillTemplate(fs.readFileSync(a[1]),m,{heading:m.heading??m.title,planOut:plan,protoBuf:a[3]?fs.readFileSync(a[3]):null}));
  console.log(JSON.stringify({ok:true,layout:plan}));}
 else if(cmd!=="apply") throw new Error("unknown command");
}catch(e){console.log(JSON.stringify({ok:false,error:e.message}));process.exit(1)}
// apply <model.json> <corr.json> <out.json>  — Claude-Lesung (Metadaten + Silbenfolgen je Strophe) übernehmen; Noten bleiben unverändert
if(cmd==="apply"){try{const {computeSpans}=require("./musicxml-read.cjs");const {align,sim}=require("./align.cjs");
 const m=JSON.parse(fs.readFileSync(a[0],"utf8"));const c=JSON.parse(fs.readFileSync(a[1],"utf8"));const warnings=[];
 for(const k of ["title","subtitle","composer","lyricist","copyright","tuneName","meter","heading"])if(typeof c[k]==="string")m[k]=c[k].trim();
 for(const k of ["lyricist","composer"])if(m[k])m[k]=m[k].replace(/[,;]?\s*(©|\(c\)|copyright\b).*$/i,"").replace(/[,;\s]+$/,"").trim();
 const N=m.notes.length;
 const omrLines=new Map();m.notes.forEach((n,i)=>n.lyrics.forEach(l=>{if(!omrLines.has(l.line))omrLines.set(l.line,new Array(N).fill(""));omrLines.get(l.line)[i]=l.text+((l.syllabic==="begin"||l.syllabic==="middle")?"-":"")}));
 let verses=Array.isArray(c.verses)?c.verses.filter(v=>Array.isArray(v)&&v.length):[];
 // Die KI liefert eine Textzeile manchmal in Teilen (Seiten-/Systemwechsel, Wiederholungen mit 1./2. Haus) → Teile zusammenfügen,
 // solange die Zuordnung zu den erkannten Noten dadurch deutlich besser wird (Gesamtkosten, nicht je Silbe)
 {const clean=v=>v.map(x=>String(x??"").trim()).filter(x=>x&&x!=="-"&&x!=="_");const memo=new Map();
  const raw=syl=>{const key=syl.join("\u0001");if(memo.has(key))return memo.get(key);let best=Infinity;for(const omr of omrLines.values()){const r=align(omr,syl);if(r)best=Math.min(best,r.cost*Math.max(1,syl.length))}
   if(best===Infinity){const r=align(new Array(N).fill(""),syl);if(r)best=r.cost*Math.max(1,syl.length)+syl.length*0.5}memo.set(key,best);return best};
  let vs=verses.map(clean).filter(v=>v.length);
  for(let guard=0;guard<20&&vs.length>1;guard++){let best=null;
   for(let i=0;i<vs.length;i++)for(let j=i+1;j<vs.length;j++){const merged=vs[i].concat(vs[j]);if(merged.length>N)continue;const c=raw(merged);if(c===Infinity)continue;
    const gain=raw(vs[i])+raw(vs[j])-c;if(gain>Math.max(2,0.08*merged.length)&&(!best||gain>best.gain))best={i,j,gain,merged}}
   if(!best)break;vs[best.i]=best.merged;vs.splice(best.j,1)}
  verses=vs}
 if(verses.length){
  const newLyr=m.notes.map(()=>[]);const verseLn=[];
  verses.forEach((raw,vi)=>{const syl=raw.map(s=>String(s??"").trim()).filter(s=>s&&s!=="-"&&s!=="_");
   let best=null;for(const [ln,omr] of omrLines){const r=align(omr,syl);if(r&&(!best||r.cost<best.cost))best={...r,ln}}
   if(!best){const r=align(new Array(N).fill(""),syl);if(r)best={...r,ln:-1}}
   if(!best){warnings.push(`Verse ${vi+1}: ${syl.length} syllables but only ${N} notes — verse left out`);return}
   verseLn[vi]=best.ln;
   if(best.cost>0.45&&best.ln<0)warnings.push(`Verse ${vi+1}: lyrics did not match the recognized notes well — please check the syllable placement`);
   let prevHy=false;best.map.forEach((si,ni)=>{if(si<0)return;let t=syl[si];const hy=/[-‐–]$/.test(t)&&t.length>1;if(hy)t=t.replace(/[-‐–]+$/,"");
    newLyr[ni].push({line:vi,text:t,syllabic:hy?(prevHy?"middle":"begin"):(prevHy?"end":"single")});prevHy=hy});});
  // Silbe in der falschen Zeile (z. B. Text unter dem 2. Haus): die OMR hat sie an dieser Note in einer anderen Zeile erkannt und deren Strophe ist dort leer → umhängen
  newLyr.forEach((ls,ni)=>{for(const e of ls){const own=omrLines.get(verseLn[e.line]);if(!own||own[ni])continue;
   for(let vj=0;vj<verseLn.length;vj++){if(vj===e.line||verseLn[vj]==null||verseLn[vj]<0)continue;const o=omrLines.get(verseLn[vj]);
    if(o&&o[ni]&&sim(o[ni],e.text)>=0.6&&!ls.some(x=>x.line===vj)){e.line=vj;break}}}});
  // Güte je Strophe nach dem Umhängen: Abweichung von der OMR-Zeile, aus der sie stammt
  verseLn.forEach((ln,vi)=>{const o=omrLines.get(ln);if(!o)return;let mis=0,cnt=0;
   newLyr.forEach((ls,ni)=>{const e=ls.find(x=>x.line===vi);if(o[ni]&&e){mis+=1-sim(o[ni],e.text);cnt++}else if(o[ni]&&!ls.some(x=>verseLn[x.line]===ln)){mis+=1;cnt++}else if(e){mis+=0.3;cnt++}});
   if(cnt&&mis/cnt>0.35)warnings.push(`Verse ${vi+1}: lyrics did not match the recognized notes well — please check the syllable placement`)});
  m.notes.forEach((n,i)=>n.lyrics=newLyr[i]);
 } else warnings.push("AI returned no lyrics — kept the OMR text");
 if(Array.isArray(c.noteIssues))m.noteIssues=c.noteIssues.slice(0,40);
 m.warnings=(m.warnings||[]).concat(warnings);computeSpans(m);
 fs.writeFileSync(a[2],JSON.stringify(m));console.log(JSON.stringify({ok:true,warnings:m.warnings}));}catch(e){console.log(JSON.stringify({ok:false,error:e.message}));process.exit(1)}}
