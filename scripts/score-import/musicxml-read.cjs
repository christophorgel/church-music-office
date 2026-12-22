// MusicXML -> simple melody model (positions in quarters as [num,den])
const {parseXML,q,qa,tx}=require("./xml.cjs");
const gcd=(a,b)=>b?gcd(b,a%b):Math.abs(a);
const F=(n,d=1)=>{const g=gcd(n,d)||1;return [n/g,d/g]};
const add=(a,b)=>F(a[0]*b[1]+b[0]*a[1],a[1]*b[1]);const sub=(a,b)=>F(a[0]*b[1]-b[0]*a[1],a[1]*b[1]);
const cmp=(a,b)=>a[0]*b[1]-b[0]*a[1];const fstr=a=>a[1]===1?String(a[0]):a[0]+"/"+a[1];
const STEP={C:0,D:2,E:4,F:5,G:7,A:9,B:11};
function readMusicXML(src){
 const doc=parseXML(src);if(doc.name!=="score-partwise")throw new Error("Nur score-partwise MusicXML wird unterstützt ("+doc.name+")");
 const out={title:"",subtitle:"",composer:"",lyricist:"",copyright:"",fifths:0,mode:"major",timeSigs:[],notes:[],pickup:null,clef:"G",barlines:[],endings:[],irregular:[],slurs:[]};const slurOpen=new Map();
 const bl=[];let openEnd=null;// Wiederholungen/Häuser: Rohdaten je Taktstrich, unten zusammengefasst
 out.title=tx(q(doc,"work"),"work-title")||tx(doc,"movement-title")||"";
 const ident=q(doc,"identification");
 for(const c of qa(ident,"creator")){const t=(c.attrs.type||"").toLowerCase();if(t==="composer")out.composer=c.text.trim();else if(t==="lyricist"||t==="poet")out.lyricist=c.text.trim();}
 out.copyright=tx(ident,"rights")||"";
 for(const cr of qa(doc,"credit")){const w=q(cr,"credit-words");const ty=tx(cr,"credit-type");if(!w)continue;
  if(ty==="title"&&!out.title)out.title=w.text.trim();if(ty==="subtitle")out.subtitle=w.text.trim();if(ty==="composer"&&!out.composer)out.composer=w.text.trim();if((ty==="lyricist"||ty==="poet")&&!out.lyricist)out.lyricist=w.text.trim();}
 const part=q(doc,"part");if(!part)throw new Error("Keine Stimme (part) gefunden");
 let divisions=1,pos=F(0),voice=null,measureStart=F(0),timeSig=[4,4];let lastNote=null;const tieOpen=new Map();
 const measures=qa(part,"measure");
 measures.forEach((meas,mi)=>{measureStart=pos;let maxPos=pos;const mBar=[];
  for(const el of meas.children){
   if(el.name==="attributes"){const dv=tx(el,"divisions");if(dv)divisions=+dv;const key=q(el,"key");if(key&&mi===0){out.fifths=+(tx(key,"fifths")||0);out.mode=tx(key,"mode")||"major"}
    const tm=q(el,"time");if(tm){if(mi===0&&tm.attrs.symbol)out.timeSymbol=tm.attrs.symbol;timeSig=[+tx(tm,"beats"),+tx(tm,"beat-type")];out.timeSigs.push({pos,num:timeSig[0],den:timeSig[1]})}
    const cl=q(el,"clef");if(cl&&mi===0&&(!cl.attrs.number||cl.attrs.number==="1"))out.clef=tx(cl,"sign")+(tx(cl,"clef-octave-change")==="-1"?"8vb":"");}
   else if(el.name==="barline")mBar.push(el);
   else if(el.name==="backup"){pos=sub(pos,F(+tx(el,"duration"),divisions))}
   else if(el.name==="forward"){pos=add(pos,F(+tx(el,"duration"),divisions))}
   else if(el.name==="note"){
    if(q(el,"grace"))continue;const isChord=!!q(el,"chord");const v=tx(el,"voice")||"1";const staff=tx(el,"staff")||"1";
    const durEl=tx(el,"duration");const dur=F(+(durEl||0),divisions);
    if(voice===null&&!q(el,"rest")&&staff==="1")voice=v;
    const mine=(v===voice||voice===null)&&staff==="1";
    if(isChord){ if(mine&&lastNote&&!lastNote.chordSkip){/* keep top note only: higher pitch wins */const p=q(el,"pitch");if(p){const mp=midi(p);if(mp>lastNote.pitch){Object.assign(lastNote,{pitch:mp,step:tx(p,"step"),alter:+(tx(p,"alter")||0)})}}} continue;}
    const start=pos;pos=add(pos,dur);if(cmp(pos,maxPos)>0)maxPos=pos;
    if(!mine)continue;
    if(q(el,"rest")){lastNote=null;continue}
    const p=q(el,"pitch");if(!p)continue;const mp=midi(p);
    const ties=qa(el,"tie").map(t=>t.attrs.type);const notT=qa(q(el,"notations"),"tied").map(t=>t.attrs.type);const tieStop=ties.includes("stop")||notT.includes("stop");const tieStart=ties.includes("start")||notT.includes("start");
    const lyr=qa(el,"lyric").map(l=>({line:Math.max(0,(+(l.attrs.number||1)||1)-1),text:(qa(l,"text").map(t=>t.text).join(qa(l,"elision").length?"‿":"")),syllabic:tx(l,"syllabic")||"single",extend:!!q(l,"extend")})).filter(l=>l.text);
    const prev=tieOpen.get(mp);
    // Bögen (nicht Haltebögen): Anfang/Ende an der Note, bei übergebundenen Noten an deren Anfang
    const slurs=qa(q(el,"notations"),"slur");const doSlurs=nn=>{for(const sl of slurs){const k=sl.attrs.number||"1";if(sl.attrs.type==="start")slurOpen.set(k,nn.pos);else if(sl.attrs.type==="stop"&&slurOpen.has(k)){const st=slurOpen.get(k);slurOpen.delete(k);if(cmp(nn.pos,st)>0)out.slurs.push({start:st,end:nn.pos})}}};
    if(tieStop&&prev&&cmp(add(prev.pos,prev.dur),start)===0){prev.dur=add(prev.dur,dur);if(!tieStart)tieOpen.delete(mp);lastNote=prev;doSlurs(prev);continue}
    const n={pos:start,dur,pitch:mp,step:tx(p,"step"),alter:+(tx(p,"alter")||0),lyrics:lyr};out.notes.push(n);lastNote=n;doSlurs(n);
    if(tieStart)tieOpen.set(mp,n);}
  }
  pos=maxPos;
  const barLen=F(timeSig[0]*4,timeSig[1]);const actual=sub(pos,measureStart);
  for(const b of mBar){const right=(b.attrs.location||"right")==="right";const at=right?pos:measureStart;const style=tx(b,"bar-style")||"";const rep=q(b,"repeat");
   if(rep)bl.push({pos:at,kind:rep.attrs.direction==="forward"?"start":"end",times:+(rep.attrs.times||0)||0});
   else if(/light-light/.test(style)&&right)bl.push({pos:at,kind:"double"});
   for(const e of qa(b,"ending")){const ty=e.attrs.type;const nums=String(e.attrs.number||"").split(/[^0-9]+/).filter(Boolean).map(Number);
    if(ty==="start"){if(openEnd&&openEnd.end==null)openEnd.end=at;const t=(e.text||"").trim();openEnd={pos:at,end:null,nums,text:/\d/.test(t)?t:"",closed:true,mi};out.endings.push(openEnd)}
    else if((ty==="stop"||ty==="discontinue")&&openEnd&&openEnd.end==null){openEnd.end=at;openEnd.closed=ty==="stop"}}}
  if(openEnd&&openEnd.end==null&&openEnd.mi<mi-3)openEnd.end=measureStart;// OMR hat das Ende verpasst: Haus endet spätestens nach einigen Takten
  if(mi===0&&(meas.attrs.implicit==="yes"||cmp(actual,barLen)<0)&&cmp(actual,F(0))>0)out.pickup=actual;
  if(mi===measures.length-1&&mi>0&&cmp(actual,barLen)<0)out.lastBar={pos:measureStart,len:actual};
  if(mi>0&&mi<measures.length-1&&cmp(actual,barLen)<0&&cmp(actual,F(0))>0)out.irregular.push({pos:measureStart,len:actual,measure:+(meas.attrs.number)||mi});// kurzer Takt mitten im Stück (z. B. vor/nach einer Wiederholung)
 });
 out.length=pos;
 // Geteilte Takte am Zeilenende (Gesangbuch-Satz, z. B. 2+1 Schläge) werden wieder normale Takte — wir brechen selbst um.
 // Kurze Takte bleiben nur an Wiederholungen/Häusern, wo die Notation sie braucht (Auftakt nach dem Wiederholungszeichen).
 {const at=p=>bl.some(b=>b.kind!=="double"&&cmp(b.pos,p)===0)||out.endings.some(e=>cmp(e.pos,p)===0||(e.end&&cmp(e.end,p)===0));
  out.irregular=out.irregular.filter(r=>at(r.pos)||at(add(r.pos,r.len)))}
 for(const e of out.endings){if(e.end==null)e.end=pos;if(!e.text)e.text=e.nums.length?e.nums.map(n=>n+".").join(" "):"1.";if(!e.nums.length)e.nums=[+(e.text.match(/\d+/)||[1])[0]];delete e.mi}
 out.endings=out.endings.filter(e=>cmp(e.end,e.pos)>0);
 // Taktstriche je Position zusammenfassen: Ende + Anfang einer Wiederholung → kEndAndStartRepeat
 const byPos=new Map();for(const b of bl){const k=fstr(b.pos);const o=byPos.get(k)||{pos:b.pos,kinds:new Set(),times:0};o.kinds.add(b.kind);if(b.times)o.times=b.times;byPos.set(k,o)}
 for(const o of [...byPos.values()].sort((a,b)=>cmp(a.pos,b.pos))){const st=o.kinds.has("start"),en=o.kinds.has("end");
  const type=st&&en?"endstart":en?"end":st?"start":"double";
  if(type==="double"&&cmp(o.pos,pos)>=0)continue;if(type==="start"&&cmp(o.pos,pos)>=0)continue;
  out.barlines.push({pos:o.pos,type,...(o.times>2?{times:o.times}:{})})}
 if(!out.timeSigs.length)out.timeSigs.push({pos:F(0),num:4,den:4});
 computeSpans(out);
 return out;
 function midi(p){return (+tx(p,"octave")+1)*12+STEP[tx(p,"step")]+Math.round(+(tx(p,"alter")||0))}
}
// Kurzbeschreibung für die Oberfläche, z. B. "2 repeats, 1st/2nd endings"
function repeatSummary(m){const r=(m.barlines||[]).filter(b=>b.type==="end"||b.type==="endstart").length;const e=(m.endings||[]).length;
 return r||e?[r?r+(r>1?" repeats":" repeat"):"",e?e+(e>1?" endings":" ending"):""].filter(Boolean).join(", "):""}
