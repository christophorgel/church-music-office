// Chorsatz (zwei Systeme, je zwei Stimmen) aus MusicXML lesen → Modell wie readMusicXML (notes = Sopran mit allen Strophen)
// plus model.satb = {A, T, B}. Oberes System: obere Stimme = Sopran, untere = Alt; unteres System: Tenor/Bass.
// Ein System mit nur einer Stimme (Akkorde) wird geteilt: höchster Ton oben, tiefster unten.
const {parseXML,q,qa,tx}=require("./xml.cjs");
const {readMusicXML,computeSpans,F,add,sub,cmp,fstr}=require("./musicxml-read.cjs");
const STEP={C:0,D:2,E:4,F:5,G:7,A:9,B:11};
function extract(doc){const ev=[];let staffBase=0;
 for(const part of qa(doc,"part")){let divisions=1,pos=F(0),maxStaff=1;
  for(const meas of qa(part,"measure")){let maxPos=pos;let last=null;
   for(const el of meas.children){
    if(el.name==="attributes"){const dv=tx(el,"divisions");if(dv)divisions=+dv;const st=tx(el,"staves");if(st)maxStaff=Math.max(maxStaff,+st)}
    else if(el.name==="backup")pos=sub(pos,F(+tx(el,"duration"),divisions));
    else if(el.name==="forward")pos=add(pos,F(+tx(el,"duration"),divisions));
    else if(el.name==="note"){if(q(el,"grace"))continue;const chord=!!q(el,"chord");const dur=F(+(tx(el,"duration")||0),divisions);
     const staff=staffBase+(+(tx(el,"staff")||1))-1;const voice=staff+":"+(tx(el,"voice")||"1");
     const p=q(el,"pitch");const lyr=qa(el,"lyric").map(l=>({line:Math.max(0,(+(l.attrs.number||1)||1)-1),text:qa(l,"text").map(t=>t.text).join(qa(l,"elision").length?"‿":""),syllabic:tx(l,"syllabic")||"single"})).filter(l=>l.text);
     const ties=qa(el,"tie").map(t=>t.attrs.type).concat(qa(q(el,"notations"),"tied").map(t=>t.attrs.type));
     const pi=p?{midi:(+tx(p,"octave")+1)*12+STEP[tx(p,"step")]+Math.round(+(tx(p,"alter")||0)),step:tx(p,"step"),alter:+(tx(p,"alter")||0),tieStart:ties.includes("start"),tieStop:ties.includes("stop")}:null;
     if(chord&&last){if(pi)last.pitches.push(pi);if(lyr.length&&!last.lyrics.length)last.lyrics=lyr;continue}
     const e={staff,voice,pos,dur,pitches:pi?[pi]:[],lyrics:lyr,rest:!!q(el,"rest")};ev.push(e);last=e;pos=add(pos,dur);if(cmp(pos,maxPos)>0)maxPos=pos}}
   pos=maxPos}
  staffBase+=maxStaff}
 return ev}
function line(events,pick){// events of one voice → notes (Ties zusammengefasst)
 const out=[];let open=null;
 for(const e of events.slice().sort((a,b)=>cmp(a.pos,b.pos))){if(e.rest||!e.pitches.length){open=null;continue}
  const p=pick(e.pitches);
  if(open&&open.pitch===p.midi&&cmp(add(open.pos,open.dur),e.pos)===0&&(open._tie||p.tieStop)){open.dur=add(open.dur,e.dur);open._tie=p.tieStart;continue}
  const n={pos:e.pos,dur:e.dur,pitch:p.midi,step:p.step,alter:p.alter,lyrics:[],_tie:p.tieStart};out.push(n);open=n}
 out.forEach(n=>delete n._tie);return out}
