// Modell → sauberes MusicXML (partwise 3.1). Melodie: eine Stimme mit Strophen.
// Chorsatz (model.satb): ein Instrument „Choir“ mit zwei Systemen — S (Hals hoch) + A (runter) oben, T + B unten (Bassschlüssel).
const {F,add,sub,cmp,fstr}=require("./musicxml-read.cjs");
const esc=s=>String(s??"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
const lcm=(a,b)=>{const g=(x,y)=>y?g(y,x%y):x;return a/g(a,b)*b};
const TYPES=[[4,"whole"],[2,"half"],[1,"quarter"],[1/2,"eighth"],[1/4,"16th"],[1/8,"32nd"],[1/16,"64th"]];
const STEPS=["C","C","D","D","E","F","F","G","G","A","A","B"];
function pieces(q){const out=[];let rest=q;while(rest>1e-9){let found=null;for(const [v,t] of TYPES){for(const dots of [2,1,0]){const val=v*(dots===2?1.75:dots===1?1.5:1);if(val<=rest+1e-9){found={val,type:t,dots};break}}if(found)break}
 if(!found)break;out.push(found);rest-=found.val}return out}
function bars(model){const res=[];const tsList=model.timeSigs.slice().sort((a,b)=>cmp(a.pos,b.pos));let pos=F(0);let ti=0;let ts=tsList[0];const end=model.length;let first=true;
 while(cmp(pos,end)<0){while(ti+1<tsList.length&&cmp(tsList[ti+1].pos,pos)<=0){ti++;ts=tsList[ti]}
  let len=F(ts.num*4,ts.den);if(first&&model.pickup)len=model.pickup;
  const irr=(model.irregular||[]).find(x=>cmp(x.pos,pos)===0);if(irr)len=irr.len;
  if(ti+1<tsList.length&&cmp(add(pos,len),tsList[ti+1].pos)>0)len=sub(tsList[ti+1].pos,pos);
  if(cmp(add(pos,len),end)>0)len=sub(end,pos);
  res.push({start:pos,len,ts,showTs:first||(res.length&&res[res.length-1].ts!==ts)});pos=add(pos,len);first=false}
 return res}
// Noten einer Stimme in einem Takt
function voiceXml(notes,b,div,o){const end=add(b.start,b.len);let x="",cur=b.start;
 const rest=(len)=>{for(const p of pieces(len[0]/len[1]))x+=`      <note>${o.hideRests?'<rest/>':'<rest/>'}<duration>${Math.round(p.val*div)}</duration><voice>${o.voice}</voice><type>${p.type}</type>${"<dot/>".repeat(p.dots)}${o.staff?`<staff>${o.staff}</staff>`:""}</note>\n`};
 for(const n of notes){const nEnd=add(n.pos,n.dur);if(cmp(nEnd,b.start)<=0||cmp(n.pos,end)>=0)continue;
  const s=cmp(n.pos,b.start)<0?b.start:n.pos;const e=cmp(nEnd,end)>0?end:nEnd;if(cmp(s,cur)<0)continue;
  if(cmp(s,cur)>0)rest(sub(s,cur));
  const ps=pieces(sub(e,s)[0]/sub(e,s)[1]);const startsHere=cmp(s,n.pos)===0;const endsHere=cmp(e,nEnd)===0;
  ps.forEach((p,pi)=>{const tieStop=!(startsHere&&pi===0);const tieStart=!(endsHere&&pi===ps.length-1);
   const step=n.step||STEPS[n.pitch%12];const alter=n.alter??0;const oct=Math.floor((n.pitch-alter)/12)-1;
   x+=`      <note><pitch><step>${step}</step>${alter?`<alter>${alter}</alter>`:""}<octave>${oct}</octave></pitch><duration>${Math.round(p.val*div)}</duration>`+
    (tieStop?`<tie type="stop"/>`:"")+(tieStart?`<tie type="start"/>`:"")+`<voice>${o.voice}</voice><type>${p.type}</type>${"<dot/>".repeat(p.dots)}`+(o.stem?`<stem>${o.stem}</stem>`:"")+(o.staff?`<staff>${o.staff}</staff>`:"")+
    (()=>{const first=startsHere&&pi===0,lastP=endsHere&&pi===ps.length-1;const slS=first&&(o.slurs||[]).some(x=>cmp(x.start,n.pos)===0),slE=first&&(o.slurs||[]).some(x=>cmp(x.end,n.pos)===0);
     return (tieStop||tieStart||slS||slE)?`<notations>${tieStop?'<tied type="stop"/>':""}${tieStart?'<tied type="start"/>':""}${slE?'<slur type="stop" number="1"/>':""}${slS?'<slur type="start" number="1"/>':""}</notations>`:""})();
   if(startsHere&&pi===0)for(const l of (n.lyrics||[]).slice().sort((a,b)=>a.line-b.line))x+=`<lyric number="${l.line+1}"><syllabic>${l.syllabic||"single"}</syllabic><text>${esc(l.text)}</text>${l.span&&cmp(l.span,n.dur)>0?"<extend/>":""}</lyric>`;
   x+=`</note>\n`});
  cur=e}
 if(cmp(cur,end)<0)rest(sub(end,cur));return x}
function writeMusicXML(model){
 const satb=!!model.satb;const all=[model.notes].concat(satb?[model.satb.A,model.satb.T,model.satb.B]:[]);
 const allDen=[1];all.forEach(ns=>ns.forEach(n=>allDen.push(n.pos[1],n.dur[1])));if(model.pickup)allDen.push(model.pickup[1]);const div=allDen.reduce(lcm,1);
 let x=`<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 3.1 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">\n<score-partwise version="3.1">\n`;
 x+=`  <work><work-title>${esc(model.title)}</work-title></work>\n`;
 x+=`  <identification>\n`+(model.composer?`    <creator type="composer">${esc(model.composer)}</creator>\n`:"")+(model.lyricist?`    <creator type="lyricist">${esc(model.lyricist)}</creator>\n`:"")+(model.copyright?`    <rights>${esc(model.copyright)}</rights>\n`:"")+`    <encoding><software>OLQA Score Import</software><encoding-date>${new Date().toISOString().slice(0,10)}</encoding-date></encoding>\n  </identification>\n`;
 if(model.title)x+=`  <credit page="1"><credit-type>title</credit-type><credit-words justify="center" valign="top" font-size="22">${esc(model.title)}</credit-words></credit>\n`;
 if(model.subtitle)x+=`  <credit page="1"><credit-type>subtitle</credit-type><credit-words justify="center" valign="top">${esc(model.subtitle)}</credit-words></credit>\n`;
 if(model.composer)x+=`  <credit page="1"><credit-type>composer</credit-type><credit-words justify="right" valign="top">${esc(model.composer)}</credit-words></credit>\n`;
 if(model.lyricist)x+=`  <credit page="1"><credit-type>lyricist</credit-type><credit-words justify="left" valign="top">${esc(model.lyricist)}</credit-words></credit>\n`;
 x+=`  <part-list><score-part id="P1"><part-name>${esc(model.partName||(satb?"Choir":"Melody"))}</part-name></score-part></part-list>\n  <part id="P1">\n`;
 const bs=bars(model);const sorted=ns=>ns.slice().sort((a,b)=>cmp(a.pos,b.pos));
 const clef=/^F/.test(model.clef||"")?["F",4]:["G",2];
 bs.forEach((b,bi)=>{const num=model.pickup?bi:bi+1;
  x+=`    <measure number="${num}"${bi===0&&model.pickup?' implicit="yes"':''}>\n`;
  const bEnd=add(b.start,b.len);const blAt=p=>(model.barlines||[]).find(l=>cmp(l.pos,p)===0);
  const endStart=(model.endings||[]).find(e=>cmp(e.pos,b.start)===0),endStop=(model.endings||[]).find(e=>cmp(e.end,bEnd)===0);
  const lb=blAt(b.start);const fwd=lb&&(lb.type==="start"||lb.type==="endstart");
  const left=(fwd||endStart)?`      <barline location="left">${fwd?'<bar-style>heavy-light</bar-style>':''}${endStart?`<ending number="${endStart.nums.join(", ")}" type="start">${esc(endStart.text)}</ending>`:''}${fwd?'<repeat direction="forward"/>':''}</barline>\n`:"";
  if(bi===0||b.showTs){x+=`      <attributes>`+(bi===0?`<divisions>${div}</divisions><key><fifths>${model.fifths|0}</fifths><mode>${/minor/.test(model.mode)?"minor":"major"}</mode></key>`:"")+
   `<time${model.timeSymbol&&bi===0?` symbol="${model.timeSymbol}"`:""}${model.hideTimeSig?' print-object="no"':""}><beats>${b.ts.num}</beats><beat-type>${b.ts.den}</beat-type></time>`+
   (bi===0?(satb?`<staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef>`:`<clef><sign>${clef[0]}</sign><line>${clef[1]}</line></clef>`):"")+`</attributes>\n`}
  x+=left;
  const back=`      <backup><duration>${Math.round(b.len[0]/b.len[1]*div)}</duration></backup>\n`;
  if(!satb)x+=voiceXml(sorted(model.notes),b,div,{voice:1,slurs:model.slurs,stem:model.hideStems?"none":undefined});
  else{x+=voiceXml(sorted(model.notes),b,div,{voice:1,staff:1,stem:"up",slurs:model.slurs})+back+voiceXml(sorted(model.satb.A),b,div,{voice:2,staff:1,stem:"down"})+back+
   voiceXml(sorted(model.satb.T),b,div,{voice:3,staff:2,stem:"up"})+back+voiceXml(sorted(model.satb.B),b,div,{voice:4,staff:2,stem:"down"})}
  {const rb=blAt(bEnd);const back=rb&&(rb.type==="end"||rb.type==="endstart");const last=bi===bs.length-1;
   const style=back||last?"light-heavy":rb&&rb.type==="double"?"light-light":"";
   if(style||endStop)x+=`      <barline location="right">${style?`<bar-style>${style}</bar-style>`:""}${endStop?`<ending number="${endStop.nums.join(", ")}" type="${endStop.closed?"stop":"discontinue"}"/>`:""}${back?`<repeat direction="backward"${rb.times?` times="${rb.times}"`:""}/>`:""}</barline>\n`}
  x+=`    </measure>\n`});
 return x+`  </part>\n</score-partwise>\n`}
module.exports={writeMusicXML,bars};