function computeSpans(out){
 const lines=new Set();out.notes.forEach(n=>n.lyrics.forEach(l=>lines.add(l.line)));
 // Haltestrich nicht über Wiederholungszeichen/Hausgrenzen hinweg und nicht weiter, wenn die Zeile zu Ende ist und andere Zeilen weitersingen
 const cuts=[...(out.barlines||[]).map(b=>b.pos),...(out.endings||[]).flatMap(e=>[e.pos,e.end])];
 const cutBetween=(a,b)=>cuts.some(c=>cmp(c,a)>0&&cmp(c,b)<=0);
 for(const line of lines){let cur=null,prevEnd=null;const lastIdx=out.notes.map(n=>n.lyrics.some(x=>x.line===line)).lastIndexOf(true);
  out.notes.forEach((n,i)=>{if(prevEnd&&cmp(n.pos,prevEnd)>0)cur=null;prevEnd=add(n.pos,n.dur);const l=n.lyrics.find(x=>x.line===line);
   if(l){cur={l,n};l.span=F(0);return}
   if(cur&&(cutBetween(cur.n.pos,n.pos)||(i>lastIdx&&n.lyrics.length)))cur=null;
   if(cur)cur.l.span=sub(add(n.pos,n.dur),cur.n.pos)})}
}
module.exports={computeSpans,readMusicXML,F,add,sub,cmp,fstr,repeatSummary};
