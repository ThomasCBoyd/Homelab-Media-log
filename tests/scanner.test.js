const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const source=fs.readFileSync(require('node:path').join(__dirname,'../scanner.js'),'utf8');
class Node {
  constructor(tag,cls='',text=''){Object.assign(this,{tag,cls,textContent:text,children:[],hidden:false,disabled:false,value:'',clientWidth:350,clientHeight:500,videoWidth:720,videoHeight:1280,readyState:4});this.classList={toggle(){},remove(){}};}
  append(...nodes){for(const n of nodes){n.parent=this;this.children.push(n);}}
  prepend(n){n.parent=this;this.children.unshift(n);}
  replaceChildren(...nodes){this.children=[];this.append(...nodes);}
  remove(){if(this.parent)this.parent.children=this.parent.children.filter(n=>n!==this);}
  addEventListener(){} removeEventListener(){} setAttribute(){} focus(){} scrollIntoView(){}
  getContext(){return {drawImage(){}};}
  async play(){}
  showModal(){this.open=true;}
  close(){this.open=false;this.onclose?.();}
  get all(){return this.children.flatMap(n=>[n,...n.all]);}
  querySelectorAll(){return this.all.filter(n=>['button','input'].includes(n.tag));}
}
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn){for(let i=0;i<130;i++){const v=fn();if(v)return v;await wait(25);}throw Error('Timed out waiting for scanner state');}
test('single camera identifies a saved barcode and cover and adds immediately without a queue',async()=>{
  const body=new Node('body'), state={code:'012345678905',title:'',starts:0,stops:0,saves:0,queries:[]};
  let data={items:[],channels:[],scanCodes:{'012345678905':'Known Movie'},extra:{keep:true}};
  const el=(...a)=>new Node(...a), button=(title,cls,onclick)=>Object.assign(el('button',cls,title),{onclick});
  const document={body,createElement:el,getElementById:id=>body.all.find(n=>n.id===id),addEventListener(){},removeEventListener(){}};
  const track={stop(){state.stops++;}},stream={getTracks:()=>[track],getVideoTracks:()=>[track]};
  const window={addEventListener(){},removeEventListener(){},
    BarcodeDetector:class{async detect(){return state.code?[{rawValue:state.code}]:[];}},
    Tesseract:{createWorker:async()=>({setParameters:async()=>{},terminate:async()=>{},recognize:async()=>({data:{lines:state.title?[{text:state.title,bbox:{y0:0,y1:80},confidence:98}]:[]}})})}};
  const context={window,document,el,button,setTimeout,confirm:()=>true,
    navigator:{mediaDevices:{getUserMedia:async()=>{state.starts++;return stream;}}},
    channelSelector:()=>({wrap:el('div'),select:el('select')}),
    readableCollectionForDiscovery:()=>data,discoveryDuplicate:()=>false,existingTitle:(hit,record)=>record.items.find(x=>x.id===hit.id),
    appendDiscovery:(next,hit)=>{next.items.push({...hit,owned:true});return hit.id;},
    persistCollection:next=>{data=next;state.saves++;return true;},render(){},rememberPlace(){},
    ClassicMetadata:{normalize:s=>s.toLowerCase().replace(/[^a-z0-9]+/g,' ').trim(),discover:async title=>{state.queries.push(title);return [{id:title==='Known Movie'?1:2,title:title==='X-MEM'?'Unrelated Movie':title,kind:'movie',category:'Movie'}];},request:async(_,args)=>({id:args.id})}
  };
  vm.runInNewContext(source+'\nopenMediaScanner();',context);
  const dialog=document.getElementById('mediaScan');
  const get=text=>dialog.all.find(n=>n.textContent===text);
  const hit=title=>dialog.all.find(n=>n.tag==='button'&&n.children.some(c=>c.children.some(d=>d.textContent===title)));
  try {
    assert.equal(state.starts,1);
    assert.equal(get('Cover'),undefined);assert.equal(get('Batch'),undefined);
    await until(()=>hit('Known Movie'));
    assert.equal(state.saves,0);assert.ok(!get('Review (1)'));
    await get('Add to Movies').onclick();
    assert.equal(state.saves,1);assert.equal(state.stops,0);
    get('Scan next').onclick();
    state.code='098765432109';
    await until(()=>dialog.all.some(n=>n.textContent.includes('Barcode 098765432109 read')));
    state.code='';state.title='V4';
    await wait(700);assert.equal(state.queries.includes('V4'),false);
    state.title='X-MEM';
    await until(()=>hit('X-MEN'));
    assert.equal(hit('Unrelated Movie'),undefined);
    assert.equal(state.starts,1);assert.equal(state.stops,0);assert.equal(state.saves,1);
    await get('Add to Movies').onclick();
    assert.equal(state.saves,2);assert.equal(state.stops,0);assert.equal(data.items.length,2);
    assert.equal(data.scanCodes['098765432109'],'X-MEN');assert.equal(data.extra.keep,true);
  }finally{if(dialog.open)dialog.close();}
});

