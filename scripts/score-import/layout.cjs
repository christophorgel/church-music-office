// Seitenaufteilung für die Dorico-Ausgabe: Takte gleichmäßig auf Systeme verteilen (alle Systeme volle Breite),
// Ziel eine Seite; dafür darf das Spatium bis MIN_SCALE der Vorlage schrumpfen, sonst mehrere Seiten.
// Breiten in Spatien (geschätzt aus Silbenlänge und Notenwert), kalibriert an der Hymn-Vorlage (4,33 pt, Letter, Rand 108 pt).
const {add,cmp,fstr}=require("./musicxml-read.cjs");
const {bars}=require("./musicxml-write.cjs");
const MIN_SCALE=0.85, MAX_FILL=0.9, CHAR_W=1.05, SYL_GAP=0.9;
const q=f=>f[0]/f[1];
function noteMin(d){return d>=4?6.5:d>=3?6:d>=2?5:d>=1.5?4.2:d>=1?3.4:d>=0.75?3:d>=0.5?2.6:2.2}
function barWidths(model){
 const bs=bars(model);
 return bs.map(b=>{const end=add(b.start,b.len);let w=1.2;
  const inBar=ns=>(ns||[]).filter(n=>cmp(n.pos,b.start)>=0&&cmp(n.pos,end)<0);
  const ns=inBar(model.notes);const others=model.satb?["A","T","B"].flatMap(k=>inBar(model.satb[k])):[];
  const onsets=new Map();for(const n of ns.concat(others)){const k=q(n.pos);const d=Math.min(q(n.dur),q(end)-q(n.pos));const o=onsets.get(k)||{d:99,chars:0};o.d=Math.min(o.d,d);onsets.set(k,o)}
  for(const n of ns){const chars=Math.max(0,...n.lyrics.map(l=>[...l.text].length+((l.syllabic==="begin"||l.syllabic==="middle")?0.6:0)));onsets.get(q(n.pos)).chars=chars}
  for(const o of onsets.values())w+=Math.max(noteMin(o.d),o.chars?o.chars*CHAR_W+SYL_GAP:0);
  if(!onsets.size)w+=noteMin(q(b.len));return {start:b.start,w}})}
// Takte in S zusammenhängende Systeme teilen, möglichst gleich voll (min. Summe der Quadratabweichungen), keine über cap
function partition(ws,caps,S){const n=ws.length;if(S>n)return null;const pre=[0];ws.forEach(w=>pre.push(pre[pre.length-1]+w));
 const INF=1e18;const dp=Array.from({length:S+1},()=>new Array(n+1).fill(INF));const bk=Array.from({length:S+1},()=>new Array(n+1).fill(-1));dp[0][0]=0;
 for(let s=1;s<=S;s++)for(let j=s;j<=n;j++)for(let i=s-1;i<j;i++){if(dp[s-1][i]>=INF)continue;const cap=caps(s-1);const fill=(pre[j]-pre[i])/cap;if(fill>MAX_FILL)continue;
  const pen=(1-fill)**2+((j-i)===1&&n>2?0.5:0);const v=dp[s-1][i]+pen;if(v<dp[s][j]){dp[s][j]=v;bk[s][j]=i}}
 if(dp[S][n]>=INF)return null;const starts=[];let j=n;for(let s=S;s>0;s--){const i=bk[s][j];starts.unshift(i);j=i}return starts}
function planLayout(model,tpl){// tpl: {space, pageW, pageH, marginL, marginR, firstTop, bottom}
 const ws=barWidths(model);const nb=ws.length;const verses=new Set();model.notes.forEach(n=>n.lyrics.forEach(l=>verses.add(l.line)));const V=Math.max(1,verses.size);
 const acc=Math.abs(model.fifths|0);
 for(const scale of [1,0.95,0.9,MIN_SCALE]){const sp=tpl.space*scale;const widthSp=(tpl.pageW-tpl.marginL-tpl.marginR)/sp;
  const caps=s=>widthSp-(s===0?8+acc*1.1:5.5+acc*1.1);
  let S=1,starts=null;while(S<=nb&&!(starts=partition(ws.map(x=>x.w),caps,S)))S++;
  if(!starts)continue;
  const sysH=sp*(10.9+2.06*V+(model.satb?20:0)+((model.endings||[]).length?2.5:0));const usable=tpl.pageH-tpl.firstTop-tpl.bottom;
  if(S*sysH<=usable)return {space:+sp.toFixed(2),systems:starts.map(i=>ws[i].start),onePage:true,count:S};
 }
 // passt nicht auf eine Seite: Vorlagengröße, gleichmäßige Systeme, mehrere Seiten
 const sp=tpl.space;const widthSp=(tpl.pageW-tpl.marginL-tpl.marginR)/sp;const caps=s=>widthSp-(s===0?8+acc*1.1:5.5+acc*1.1);
 let S=1,starts=null;while(S<=nb&&!(starts=partition(ws.map(x=>x.w),caps,S)))S++;
 return {space:sp,systems:starts?starts.map(i=>ws[i].start):[],onePage:false,count:S};
}
module.exports={planLayout,barWidths};
