// Fill a Dorico hymn template with a melody model from musicxml-read.js
const L=require("./dtnlib.cjs");const {readZip,writeZip}=require("./ziplib.cjs");const {F,add,sub,cmp,fstr}=require("./musicxml-read.cjs");const {planLayout}=require("./layout.cjs");const {bars}=require("./musicxml-write.cjs");
const clone=o=>JSON.parse(JSON.stringify(o));
const A=(n,k)=>{const x=L.find(n,k);if(!x)throw new Error("Feld fehlt: "+k);return x};
const setv=(n,k,v)=>{A(n,k).v=String(v)};
const SHARPS=["F","C","G","D","A","E","B"],FLATS=["B","E","A","D","G","C","F"];
const MAJ=["C","G","D","A","E","B","F#","C#"],MAJF=["C","F","Bb","Eb","Ab","Db","Gb","Cb"];
const MIN=["A","E","B","F#","C#","G#","D#","A#"],MINF=["A","D","G","C","F","Bb","Eb","Ab"];
const ACC={"#":"accidental.12et.western.sharp","b":"accidental.12et.western.flat","":"accidental.12et.western.natural"};
function fillTemplate(templateBuf,model,opts={}){
 const entries=readZip(templateBuf);const sc=entries.find(e=>e.name==="score.dtn");
 const m=L.read(sc.data);const root=m.root;
 // Prototypen (Noten-, Silben-, Takt-, Tonart-Knoten) aus einer gefüllten Vorlage, falls diese Vorlage leer ist (z. B. Standard-Chorprojekt)
 let pFlow=null;if(opts.protoBuf){const pe=readZip(opts.protoBuf).find(e=>e.name==="score.dtn");pFlow=L.path(L.read(pe.data).root,"flows","array").c[0]}
 const pTab=k=>{if(!pFlow)return [];const t=L.path(pFlow,"elementTables","array").c.find(t=>t.k===k);return (t&&L.find(t,"array").c)||[]};
 const pEvents=pFlow?[].concat(...L.path(pFlow,"blocks","array").c.map(b=>L.find(b,"events").c||[])):[];
 const title=opts.title??model.title??"";
 // --- project info
 const info=A(root,"info");setv(info,"title",title);setv(info,"composer",model.composer||"");setv(info,"lyricist",model.lyricist||"");setv(info,"copyright","");/* Copyright nicht ins Projekt: die Vorlage druckt {@projectCopyright@} unten über die Musik */setv(info,"subtitle",model.subtitle||"");
 {const fp=L.find(info,"filePath");if(fp)fp.v="";}
 const flow=L.path(root,"flows","array").c[0];setv(flow,"flowName",title);
 const fi=A(flow,"flowInfo");setv(fi,"title",title);setv(fi,"composer",model.composer||"");setv(fi,"lyricist",model.lyricist||"");setv(fi,"subtitle",model.subtitle||"");setv(fi,"copyright","");
 // header text frame (template shows a custom heading, e.g. "Psalm 128")
 const tfl=L.path(root,"textFlows","array");if(tfl&&tfl.c&&opts.heading!==null){for(const t of tfl.c){const walk=n=>{if(n.k==="fragment"&&n.c){const c=L.find(n,"content");if(c&&c.v&&!c.v.includes("{@"))c.v=opts.heading??title}(n.c||[]).forEach(walk)};walk(t)}}
 // --- element tables
 const tables=L.path(flow,"elementTables","array").c;const tab=k=>L.find(tables.find(t=>t.k===k),"array");
 let nextEv=1000;const ev=()=>nextEv++;
 // tonality
 const tonTab=tab("TonalityDivisionElementTableDefinition");if(!(tonTab.c&&tonTab.c.length)){const p=pTab("TonalityDivisionElementTableDefinition")[0];if(!p)throw new Error("Template has no key signature data");tonTab.t="L";tonTab.f=0;tonTab.c=[clone(p)]}const tonEl=tonTab.c[0];const tonData=A(tonEl,"tonalityDivisionData");const ks=A(tonData,"keySignature");
 const f=Math.max(-7,Math.min(7,model.fifths|0));const minor=/minor/i.test(model.mode||"");
 const rootName=(minor?(f>=0?MIN[f]:MINF[-f]):(f>=0?MAJ[f]:MAJF[-f]));
 const rt=L.path(ks,"root");setv(rt,"tonalityType",minor?"kKeySigMinor":"kKeySigMajor");const rr=L.find(rt,"root");setv(rr,"noteName",rootName[0]);setv(rr,"accidentalID",ACC[rootName.slice(1)]);
 const accArr=A(ks,"accidentals");const accTpl=clone((accArr.c||[])[0]||pTab("TonalityDivisionElementTableDefinition").map(e=>(L.path(e,"tonalityDivisionData","keySignature","accidentals").c||[])[0]).find(Boolean)||null);
 const accNames=f>=0?SHARPS.slice(0,f):FLATS.slice(0,-f);
 if(accNames.length){if(!accTpl)throw new Error("Vorlage hat keine Vorzeichen-Schablone");accArr.t="L";accArr.c=accNames.map(nm=>{const a=clone(accTpl);const na=L.find(a,"noteNameAndAccidental");setv(na,"noteName",nm);setv(na,"accidentalID",ACC[f>=0?"#":"b"]);return a})}
 else {accArr.t="E";accArr.f=0;delete accArr.c}
 // bar divisions
 const barTab=tab("BarDivisionElementTableDefinition");const barTpl=clone((barTab.c||[])[0]||pTab("BarDivisionElementTableDefinition")[0]);
 const barDefs=[];// {pos, num, den, irregular, hide}
 model.timeSigs.forEach((t,i)=>{barDefs.push({pos:t.pos,num:t.num,den:t.den,irregular:(i===0&&model.pickup)?model.pickup:null,hide:!!model.hideTimeSig})});
 if(model.lastBar&&!(model.pickup&&cmp(model.lastBar.pos,F(0))===0)){const cur=[...model.timeSigs].reverse().find(t=>cmp(t.pos,model.lastBar.pos)<=0);barDefs.push({pos:model.lastBar.pos,num:cur.num,den:cur.den,irregular:model.lastBar.len,hide:true})}
 // kurze Takte mitten im Stück und Wiederholungs-/Doppelstriche brauchen eine (unsichtbare) Taktart an ihrer Position
 const tsAt=p=>[...model.timeSigs].reverse().find(t=>cmp(t.pos,p)<=0)||model.timeSigs[0];
 const defAt=p=>{let d=barDefs.find(x=>cmp(x.pos,p)===0);if(!d){const t=tsAt(p);d={pos:p,num:t.num,den:t.den,irregular:null,hide:true};barDefs.push(d)}return d};
 for(const r of model.irregular||[])defAt(r.pos).irregular=r.len;
 for(const b of model.barlines||[]){if(cmp(b.pos,model.length)>=0&&b.type!=="end")continue;defAt(b.pos).barline={start:"kStartRepeat",end:"kEndRepeat",endstart:"kEndAndStartRepeat",double:"kDouble"}[b.type]}
 barDefs.sort((a,b)=>cmp(a.pos,b.pos));
 // --- blocks
 const blocks=L.path(flow,"blocks","array").c;const blk=t=>blocks.find(b=>L.find(b,"parentEventStreamType").v===t);
 const gBlock=blk("kGlobalTimebaseStream");
 // Stimmen: oberes System Hals hoch = Sopran/Melodie, Hals runter = Alt; unteres System Tenor/Bass (Chor-Vorlage)
 const fpI=L.path(flow,"flowPlayers","array").c[0];const fpInst=L.find(fpI,"flowPlayerInstruments").c[0];
 const staveOrder=(L.find(fpInst,"staveStreamInfos").c||[]).map(x=>L.find(x,"staveID").v);
 const ess=L.path(flow,"eventStreams","array").c;const bis=L.path(flow,"blockInstances","array").c;
 const blockOfStream=id=>{const es=ess.find(e=>L.find(e,"streamID").v===String(id));const bi=es&&bis.find(b=>L.find(b,"blockInstanceID").v===String(L.find(es,"blockInstanceIDs").v).split(",")[0]);return bi&&blocks.find(b=>L.find(b,"blockID").v===L.find(bi,"blockID").v)};
 const voiceBlocks={};for(const v of (L.find(fpInst,"voiceStreamInfos").c||[])){const st=staveOrder.indexOf(L.find(v,"defaultLogicalStaveID").v);const up=L.find(v,"voiceDirection").v!=="kPreferStemsDown";
  const key=st===0?(up?"S":"A"):st===1?(up?"T":"B"):null;if(key&&!voiceBlocks[key])voiceBlocks[key]=blockOfStream(L.find(v,"voiceStreamID").v)}
 const vBlock=voiceBlocks.S||blk("kVoiceStream");
 if(model.satb&&!(voiceBlocks.A&&voiceBlocks.T&&voiceBlocks.B))throw new Error("This piece is for four voices (SATB) but the template has no choir system with four voices");
 const gEvents=A(gBlock,"events"),vEvents=A(vBlock,"events");
 const gOld=gEvents.c||[];const pick=(arr,f)=>arr.find(f);const barEvTpl=clone(pick(gOld,e=>e.k==="BarDivisionEventDefinition")||pick(pEvents,e=>e.k==="BarDivisionEventDefinition"));
 let tonEv=gOld.find(e=>e.k==="TonalityDivisionEventDefinition");if(!tonEv){const p=pick(pEvents,e=>e.k==="TonalityDivisionEventDefinition");if(p){tonEv=clone(p);tonEv._new=true}}const frameBreak=gOld.find(e=>e.k==="BreakEventDefinition"&&L.find(e,"breakType").v==="kFrameBreak");
 const oldV=[].concat(...Object.values(voiceBlocks).concat([vBlock]).map(b=>L.find(b,"events").c||[])).concat(pEvents);const noteFirstTpl=clone(oldV.find(e=>e.k==="NoteEventDefinition"&&(L.path(e,"propertyTable","entries").c||[]).some(x=>L.find(x,"propertyType").v==="kNoteOrRestStartsVoice")));
 const noteTpl=clone(oldV.find(e=>e.k==="NoteEventDefinition"&&(L.path(e,"propertyTable","entries").c||[]).length===1));
 const lyrEvTpl=clone(oldV.find(e=>e.k==="LyricEventDefinition"));
 const lyrTab=tab("LyricElementTableDefinition");const lyrElems=(lyrTab.c||[]).concat(pTab("LyricElementTableDefinition"));
 const lyrElFirstTpl=clone(lyrElems.find(e=>(L.path(e,"propertyTable","entries").c||[]).length));
 const lyrElTpl=clone(lyrElems.find(e=>!(L.path(e,"propertyTable","entries").c||[]).length));
 // ids: start fresh event numbering above everything (keep template's tonality/clef/frame ids)
 const usedIds=[];const walkIds=n=>{if(n.t==="A"&&n.k==="eventID")usedIds.push(+n.v);(n.c||[]).forEach(walkIds)};walkIds(flow);nextEv=Math.max(0,+(L.find(A(root,"idGenerators"),"event").v||0),...usedIds)+1;
 if(tonEv&&tonEv._new){delete tonEv._new;const id=ev();setv(tonEv,"eventID",id);setv(tonEv,"position","0");setv(tonEv,"tonalityDivisionElementID",0);setv(tonEl,"elementID",0);setv(tonEl,"referencingEventIDs",id)}
 // global events
 const gNew=[];if(frameBreak)gNew.push(frameBreak);
 const barEls=[];barDefs.forEach((b,i)=>{const e=clone(barEvTpl);const id=ev();setv(e,"eventID",id);setv(e,"position",fstr(b.pos));setv(e,"barDivisionElementID",i);
  const el=clone(barTpl);setv(el,"elementID",i);setv(el,"referencingEventIDs",id);
  const pt=L.path(el,"propertyTable","entries");
  if(b.hide){const ent={t:"N",hi:pt.hi,k:"entry",f:0,c:[{t:"A",hi:pt.hi,k:"propertyType",v:"kTimeSignatureHide"},{t:"A",hi:pt.hi,k:"value",v:'string: "true"'}]};pt.t="L";pt.f=0;pt.c=[ent]}else{pt.t="E";pt.f=0;delete pt.c}
  const bd=A(el,"barDivisionData");if(i===0&&L.find(bd,"timeSignatureCommon"))setv(bd,"timeSignatureCommon",/^(common|cut)$/.test(model.timeSymbol||"")?"true":"false");setv(bd,"irregularBarLength",b.irregular?fstr(b.irregular):"0");
  const tsd=L.path(bd,"timeSignature","timeSignaturesAndDivisions").c[0];const ts=A(tsd,"timeSignature");setv(ts,"numerator",b.num);setv(ts,"denominator",b.den);
  const bg=L.path(ts,"beatGroupingAndOptions","beatGrouping");const compound=b.den===8&&b.num%3===0&&b.num>3;
  setv(bg,"beatUnit",compound?"kDottedCrotchet":({1:"kSemibreve",2:"kMinim",4:"kCrotchet",8:"kQuaver",16:"kSemiquaver"})[b.den]||"kCrotchet");
  const nb=compound?b.num/3:b.num;setv(bg,"beatLengthsInUnits","steamVariantList:list: "+Array(nb).fill("{int: 1}").join(", "));
  {const old=L.find(bd,"barlineChangeIfAny");if(old)bd.c.splice(bd.c.indexOf(old),1);if(b.barline)bd.c.push({t:"N",hi:bd.hi,k:"barlineChangeIfAny",f:0,c:[{t:"A",hi:bd.hi,k:"type",v:b.barline}]})}
  barEls.push(el);gNew.push(e)});
 // Häuser (1./2. Klammer): aneinandergrenzende Klammern bilden eine Dorico-Haus-Linie mit Segmenten
 {const ends=(model.endings||[]).slice().sort((a,b)=>cmp(a.pos,b.pos));const groups=[];for(const e of ends){const g=groups[groups.length-1];if(g&&cmp(g[g.length-1].end,e.pos)===0)g.push(e);else groups.push([e])}
  const A_=(k,v)=>({t:"A",k,v:String(v)});const ent=(type,val,seg)=>({t:"N",k:"entry",f:0,c:[A_("propertyType",type),A_("value",val)].concat(seg==null?[]:[{t:"N",k:"context",f:0,c:[A_("layoutIDWithFrameChainID","steamVariantList:list: {int: -1}, {int: -1}, {bool: false}"),A_("blockInstanceID",-1),A_("propertyOffset",`string: "2:${seg}:0:0"`)]}])});
  for(const g of groups){const last=g[g.length-1];const times=Math.max(g.length,...g.flatMap(e=>e.nums));
   const entries=[ent("kRepeatEndingLineNumSegments","int: "+g.length),ent("kRepeatEndingLineNumTimesPlayed","int: "+times),ent("kRepeatEndingLineEndOfLineAppearance",`string: "${last.closed?"kClosedFullLength":"kOpenFullLength"}"`)];
   g.forEach((e,i)=>{entries.push(ent("kRepeatEndingLineSegmentDuration",`string: "${fstr(sub(e.end,e.pos))}"`,i),ent("kRepeatEndingLineSegmentText",'string: "'+e.text.replace(/"/g,"'")+'"',i))});
   gNew.push({t:"N",k:"RepeatEndingLineEventDefinition",f:0,c:[A_("eventID",ev()),A_("position",fstr(g[0].pos)),A_("secondaryPosition",0),A_("duration",fstr(sub(last.end,g[0].pos))),A_("secondaryEndOffset",0),{t:"N",k:"propertyTable",f:0,c:[{t:"L",k:"entries",f:0,c:entries}]}]})}}
 barTab.t="L";barTab.c=barEls;
 if(tonEv)gNew.splice(1,0,tonEv);
 // Seitenaufteilung: gleichmäßige Systemumbrüche, letztes System volle Breite, Spatium ggf. kleiner (layout.cjs)
 const layouts=L.path(root,"layouts","array").c;const lo0=L.find(layouts[0],"layoutOptions");const psm=L.find(lo0,"pageSizeAndMarginOptions");const mg=L.path(psm,"margins","margins");
 const num=(n,k,d)=>{const x=n&&L.find(n,k);return x?parseFloat(x.v):d};
 const plan=opts.noLayout?null:planLayout(model,{space:num(lo0,"defaultSpaceSize",4.33),pageW:num(psm,"pageWidth",612),pageH:num(psm,"pageHeight",792),marginL:num(mg,"inner",72),marginR:num(mg,"outer",72),firstTop:(model.satb?150:85)+num(mg,"top",42)-42,bottom:num(mg,"bottom",42)+30});
 for(const lay of layouts){const lo=L.find(lay,"layoutOptions");const nsj=lo&&L.find(lo,"noteSpacingJustificationOptions");if(nsj){const t=L.find(nsj,"finalSystemJustificationThreshold");if(t)t.v="0";const u=L.find(nsj,"useFinalSystemJustificationThreshold");if(u)u.v="true"}}
 if(plan){setv(lo0,"defaultSpaceSize",plan.space);
  const sysTpl=gOld.find(e=>e.k==="BreakEventDefinition"&&L.find(e,"breakType").v==="kSystemBreak")||pEvents.find(e=>e.k==="BreakEventDefinition"&&L.find(e,"breakType").v==="kSystemBreak")||(frameBreak&&(()=>{const c=clone(frameBreak);setv(c,"breakType","kSystemBreak");return c})());
  // Von Hand vorgegebene Systemanfänge (final.json systemStarts, 29.11.2026), wenn Doricos Platzbedarf die Schätzung übersteigt
  if(Array.isArray(model.systemStarts)&&model.systemStarts.length)plan.systems=model.systemStarts;
  if(sysTpl)for(const p of plan.systems){if(cmp(p,F(0))<=0)continue;const e=clone(sysTpl);setv(e,"eventID",ev());setv(e,"position",fstr(p));gNew.push(e)}
  if(opts.planOut)Object.assign(opts.planOut,{space:plan.space,systems:plan.count,onePage:plan.onePage});}
 gNew.sort((a,b)=>cmp(pf(L.find(a,"position").v),pf(L.find(b,"position").v)));
 gEvents.t="L";gEvents.c=gNew;
 // Notenwerte erzwingen (Dorico „Dauer erzwingen“): eine Halbe auf Schlag 2 bleibt eine Halbe statt zwei gebundener Viertel.
 // Nur für Noten, die einen einzigen (ggf. punktierten) Notenwert haben und nicht über einen Taktstrich gehen.
 const VALS=new Set();for(const v of [1/16,1/8,1/4,1/2,1,2,4])for(const d of [1,1.5,1.75])VALS.add(+(v*d).toFixed(6));
 const barStarts=bars(model).map(b=>b.start);
 const forceDur=(e,n)=>{const d=n.dur[0]/n.dur[1];if(!VALS.has(+d.toFixed(6)))return;const end=add(n.pos,n.dur);if(barStarts.some(b=>cmp(b,n.pos)>0&&cmp(b,end)<0))return;
  const pt=L.path(e,"propertyTable","entries");pt.c=(pt.c||[]).filter(x=>L.find(x,"propertyType").v!=="kNoteSplitDurations");pt.t="L";pt.c.push({t:"N",k:"entry",f:0,c:[{t:"A",k:"propertyType",v:"kNoteSplitDurations"},{t:"A",k:"value",v:`list: {string: "${fstr(n.dur)}"}`}]})};
 // Choral-/Gesangbuchstil ohne Hälse (model.hideStems, seit 28.11.2026)
 const hideStem=e=>{if(!model.hideStems)return;const pt=L.path(e,"propertyTable","entries");pt.t="L";pt.c=(pt.c||[]).concat([{t:"N",k:"entry",f:0,c:[{t:"A",k:"propertyType",v:"kNoteHideStem"},{t:"A",k:"value",v:'string: "true"'}]}])};
 // voice events
 const vNew=[];const lyrNew=[];const slurEls=[];const seenLine=new Set();
 // Nur eine Strophe: keine Strophennummer „1.“ vor der ersten Silbe (29.11.2026)
 const lyricLines=new Set(model.notes.flatMap(n=>(n.lyrics||[]).map(l=>l.line))).size;
 // Gebunden gedruckte Note (über einen Taktstrich oder kein einfacher Notenwert): Silbe mit Haltestrich über die ganze Note
 const tiedNote=n=>{const end=add(n.pos,n.dur);return !VALS.has(+(n.dur[0]/n.dur[1]).toFixed(6))||barStarts.some(b=>cmp(b,n.pos)>0&&cmp(b,end)<0)};
 // Melodie beginnt nicht auf Schlag 1 (und kein Auftakt): sichtbare Pause davor, sonst beginnt die Dorico-Stimme
 // erst mit der ersten Note und zeigt keine Pause (29.11.2026, Magnificat 3. Advent). Format wie Doricos MusicXML-Import.
 const n0=model.notes[0];const bar0=n0?[...barStarts].reverse().find(b=>cmp(b,n0.pos)<=0)||F(0):F(0);
 const leadRest=n0&&!model.pickup&&cmp(n0.pos,bar0)>0;
 if(leadRest){const r=clone(noteFirstTpl);r.k="RestEventDefinition";r.c=r.c.filter(x=>x.k!=="pitch");setv(r,"eventID",ev());setv(r,"position",fstr(bar0));setv(r,"duration",fstr(sub(n0.pos,bar0)));
  const pt=L.path(r,"propertyTable","entries");pt.t="L";pt.c=["kRestForcePositionAndDuration","kNoteOrRestStartsVoice"].map(t=>({t:"N",k:"entry",f:0,c:[{t:"A",k:"propertyType",v:t},{t:"A",k:"value",v:"null: "}]}));vNew.push(r)}
 model.notes.forEach((n,i)=>{const e=clone(i===0&&!leadRest?noteFirstTpl:noteTpl);setv(e,"eventID",ev());setv(e,"position",fstr(n.pos));setv(e,"duration",fstr(n.dur));setv(e,"pitch",n.pitch);
  const sp=(L.path(e,"propertyTable","entries").c).find(x=>L.find(x,"propertyType").v==="kNoteSpelling");setv(sp,"value",'string: "'+n.step+'"');
  forceDur(e,n);hideStem(e);vNew.push(e);
  for(const sl of (model.slurs||[]).filter(x=>cmp(x.start,n.pos)===0)){const id=ev();const elId=slurEls.length;
   slurEls.push({t:"N",k:"SlurElementDefinition",f:0,c:[{t:"A",k:"elementID",v:String(elId)},{t:"A",k:"referencingEventIDs",v:String(id)},{t:"N",k:"propertyTable",f:0,c:[{t:"E",k:"entries",f:0}]},{t:"E",k:"subElements",f:0}]});
   vNew.push({t:"N",k:"SlurEventDefinition",f:0,c:[{t:"A",k:"eventID",v:String(id)},{t:"A",k:"position",v:fstr(sl.start)},{t:"A",k:"secondaryPosition",v:"0"},{t:"A",k:"duration",v:fstr(sub(sl.end,sl.start))},{t:"A",k:"secondaryEndOffset",v:"0"},{t:"N",k:"propertyTable",f:0,c:[{t:"E",k:"entries",f:0}]},{t:"A",k:"slurElementID",v:String(elId)}]})}
  for(const l of n.lyrics.sort((a,b)=>a.line-b.line)){const first=!seenLine.has(l.line);seenLine.add(l.line);
   const elId=lyrNew.length;const le=clone(first&&lyricLines>1?lyrElFirstTpl:lyrElTpl);const le_id=ev();
   setv(le,"elementID",elId);setv(le,"referencingEventIDs",le_id);setv(le,"text",l.text);
   setv(le,"syllableType",{single:"kWholeWord",begin:"kStart",middle:"kMiddle",end:"kEnd"}[l.syllabic]||"kWholeWord");setv(le,"lineNumber",l.line);
   const frag=L.path(le,"richText","paragraphs").c[0];const fr=L.path(frag,"fragments").c[0];setv(fr,"content",l.text);
   lyrNew.push(le);
   const le_ev=clone(lyrEvTpl);setv(le_ev,"eventID",le_id);setv(le_ev,"position",fstr(n.pos));setv(le_ev,"duration",fstr(l.span&&cmp(l.span,n.dur)>0?l.span:(["single","end"].includes(l.syllabic)&&tiedNote(n)?n.dur:F(0))));setv(le_ev,"lyricElementID",elId);vNew.push(le_ev);}
 });
 vEvents.t="L";vEvents.c=vNew;
 if(model.satb)for(const k of ["A","T","B"]){const evs=L.find(voiceBlocks[k],"events");const ns=model.satb[k]||[];
  const out=ns.map((n,i)=>{const e=clone(i===0?noteFirstTpl:noteTpl);setv(e,"eventID",ev());setv(e,"position",fstr(n.pos));setv(e,"duration",fstr(n.dur));setv(e,"pitch",n.pitch);
   const sp=(L.path(e,"propertyTable","entries").c).find(x=>L.find(x,"propertyType").v==="kNoteSpelling");setv(sp,"value",'string: "'+n.step+'"');forceDur(e,n);return e});
  if(out.length){evs.t="L";evs.c=out}else{evs.t="E";evs.f=0;delete evs.c}}
 if(lyrNew.length){lyrTab.t="L";lyrTab.c=lyrNew}else{lyrTab.t="E";lyrTab.f=0;delete lyrTab.c}
 // remove slurs/dynamics left over
 {const t=tab("DynamicGroupElementTableDefinition");t.t="E";t.f=0;delete t.c}
 {const t=tab("SlurElementTableDefinition");if(slurEls.length){t.t="L";t.f=0;t.c=slurEls}else{t.t="E";t.f=0;delete t.c}}
 // Hälse von Noten auf der Mittellinie immer nach unten (wie im Gesangbuch), nicht nach den Nachbarnoten
 {const so=L.path(root,"scoreOptions","engravingOptions","stemOptions");const a=so&&L.find(so,"allowContextualStemDirections");if(a)a.v="false"}
 setv(A(root,"idGenerators"),"event",nextEv);
 const mnl=L.find(flow,"minimumNotatedLength");if(mnl)setv(mnl,"length",fstr(model.length));
 sc.data=L.write(m);
 // scoreinfo.xml
 const si=entries.find(e=>e.name==="supplementary_data/scoreinfo/scoreinfo.xml");
 if(si){const esc=s=>String(s||"").replace(/&/g,"&amp;").replace(/</g,"&lt;");let x=si.data.toString("utf8");
  x=x.replace(/<title>[^<]*<\/title>|<title\/>/g,`<title>${esc(title)}</title>`).replace(/<composer>[^<]*<\/composer>|<composer\/>/g,`<composer>${esc(model.composer)}</composer>`).replace(/<lyricist>[^<]*<\/lyricist>|<lyricist\/>/g,`<lyricist>${esc(model.lyricist)}</lyricist>`);si.data=Buffer.from(x)}
 // drop stale preview so Finder doesn't show the template's music
 const out=entries.filter(e=>!/^supplementary_data\/preview\/.+/.test(e.name));
 return writeZip(out);
}
function pf(s){const [a,b]=String(s).split("/");return F(+a,+(b||1))}
module.exports={fillTemplate};
