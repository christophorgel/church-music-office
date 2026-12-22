// minimal ZIP read/write (store + deflate), no deps
const zlib=require("zlib");
const crcT=(()=>{const t=new Int32Array(256);for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=c&1?0xEDB88320^(c>>>1):c>>>1;t[n]=c}return t})();
const crc32=b=>{let c=-1;for(let i=0;i<b.length;i++)c=crcT[(c^b[i])&255]^(c>>>8);return (c^-1)>>>0};
function readZip(buf){let e=buf.length-22;while(buf.readUInt32LE(e)!==0x06054b50)e--;
 const n=buf.readUInt16LE(e+10);let p=buf.readUInt32LE(e+16);const out=[];
 for(let i=0;i<n;i++){const method=buf.readUInt16LE(p+10),csize=buf.readUInt32LE(p+20),fl=buf.readUInt16LE(p+28),xl=buf.readUInt16LE(p+30),cl=buf.readUInt16LE(p+32),lo=buf.readUInt32LE(p+42);
  const name=buf.slice(p+46,p+46+fl).toString("utf8");p+=46+fl+xl+cl;
  const lfl=buf.readUInt16LE(lo+26),lxl=buf.readUInt16LE(lo+28);const raw=buf.slice(lo+30+lfl+lxl,lo+30+lfl+lxl+csize);
  out.push({name,data:method===8?zlib.inflateRawSync(raw):raw});}
 return out;}
function writeZip(entries){const parts=[],cent=[];let off=0;const dt=new Date();
 const dosT=(dt.getHours()<<11)|(dt.getMinutes()<<5)|(dt.getSeconds()>>1),dosD=((dt.getFullYear()-1980)<<9)|((dt.getMonth()+1)<<5)|dt.getDate();
 for(const en of entries){const nm=Buffer.from(en.name,"utf8");const isDir=en.name.endsWith("/");const data=isDir?Buffer.alloc(0):en.data;
  const comp=isDir?data:zlib.deflateRawSync(data,{level:6});const method=isDir?0:8;const crc=crc32(data);
  const lh=Buffer.alloc(30);lh.writeUInt32LE(0x04034b50,0);lh.writeUInt16LE(20,4);lh.writeUInt16LE(0x800,6);lh.writeUInt16LE(method,8);lh.writeUInt16LE(dosT,10);lh.writeUInt16LE(dosD,12);
  lh.writeUInt32LE(crc,14);lh.writeUInt32LE(comp.length,18);lh.writeUInt32LE(data.length,22);lh.writeUInt16LE(nm.length,26);lh.writeUInt16LE(0,28);
  parts.push(lh,nm,comp);
  const ch=Buffer.alloc(46);ch.writeUInt32LE(0x02014b50,0);ch.writeUInt16LE(20,4);ch.writeUInt16LE(20,6);ch.writeUInt16LE(0x800,8);ch.writeUInt16LE(method,10);ch.writeUInt16LE(dosT,12);ch.writeUInt16LE(dosD,14);
  ch.writeUInt32LE(crc,16);ch.writeUInt32LE(comp.length,20);ch.writeUInt32LE(data.length,24);ch.writeUInt16LE(nm.length,28);ch.writeUInt32LE(isDir?0x10:0,38);ch.writeUInt32LE(off,42);
  cent.push(ch,nm);off+=30+nm.length+comp.length;}
 const cd=Buffer.concat(cent);const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);end.writeUInt32LE(cd.length,12);end.writeUInt32LE(off,16);
 return Buffer.concat([...parts,cd,end]);}
module.exports={readZip,writeZip};