test('cover OCR rejects short fragments and disc labels and normalizes hyphenated titles',()=>{
 const ctx=vm.createContext({ClassicMetadata:{normalize:s=>s.toLowerCase().replace(/[^a-z0-9]+/g,' ').trim()}});
 vm.runInContext(source,ctx);
 const line=(text,confidence,height=60,y=0)=>({text,confidence,bbox:{y0:y,y1:y+height}});
 ctx.fixture={lines:[line('V4',99,110),line('DVD VIDEO',99,100),line('X- Men',85,55),line('$2.99',90,40)]};
 const candidates=vm.runInContext('coverCandidates(fixture)',ctx);
 assert.equal(candidates.length,1);
 assert.equal(candidates[0].text,'X-Men');
 assert.equal(candidates[0].key,'xmen');
 assert.equal(vm.runInContext("coverCorrections('X-MEM')[0]",ctx),'X-MEN');
 assert.equal(vm.runInContext("exactCoverHits([{title:'X-Men'},{title:'X-Men 2'}],'X MEN').length",ctx),1);
});

test('visual recognition opens one match without OCR or barcode and learns when existing title is marked owned',async()=>{
 const V=require('../scanner-visual.js');
 const body=new Node('body'),state={starts:0,stops:0,saves:0,queries:0,opens:0},stored={};
 const pixels=new Uint8ClampedArray(8*12*4);
 for(let i=0;i<96;i++)pixels.set(i%8<4?[240,180,20,255]:[15,50,190,255],i*4);
 const el=(...a)=>{const node=new Node(...a);if(a[0]==='canvas')node.getContext=()=>({drawImage(){},getImageData:()=>({data:pixels.slice()}),putImageData(){}});return node;};
 const button=(title,cls,onclick)=>Object.assign(el('button',cls,title),{onclick});
 const document={body,createElement:el,getElementById:id=>body.all.find(n=>n.id===id),addEventListener(){},removeEventListener(){}};
 const track={stop(){state.stops++;}},stream={getTracks:()=>[track],getVideoTracks:()=>[track]};
 let data={items:[{id:'old',type:'movie',title:'Artwork Fixture'}],channels:[],collectionChildren:[],movieDetails:{old:{tmdbId:42,year:'2020',poster:'/cover.jpg'}}};
 const window={addEventListener(){},removeEventListener(){},
   TVLandVisual:{...V,loadImage:async()=>({width:400,height:600})},localStorage:{getItem:k=>stored[k]||null,setItem:(k,v)=>stored[k]=v},
   BarcodeDetector:class{async detect(){return [];}},
   Tesseract:{createWorker:async()=>({setParameters:async()=>{},terminate:async()=>{},recognize:async()=>({data:{lines:[]}})})}};
 const ctx={window,document,el,button,setTimeout,confirm:()=>true,
   navigator:{mediaDevices:{getUserMedia:async()=>{state.starts++;return stream;}}},
   channelSelector:()=>({wrap:el('div'),select:el('select')}),
   readableCollectionForDiscovery:()=>data,discoveryDuplicate:()=>true,existingTitle:(_,record)=>record.items[0],
   persistCollection:next=>{data=next;state.saves++;return true;},render(){},rememberPlace(){},openMovie(item){assert.equal(item.id,'old');state.opens++;},
   ClassicMetadata:{normalize:s=>s.toLowerCase().replace(/[^a-z0-9]+/g,' ').trim(),discover:async()=>{state.queries++;return [];}}};
 vm.runInNewContext(source+'\nopenMediaScanner();',ctx);
 const dialog=document.getElementById('mediaScan'),get=text=>dialog.all.find(n=>n.textContent===text);
 try{
   await until(()=>get('Cover recognized'));
   assert.equal(state.queries,0);assert.equal(state.saves,0);
   const result=dialog.all.find(n=>n.tag==='button'&&n.children.some(c=>c.children.some(d=>d.textContent==='Artwork Fixture')));
   assert.ok(result);assert.equal(JSON.parse(stored['tv-land-visual-v1']).learned.length,0);
   await get('Mark as Owned').onclick();
   assert.equal(state.saves,1);assert.equal(state.starts,1);assert.equal(state.stops,0);assert.equal(data.items[0].owned,true);
   assert.equal(JSON.parse(stored['tv-land-visual-v1']).learned[0].hit.id,42);
   assert.equal(get('Already owned').disabled,true);
   dialog.all.find(n=>n.tag==='button'&&n.cls.includes('scanner-match-title')).onclick();
   assert.equal(state.opens,1);assert.equal(state.saves,1);assert.equal(state.stops,1);
 }finally{if(dialog.open)dialog.close();}
});