function readSATB(src){const doc=parseXML(src);const ev=extract(doc);
 const staves=[...new Set(ev.filter(e=>e.pitches.length).map(e=>e.staff))].sort((a,b)=>a-b);
 if(staves.length<2)return null;
 const base=readMusicXML(src);const lines={};const hi=ps=>ps.reduce((a,b)=>b.midi>a.midi?b:a),lo=ps=>ps.reduce((a,b)=>b.midi<a.midi?b:a);
 staves.slice(0,2).forEach((st,si)=>{const evs=ev.filter(e=>e.staff===st);const byV=new Map();evs.forEach(e=>{if(!byV.has(e.voice))byV.set(e.voice,[]);byV.get(e.voice).push(e)});
  const vs=[...byV.values()].filter(a=>a.some(e=>e.pitches.length)).map(a=>({a,mean:a.flatMap(e=>e.pitches.map(p=>p.midi)).reduce((s,x,_,arr)=>s+x/arr.length,0)})).sort((x,y)=>y.mean-x.mean);
  // Stimmen der OMR sind unzuverlässig (28.11.2026, Awake Awake #60: Sopran+Alt als Akkord in Stimme 1, geteilte
  // Notenköpfe teils in Stimme 2 → Alt fehlte und wurde mit dem Sopran aufgefüllt). Deshalb stimmenunabhängig:
  // je Einsatzzeit alle Töne des Systems; höchster → obere Linie, tiefster → untere — aber nur, wenn die Linie
  // nicht noch klingt. Ein einzelner Ton bei zwei freien Linien = gemeinsamer Notenkopf → beide.
  const split=()=>{const groups=new Map();evs.filter(e=>!e.rest&&e.pitches.length).forEach(e=>{const k=fstr(e.pos);if(!groups.has(k))groups.set(k,[]);groups.get(k).push(e)});
   const U=[],D=[];let uEnd=F(0),dEnd=F(0);
   for(const g of [...groups.values()].sort((a,b)=>cmp(a[0].pos,b[0].pos))){const pos=g[0].pos;const cand=g.flatMap(e=>e.pitches.map(p=>({e,p})));
    const top=cand.reduce((a,b)=>b.p.midi>a.p.midi?b:a),bot=cand.reduce((a,b)=>b.p.midi<a.p.midi?b:a);
    const uFree=cmp(pos,uEnd)>=0,dFree=cmp(pos,dEnd)>=0;
    if(uFree&&dFree){U.push({pos,dur:top.e.dur,pitches:[top.p]});uEnd=add(pos,top.e.dur);D.push({pos,dur:bot.e.dur,pitches:[bot.p]});dEnd=add(pos,bot.e.dur)}
    else if(uFree){U.push({pos,dur:top.e.dur,pitches:[top.p]});uEnd=add(pos,top.e.dur)}
    else if(dFree){D.push({pos,dur:bot.e.dur,pitches:[bot.p]});dEnd=add(pos,bot.e.dur)}}
   return [U,D]};
  const [U,D]=split();const one=ps=>ps[0];
  let up=line(U,one),down=line(D,one);
  lines[si===0?"S":"T"]=up;lines[si===0?"A":"B"]=down});
 // Geteilte Notenköpfe (Unisono) erkennt die OMR nur in einer Stimme: Lücken mit der Partnerstimme füllen
 const fill=(a,b)=>{const cover=n=>a.some(x=>cmp(x.pos,add(n.pos,n.dur))<0&&cmp(add(x.pos,x.dur),n.pos)>0);for(const n of b)if(!cover(n))a.push({...n,lyrics:[]});a.sort((x,y)=>cmp(x.pos,y.pos))};
 fill(lines.A,lines.S);fill(lines.S,lines.A);fill(lines.B,lines.T);fill(lines.T,lines.B);
 // Strophen: alle Silben des oberen Systems an die Sopran-Note gleicher Position
 const lyrAt=new Map();ev.filter(e=>e.staff===staves[0]&&e.lyrics.length).forEach(e=>{const k=fstr(e.pos);const have=lyrAt.get(k)||[];for(const l of e.lyrics)if(!have.some(h=>h.line===l.line))have.push(l);lyrAt.set(k,have)});
 lines.S.forEach(n=>{n.lyrics=lyrAt.get(fstr(n.pos))||[]});
 base.notes=lines.S;base.satb={A:lines.A,T:lines.T,B:lines.B};base.clef="G";
 computeSpans(base);return base}
module.exports={readSATB};
