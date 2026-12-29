/* Local artwork recognition. Compact fingerprints, never camera photos. */
(function(root){
'use strict';
const W=8,H=12,N=W*H,KEY='tv-land-visual-v1',MAX=1200;
const identity=hit=>hit.kind+':'+Number(hit.id);
function signature(pixels){
 if(!pixels||pixels.length!==N*4)return null;
 const l=[],values=[];let sum=0,sq=0;
 for(let i=0;i<N;i++){
  const r=pixels[4*i],g=pixels[4*i+1],b=pixels[4*i+2],y=.299*r+.587*g+.114*b;
  l.push(y);sum+=y;sq+=y*y;
  values.push(Math.round(r-y),Math.round(b-y));
 }
 const mean=sum/N,contrast=Math.sqrt(Math.max(0,sq/N-mean*mean));
 if(contrast<15)return null;
 for(let i=0;i<N;i++)values.push(Math.round(50*(l[i]-mean)/contrast));
 return values;
}
const valid=v=>Array.isArray(v)&&v.length===3*N&&v.every(x=>Number.isFinite(x)&&Math.abs(x)<=512);
function distance(a,b){
 if(!a||!b||a.length!==3*N||b.length!==3*N)return Infinity;
 let color=0,light=0;
 for(let i=0;i<2*N;i++)color+=Math.abs(a[i]-b[i]);
 for(let i=2*N;i<3*N;i++)light+=Math.abs(a[i]-b[i]);
 return .45*color/(2*N)+.55*light/N;
}
function fingerprints(image,createCanvas,crops=[0,.045,.09]){
 const width=image.videoWidth||image.naturalWidth||image.width,height=image.videoHeight||image.naturalHeight||image.height;
 if(!width||!height)return [];
 try{
  const canvas=createCanvas();canvas.width=W;canvas.height=H;
  const ctx=canvas.getContext('2d',{willReadFrequently:true});if(!ctx?.getImageData)return [];
  return crops.map(c=>{
   ctx.drawImage(image,width*c,height*c,width*(1-2*c),height*(1-2*c),0,0,W,H);
   return signature(ctx.getImageData(0,0,W,H).data);
  }).filter(Boolean);
 }catch{return [];}
}
function closest(frames,refs){
 let best=Infinity;for(const a of frames)for(const b of refs)best=Math.min(best,distance(a,b));return best;
}
function rank(frames,records){
 const best=new Map();
 for(const entry of records){
  const key=identity(entry.hit),score=closest(frames,entry.frames);
  if(!best.has(key)||best.get(key).score>score)best.set(key,{hit:entry.hit,score,learned:entry.learned});
 }
 return [...best.values()].sort((a,b)=>a.score-b.score);
}
function confident(ranked){
 const first=ranked[0],second=ranked[1];
 // Exact-layout similarity only; different artwork must be learned separately.
 return first&&first.score<=(first.learned?10:8)&&(!second||second.score-first.score>=7)?first:null;
}
function posterURL(value){
 if(typeof value!=='string')return '';
 if(value.startsWith('/'))value='https://image.tmdb.org/t/p/w185'+value;
 try{
  const url=new URL(value);
  if(url.origin!=='https://image.tmdb.org'||!/^\/t\/p\/[a-z0-9_]+\/[^/]+$/i.test(url.pathname))return '';
  url.pathname=url.pathname.replace(/^\/t\/p\/[^/]+\//,'/t/p/w185/');url.search='';return url.href;
 }catch{return '';}
}
function variants(...sources){
 const out=new Set();
 for(const source of sources.flat(Infinity)){
  const url=posterURL(typeof source==='string'?source:source?.file_path||source?.poster_path||source?.poster);
  if(url)out.add(url);
 }
 return [...out];
}
function catalog(data,posters={}){
 if(!data)return [];
 posters=posters&&typeof posters==='object'?posters:{};
 const items=data.items||[],movies=new Set(items.filter(x=>x.type==='movie').map(x=>String(x.id)));
 const records=[...items.filter(x=>['show','movie'].includes(x.type)),...(data.collectionChildren||[]).filter(x=>movies.has(String(x.parentId))).map(x=>({...x,type:'movie'}))];
 return records.flatMap(item=>{
  const kind=item.type==='show'?'show':'movie',d=(kind==='show'?data.showDetails:data.movieDetails)?.[String(item.id)]||{};
  const id=Number(d.tmdbId||d.tmdb?.id||d.metadataLookup?.id||item.tmdbId);
  if(!Number.isSafeInteger(id)||id<=0)return [];
  const title=d.tmdb?.title||d.tmdb?.name||item.title,year=String(d.year||d.tmdb?.release_date||d.tmdb?.firstAirDate||'').slice(0,4);
  if(!title)return [];
  const urls=variants(posters[String(item.id)],d.poster,item.poster,d.tmdb?.poster,d.tmdb?.poster_path,d.tmdb?.images?.posters,d.images?.posters,
    (Array.isArray(d.tmdb?.seasons)?d.tmdb.seasons.map(s=>s.poster||s.poster_path):[]));
  return [{hit:{id,kind,title,year,category:(kind==='show'?'TV series':'Movie')+(year?' · '+year:''),poster:urls[0]||''},urls}];
 });
}
function create({storage,createCanvas,loadImage}){
 let cache={},learned=[];
 try{const saved=JSON.parse(storage?.getItem(KEY)||'{}');cache=saved.cache&&typeof saved.cache==='object'&&!Array.isArray(saved.cache)?saved.cache:{};learned=(Array.isArray(saved.learned)?saved.learned:[]).filter(e=>e?.hit?.id&&e.frames?.length&&e.frames.every(valid)).slice(-MAX);}catch{}
 const records=[...learned],seen=new Set(),inflight=new Map();let disposed=false,dirty=false;
 function save(){
  if(!dirty)return;dirty=false;
  try{storage?.setItem(KEY,JSON.stringify({cache:Object.fromEntries(Object.entries(cache).slice(-MAX)),learned:learned.slice(-MAX)}));}catch{}
 }
 async function add(hit,url){
  url=posterURL(url);const key=identity(hit)+'|'+url;
  if(!url||seen.has(key)||disposed)return;
  seen.add(key);
  let frames=cache[url];
  if(!Array.isArray(frames)||!frames.length||!frames.every(valid)){
   if(!inflight.has(url))inflight.set(url,(async()=>{
    try{const image=await loadImage(url);const result=fingerprints(image,createCanvas);if(result.length){cache[url]=result;dirty=true;}return result;}
    catch{return [];}
   })().finally(()=>inflight.delete(url)));
   frames=await inflight.get(url);
  }
  if(frames.length&&!disposed)records.push({hit,frames});
 }
 async function preload(entries,{cachedOnly=false}={}){
  const jobs=entries.flatMap(e=>e.urls.map(url=>({hit:e.hit,url})));
  // Rebuild cached references immediately before scheduling any network work.
  const uncached=[];
  for(const job of jobs){if(Array.isArray(cache[posterURL(job.url)])&&cache[posterURL(job.url)].length&&cache[posterURL(job.url)].every(valid))add(job.hit,job.url);else uncached.push(job);}
  if(cachedOnly){save();return;}
  let at=0;
  await Promise.all(Array.from({length:4},async()=>{while(!disposed&&at<uncached.length){const job=uncached[at++];await add(job.hit,job.url);}}));save();
 }
 function learn(hit,frames){
  if(!hit?.id||!frames?.length||!frames.every(valid))return;
  if(learned.some(e=>identity(e.hit)===identity(hit)&&closest(e.frames,frames)<3))return;
  // Never retain arbitrary metadata, camera pixels, or private notes.
  const {id,kind,title,year,category,poster}=hit;
  const entry={hit:{id,kind,title,year,category,poster},frames,learned:true};
  learned.push(entry);records.push(entry);dirty=true;save();
 }
 return {add,preload,learn,match:frames=>confident(rank(frames,records)),close(){disposed=true;save();}};
}
function loadImage(url){
 return new Promise((resolve,reject)=>{
  const image=new Image();let timer=setTimeout(()=>{image.onload=image.onerror=null;reject(Error('Image timeout'));},3500);
  image.crossOrigin='anonymous';image.onload=()=>{clearTimeout(timer);resolve(image);};image.onerror=()=>{clearTimeout(timer);reject(Error('Image unavailable'));};image.src=url;
 });
}
const api={signature,distance,fingerprints,rank,confident,closest,posterURL,variants,catalog,create,loadImage};
root.TVLandVisual=api;if(typeof module!=='undefined')module.exports=api;
})(typeof window==='undefined'?globalThis:window);