test('connected AI verifies full title against TMDB without running OCR and requires confirmation',async()=>{
 const body=new Node('body'),state={uploads:0,ocr:0,saves:0};
 const pixels=new Uint8ClampedArray(16*24*4);
 for(let i=0;i<384;i++)pixels.set(i%16<8?[230,180,20,255]:[20,30,60,255],i*4);
 const el=(...a)=>{const node=new Node(...a);if(a[0]==='canvas'){node.getContext=()=>({drawImage(){},getImageData:()=>({data:pixels})});node.toBlob=fn=>fn(new Blob(['fake jpg'],{type:'image/jpeg'}));}return node;};
 const button=(title,cls,onclick)=>Object.assign(el('button',cls,title),{onclick});
 const document={body,createElement:el,getElementById:id=>body.all.find(n=>n.id===id),addEventListener(){},removeEventListener(){}};
 const track={stop(){}},stream={getTracks:()=>[track],getVideoTracks:()=>[track]};
 const key='fake-private-test-key-only-12345';
 const window={addEventListener(){},removeEventListener(){},localStorage:{getItem:k=>k==='tvland-vision-access-v1'?key:null},
 BarcodeDetector:class{async detect(){return [];}},Tesseract:{createWorker:async()=>{state.ocr++;throw Error('must not start');}},
 fetch:async(url,opts)=>{assert.equal(opts.headers.Authorization,'Bearer '+key);if(opts.method==='POST'){state.uploads++;return {ok:true,json:async()=>({match:{title:'Fantastic Four: Rise of the Silver Surfer',kind:'movie',year:2007}})};}return {ok:true,json:async()=>({ready:true,authorized:true})};}};
 const data={items:[],channels:[]},title='Fantastic Four: Rise of the Silver Surfer';
 const context={window,document,el,button,setTimeout,clearTimeout,AbortController,confirm:()=>true,navigator:{mediaDevices:{getUserMedia:async()=>stream}},channelSelector:()=>({wrap:el('div'),select:el('select')}),readableCollectionForDiscovery:()=>data,persistCollection:()=>{state.saves++;return true;},ClassicMetadata:{normalize:s=>s.toLowerCase().replace(/[^a-z0-9]+/g,' ').trim(),discover:async q=>{assert.equal(q,title);return [{id:1,title:'RISE',kind:'show'},{id:2,title,kind:'movie',year:'2007',category:'Movie'}]}}};
 vm.runInNewContext(source+'\nopenMediaScanner();',context);
 const dlg=document.getElementById('mediaScan');
 try{await until(()=>dlg.all.some(n=>n.textContent==='Cover recognized'));assert.equal(state.uploads,1);assert.equal(state.ocr,0);assert.equal(state.saves,0);assert.ok(dlg.all.some(n=>n.textContent===title));assert.ok(!dlg.all.some(n=>n.textContent==='RISE'));}
 finally{dlg.close();}
});

