// tiny XML parser -> {name, attrs, children[], text}
function parseXML(s){s=s.replace(/<\?[\s\S]*?\?>/g,"").replace(/<!--[\s\S]*?-->/g,"").replace(/<!DOCTYPE[\s\S]*?>/i,"");
 const ent=t=>t.replace(/&#x([0-9a-f]+);/gi,(_,h)=>String.fromCodePoint(parseInt(h,16))).replace(/&#(\d+);/g,(_,d)=>String.fromCodePoint(+d)).replace(/&lt;/g,"<").replace(/&gt;/g,">").replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/&amp;/g,"&");
 const root={name:"#root",attrs:{},children:[],text:""};const st=[root];const re=/<(\/?)([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)|<!\[CDATA\[([\s\S]*?)\]\]>/g;let m;
 while((m=re.exec(s))){if(m[5]!==undefined){st[st.length-1].text+=ent(m[5]);continue}if(m[6]!==undefined){st[st.length-1].text+=m[6];continue}
  if(m[1]){st.pop();continue}const a={};m[3].replace(/([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)')/g,(_,k,__,v1,v2)=>{a[k]=ent(v1??v2)});
  const el={name:m[2],attrs:a,children:[],text:""};st[st.length-1].children.push(el);if(!m[4])st.push(el);}
 return root.children[0];}
const q=(el,name)=>el&&el.children.find(c=>c.name===name);
const qa=(el,name)=>el?el.children.filter(c=>c.name===name):[];
const tx=(el,name)=>{const c=name?q(el,name):el;return c?c.text.trim():undefined};
module.exports={parseXML,q,qa,tx};
