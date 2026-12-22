// Teil von Score Import (api/score-import-lib.php). Ohne Abhängigkeiten.
// Dorico .dtn reader/writer
// Layout: u32 4, u32 1, keyTable(u32 n + n cstrings), valueTable(same), u32 nodeCount, preorder node tree.
// Node: tag byte (low 2 bits: 0 attr,1 empty,2 object,3 array; upper bits 'hi' preserved), varint key,
//  attr: varint valueIdx; empty: varint flag; object/array: varint flag, varint n, n varint preorder indices, n children.
const fs=require("fs");
function read(d){let p=0;
 const u32=()=>{const v=d.readUInt32LE(p);p+=4;return v};
 const hdr=[u32(),u32()];
 const tab=()=>{const n=u32();const a=[];for(let i=0;i<n;i++){const e=d.indexOf(0,p);a.push(d.slice(p,e).toString("utf8"));p=e+1}return a};
 const keys=tab(),vals=tab();const nodeCountHdr=u32();
 const vi=()=>{let v=0,s=0,b;do{b=d[p++];v+=(b&0x7f)*2**s;s+=7}while(b&0x80);return v};
 let idx=0;const his={};
 function node(){const tb=d[p++];const t=tb&3,hi=tb>>2;his[hi]=(his[hi]||0)+1;idx++;
  if(t==0)return {t:'A',hi,k:keys[vi()],v:vals[vi()]};
  if(t==1){const k=keys[vi()];return {t:'E',hi,k,f:vi()}}
  const k=keys[vi()],f=vi(),n=vi();const ix=[];for(let i=0;i<n;i++)ix.push(vi());const c=[];
  for(let i=0;i<n;i++){const ci=idx;c.push(node());if(ci!==ix[i])throw new Error("idx mismatch "+ci+" vs "+ix[i]+" at "+p)}
  return {t:t==2?'N':'L',hi,k,f,c};}
 const root=node();if(p!==d.length)throw new Error("trailing "+p+"/"+d.length);
 if(idx!==nodeCountHdr)throw new Error("nodecount "+idx+" vs "+nodeCountHdr);
 return {hdr,keys,vals,root,nodeCount:idx,his};}
function write(m){
 const keys=[],vals=[];const km=new Map(),vm=new Map();
 const K=k=>{if(!km.has(k)){km.set(k,keys.length);keys.push(k)}return km.get(k)};
 const V=v=>{if(!vm.has(v)){vm.set(v,vals.length);vals.push(v)}return vm.get(v)};
 V("");
 const vb=v=>{const a=[];do{let b=v%128;v=Math.floor(v/128);if(v)b|=0x80;a.push(b)}while(v);return a};
 const sz=new Map();const size=n=>{if(sz.has(n))return sz.get(n);const s=n.c?1+n.c.reduce((s,c)=>s+size(c),0):1;sz.set(n,s);return s};
 let idx=0;const body=[];const T={A:0,E:1,N:2,L:3};
 const H=m.root.hi??0x11;// obere Tag-Bits sind je Datei konstant: alle Knoten (auch aus anderen Dateien geklonte) bekommen die der Wurzel
 function w(n){idx++;const tb=(H<<2)|T[n.t];
  if(n.t=='A'){body.push(tb,...vb(K(n.k)),...vb(V(n.v)));return}
  if(n.t=='E'){body.push(tb,...vb(K(n.k)),...vb(n.f||0));return}
  body.push(tb,...vb(K(n.k)),...vb(n.f||0),...vb(n.c.length));
  let ci=idx;for(const c of n.c){body.push(...vb(ci));ci+=size(c)}
  for(const c of n.c)w(c);}
 w(m.root);
 const tabBuf=a=>{const n=Buffer.alloc(4);n.writeUInt32LE(a.length);return Buffer.concat([n,...a.map(s=>Buffer.from(s+"\0","utf8"))])};
 const h=Buffer.alloc(12);h.writeUInt32LE(m.hdr[0],0);h.writeUInt32LE(m.hdr[1],4);h.writeUInt32LE(idx,8);
 return Buffer.concat([h.slice(0,8),tabBuf(keys),tabBuf(vals),h.slice(8),Buffer.from(body)]);}
// helpers
const find=(n,k)=>n.c&&n.c.find(c=>c.k===k);
const path=(n,...ks)=>ks.reduce((a,k)=>a&&find(a,k),n);
module.exports={read,write,find,path};