test('AI automatically performs a single deeper retry after an inconclusive fast reading',async()=>{
 const body=new Node('body'),state={uploads:0,ocr:0,saves:0};
 const pixels=new Uint8ClampedArray(16*24*4);
 for(let i=0;i<384;i++)pixels.set(i%16<8?[230,180,20,255]:[20,30,60,255],i*4);
 const el=(...a)=>{const node=new Node(...a);if(a[0]==='canvas'){node.getContext=()=>({drawImage(){},getImageData:()=>({data:pixels})});node.toBlob=fn=>fn(new Blob(['fake jpg'],{type:'image/jpeg'}));}return node;};
 const button=(title,cls,onclick)=>Object.assign(el('button',cls,title),{onclick});
 const document={body,createElement:el,getElementById:id=>body.all.find(n=>n.id===id),addEventListener(){},removeEventListener(){}};
 const track={stop(){}},stream={getTracks:()=>[track],getVideoTracks:()=>[track]};
 const key='fake-private-test-key-only-12345';
 const window={addEventListener(){},removeEventListener(){},localStorage:{getItem:k=>k==='tvland-vision-access-v1'?key:null},
 BarcodeDetector:class{async detect(){return [];}},Tesseract:{createWorker:async()=>{state.ocr++;throw Error('must not start');}},
 fetch:async(url,opts)=>{assert.equal(opts.headers.Authorization,'Bearer '+key);if(opts.method==='POST'){state.uploads++;assert.equal(url.includes('?retry=1'),state.uploads===2);return {ok:true,json:async()=>({match:state.uploads===1?null:{title:'Fantastic Four: Rise of the Silver Surfer',kind:'movie',year:2007}})};}return {ok:true,json:async()=>({ready:true,authorized:true})};}};
 const data={items:[],channels:[]},title='Fantastic Four: Rise of the Silver Surfer';
 const context={window,document,el,button,setTimeout,clearTimeout,AbortController,confirm:()=>true,navigator:{mediaDevices:{getUserMedia:async()=>stream}},channelSelector:()=>({wrap:el('div'),select:el('select')}),readableCollectionForDiscovery:()=>data,persistCollection:()=>{state.saves++;return true;},ClassicMetadata:{normalize:s=>s.toLowerCase().replace(/[^a-z0-9]+/g,' ').trim(),discover:async q=>{assert.equal(q,title);return [{id:1,title:'RISE',kind:'show'},{id:2,title,kind:'movie',year:'2007',category:'Movie'}]}}};
 vm.runInNewContext(source+'\nopenMediaScanner();',context);
 const dlg=document.getElementById('mediaScan');
 try{await until(()=>dlg.all.some(n=>n.textContent==='Cover recognized'));assert.equal(state.uploads,2);assert.equal(state.ocr,0);assert.equal(state.saves,0);assert.ok(dlg.all.some(n=>n.textContent===title));assert.ok(!dlg.all.some(n=>n.textContent==='RISE'));}
 finally{dlg.close();}
});

