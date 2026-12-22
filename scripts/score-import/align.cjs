// Silben-Ausrichtung: Claude liefert je Strophe die gelesene Silbenfolge, die OMR kennt die Noten + (fehlerhafte) Silben.
// Monotone DP-Zuordnung Silbe → Note: OMR-Silben sind Anker, Noten ohne OMR-Silbe dürfen frei bleiben (Melisma).
const norm=s=>String(s||"").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g,"").replace(/[^a-z0-9]/g,"");
function lev(a,b){if(a===b)return 0;const m=a.length,n=b.length;if(!m||!n)return Math.max(m,n);let p=Array.from({length:n+1},(_,j)=>j);
 for(let i=1;i<=m;i++){const c=[i];for(let j=1;j<=n;j++)c[j]=Math.min(p[j]+1,c[j-1]+1,p[j-1]+(a[i-1]===b[j-1]?0:1));p=c}return p[n]}
function sim(a,b){a=norm(a);b=norm(b);if(!a&&!b)return 1;if(!a||!b)return 0;return 1-lev(a,b)/Math.max(a.length,b.length)}
// omr: array length N of strings ("" = keine Silbe); syl: Silben (Text inkl. evtl. "-"); returns {map: Array(N) of syl index|-1, cost}
function align(omr,syl){const N=omr.length,K=syl.length;if(K>N)return null;
 const INF=1e9;const dp=Array.from({length:N+1},()=>new Float64Array(K+1).fill(INF));const bk=Array.from({length:N+1},()=>new Int8Array(K+1));
 dp[0][0]=0;
 for(let i=0;i<N;i++)for(let j=0;j<=K;j++){const c=dp[i][j];if(c>=INF)continue;
  // Note i bleibt ohne Silbe
  const skip=c+(omr[i]?1.6:0.15);if(skip<dp[i+1][j]){dp[i+1][j]=skip;bk[i+1][j]=0}
  // Note i bekommt Silbe j
  if(j<K){const s=omr[i]?(1-sim(omr[i],syl[j]))*1.4:0.6;const v=c+s;if(v<dp[i+1][j+1]){dp[i+1][j+1]=v;bk[i+1][j+1]=1}}}
 if(dp[N][K]>=INF)return null;const map=new Array(N).fill(-1);let i=N,j=K;
 while(i>0){if(bk[i][j]===1){map[i-1]=j-1;j--}i--}
 return {map,cost:dp[N][K]/Math.max(1,K)}}
module.exports={align,sim};