test('AI title verification accepts omitted articles but never unrelated fragment results',()=>{
 const ctx=vm.createContext({ClassicMetadata:{normalize:s=>s.toLowerCase().replace(/[^a-z0-9]+/g,' ').trim()}});vm.runInContext(source,ctx);
 ctx.hits=[{title:'The Lord of the Rings: The Fellowship of the Ring',year:'2001',kind:'movie'},{title:'E-Ring',year:'2005',kind:'show'}];
 ctx.match={title:'Lord of the Rings: Fellowship of the Ring',year:2002,kind:'movie'};
 assert.equal(vm.runInContext('verifiedVisionHits(hits,match).length',ctx),1);
 ctx.match={title:'RING',year:null,kind:'unknown'};
 assert.equal(vm.runInContext('verifiedVisionHits(hits,match).length',ctx),0);
});

 test('fast local title requires exact kind and year, but a known UPC can use unique exact title',()=>{
 const ctx=vm.createContext({ClassicMetadata:{normalize:s=>s.toLowerCase().replace(/[^a-z0-9]+/g,' ').trim()}});vm.runInContext(source,ctx);
 ctx.hits=[{id:1,title:'The Thing',year:'1982',kind:'movie'},{id:2,title:'The Thing',year:'2011',kind:'movie'}];
 ctx.match={title:'The Thing',year:1982,kind:'movie'};
 assert.equal(vm.runInContext('localScannerHit(hits,match)[0].id',ctx),1);
 ctx.match.year=1983;assert.equal(vm.runInContext('localScannerHit(hits,match).length',ctx),0);
 ctx.match.year=null;assert.equal(vm.runInContext('localScannerHit(hits,match,true).length',ctx),0);
 assert.equal(vm.runInContext("barcodeTitle({title:'The Lord of the Rings (Widescreen Edition) DVD',category:'Movies'})",ctx),'The Lord of the Rings');
 assert.equal(vm.runInContext("barcodeTitle({title:'Ring light',category:'Electronics'})",ctx),'');
});

test('unknown barcode lookup verifies full product title without waiting for an AI upload',async()=>{
 const body=new Node('body'),state={uploads:0,lookups:0,searches:0};
 const el=(...a)=>{const n=new Node(...a);if(a[0]==='canvas')n.getContext=()=>({drawImage(){},getImageData:()=>({data:new Uint8ClampedArray(16*24*4)})});return n;},button=(title,cls,onclick)=>Object.assign(el('button',cls,title),{onclick});
 const document={body,createElement:el,getElementById:id=>body.all.find(n=>n.id===id),addEventListener(){},removeEventListener(){}};
 const track={stop(){}},stream={getTracks:()=>[track],getVideoTracks:()=>[track]};
 const title='The Lord of the Rings: The Fellowship of the Ring';
 const key='fake-private-test-key-only-12345';
 const window={addEventListener(){},removeEventListener(){},localStorage:{getItem:()=>key},
 BarcodeDetector:class{async detect(){return [{rawValue:'794043554223'}];}},
 fetch:async(url,opts)=>{
  if(opts.method==='POST'){state.uploads++;throw Error('not needed');}
  if(url.includes('?upc=')){state.lookups++;return {ok:true,json:async()=>({items:[{title:title+' (Widescreen Edition) DVD',category:'Movies'}]})};}
  return {ok:true,json:async()=>({ready:true,authorized:true})};
 }};
 const context={window,document,el,button,setTimeout,clearTimeout,AbortController,confirm:()=>true,navigator:{mediaDevices:{getUserMedia:async()=>stream}},channelSelector:()=>({wrap:el('div'),select:el('select')}),readableCollectionForDiscovery:()=>({items:[],channels:[]}),ClassicMetadata:{normalize:s=>s.toLowerCase().replace(/[^a-z0-9]+/g,' ').trim(),discover:async q=>{state.searches++;assert.equal(q,title);return [{id:1,title,kind:'movie',year:'2001',category:'Movie'}];}}};
 vm.runInNewContext(source+'\nopenMediaScanner();',context);
 const dlg=document.getElementById('mediaScan');
 try{await until(()=>dlg.all.some(n=>n.textContent==='Barcode recognized'));assert.equal(state.lookups,1);assert.equal(state.searches,1);assert.equal(state.uploads,0);}
 finally{dlg.close();}
});

test('unknown series detail is previewed without saving, then Add opens full series page',async()=>{
 const body=new Node('body'),state={saves:0,opens:0,starts:0,stops:0};
 let data={items:[],channels:[],scanCodes:{'012345678905':'Known Series'}};
 const el=(...a)=>new Node(...a),button=(title,cls,onclick)=>Object.assign(el('button',cls,title),{onclick});
 const document={body,createElement:el,getElementById:id=>body.all.find(n=>n.id===id),addEventListener(){},removeEventListener(){}};
 const track={stop(){state.stops++;}},stream={getTracks:()=>[track],getVideoTracks:()=>[track]};
 const window={addEventListener(){},removeEventListener(){},BarcodeDetector:class{async detect(){return [{rawValue:'012345678905'}];}},Tesseract:{createWorker:async()=>({setParameters:async()=>{},terminate:async()=>{},recognize:async()=>({data:{lines:[]}})})}};
 const context={window,document,el,button,setTimeout,confirm:()=>true,
 navigator:{mediaDevices:{getUserMedia:async()=>{state.starts++;return stream;}}},
 readableCollectionForDiscovery:()=>data,existingTitle:(hit,record)=>record.items.find(x=>x.id===hit.id),
 appendDiscovery:(next,hit,info,channel,owned)=>{next.items.push({...hit,owned,channel});return hit.id;},
 persistCollection:next=>{data=next;state.saves++;return true;},render(){},rememberPlace(){},openShow(item){assert.equal(item.id,3);state.opens++;},
 ClassicMetadata:{normalize:s=>s.toLowerCase().replace(/[^a-z0-9]+/g,' ').trim(),discover:async()=>[{id:3,title:'Known Series',kind:'show',category:'TV series'}],request:async(path,{id})=>{assert.equal(path,'/tv/details');return {id,backdrop_path:'/series.jpg',status:'Ended',number_of_episodes:12,seasons:[{season_number:1,name:'Season 1',episode_count:12}]};},fields:()=>({description:'Series overview',year:'2008',genres:'Animation',poster:'https://image.tmdb.org/t/p/w500/series.jpg'})}};
 vm.runInNewContext(source+'\nopenMediaScanner();',context);
 const dlg=document.getElementById('mediaScan'),get=text=>dlg.all.find(n=>n.textContent===text);
 try{
   await until(()=>get('Add to TV Shows'));
   const card=dlg.all.find(n=>n.tag==='button'&&n.cls.includes('scanner-match-title'));
   await card.onclick();assert.equal(state.saves,0);assert.ok(get('Series overview'));assert.ok(get('2008 · Animation · Ended'));assert.ok(get('TV SERIES'));assert.ok(get('Owned —'));assert.ok(get('12 episodes'));assert.ok(get('My Collection'));assert.ok(get('0/12'));assert.ok(get('Episodes Owned'));assert.ok(dlg.all.some(n=>n.cls==='scanner-detail-art'&&n.src.endsWith('/series.jpg')));assert.ok(dlg.all.some(n=>n.cls==='scanner-detail-poster'));
   get('‹ Back to scan').onclick();assert.equal(state.saves,0);assert.equal(state.starts,1);
   await dlg.all.find(n=>n.tag==='button'&&n.cls.includes('scanner-match-title')).onclick();
   await dlg.all.find(n=>n.tag==='button'&&n.textContent==='Add to TV Shows'&&n.parent.cls==='scanner-detail-hero').onclick();
   assert.equal(state.saves,1);assert.equal(state.opens,1);assert.equal(state.stops,1);assert.equal(data.items[0].owned,true);
 }finally{if(dlg.open)dlg.close();}
});

test('unknown movie detail uses cinematic layout and Add opens full movie page',async()=>{
 const body=new Node('body'),state={saves:0,opens:0,starts:0,stops:0};
 let data={items:[],channels:[],scanCodes:{'012345678905':'Known Movie'}};
 const el=(...a)=>new Node(...a),button=(title,cls,onclick)=>Object.assign(el('button',cls,title),{onclick});
 const document={body,createElement:el,getElementById:id=>body.all.find(n=>n.id===id),addEventListener(){},removeEventListener(){}};
 const track={stop(){state.stops++;}},stream={getTracks:()=>[track],getVideoTracks:()=>[track]};
 const window={addEventListener(){},removeEventListener(){},BarcodeDetector:class{async detect(){return [{rawValue:'012345678905'}];}},Tesseract:{createWorker:async()=>({setParameters:async()=>{},terminate:async()=>{},recognize:async()=>({data:{lines:[]}})})}};
 const context={window,document,el,button,setTimeout,confirm:()=>true,
 navigator:{mediaDevices:{getUserMedia:async()=>{state.starts++;return stream;}}},
 readableCollectionForDiscovery:()=>data,existingTitle:(hit,record)=>record.items.find(x=>x.id===hit.id),
 appendDiscovery:(next,hit,info,channel,owned)=>{next.items.push({...hit,owned,channel});return hit.id;},
 persistCollection:next=>{data=next;state.saves++;return true;},render(){},rememberPlace(){},openMovie(item){assert.equal(item.id,3);state.opens++;},
 ClassicMetadata:{normalize:s=>s.toLowerCase().replace(/[^a-z0-9]+/g,' ').trim(),discover:async()=>[{id:3,title:'Known Movie',kind:'movie',category:'Movie'}],request:async(path,{id})=>{assert.equal(path,'/movie/details');return {id,backdrop_path:'/movie.jpg'};},fields:()=>({description:'Movie overview',year:'2005',genres:'Comedy, Romance',runtime:'118 minutes',poster:'https://image.tmdb.org/t/p/w500/movie.jpg'})}};
 vm.runInNewContext(source+'\nopenMediaScanner();',context);
 const dlg=document.getElementById('mediaScan'),get=text=>dlg.all.find(n=>n.textContent===text);
 try{
   await until(()=>get('Add to Movies'));
   const card=dlg.all.find(n=>n.tag==='button'&&n.cls.includes('scanner-match-title'));
   await card.onclick();assert.equal(state.saves,0);assert.ok(get('Movie overview'));assert.ok(get('2005 · Comedy, Romance · 118 minutes'));assert.ok(get('MOVIE'));assert.ok(get('Owned —'));assert.ok(!get('Seasons & Episodes'));assert.ok(get('My Collection'));assert.equal(dlg.all.filter(n=>n.cls==='scanner-detail-track').length,4);assert.ok(dlg.all.some(n=>n.cls==='scanner-detail-art'&&n.src.endsWith('/movie.jpg')));assert.ok(dlg.all.some(n=>n.cls==='scanner-detail-poster'));
   get('‹ Back to scan').onclick();assert.equal(state.saves,0);assert.equal(state.starts,1);
   await dlg.all.find(n=>n.tag==='button'&&n.cls.includes('scanner-match-title')).onclick();
   await dlg.all.find(n=>n.tag==='button'&&n.textContent==='Add to Movies'&&n.parent.cls==='scanner-detail-hero').onclick();
   assert.equal(state.saves,1);assert.equal(state.opens,1);assert.equal(state.stops,1);assert.equal(data.items[0].owned,true);
 }finally{if(dlg.open)dlg.close();}
});
