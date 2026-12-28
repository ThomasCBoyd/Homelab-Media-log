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
  getContext(){return {drawImage(){},getImageData(){return {data:Uint8ClampedArray.from({length:1536},(_,i)=>((i>>2)%2)*220+15)}}};}
  toBlob(callback){callback(new Blob(['test'],{type:'image/jpeg'}));}
  async play(){}
  showModal(){this.open=true;}
  close(){this.open=false;this.onclose?.();}
  get all(){return this.children.flatMap(n=>[n,...n.all]);}
  querySelectorAll(){return this.all.filter(n=>['button','input'].includes(n.tag));}
}
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn){for(let i=0;i<160;i++){const v=fn();if(v)return v;await wait(25);}throw Error('Timed out waiting for scanner state');}
function fixture({authorized=true}={}){
  const body=new Node('body'),state={code:'012345678905',starts:0,stops:0,saves:0,images:0,queries:[],title:'Fantastic Four: Rise of the Silver Surfer'};
  let data={items:[],channels:[],scanCodes:{'012345678905':'Known Movie'},extra:{keep:true}};
  const el=(...a)=>new Node(...a),button=(title,cls,onclick)=>Object.assign(el('button',cls,title),{onclick});
  const document={body,createElement:el,getElementById:id=>body.all.find(n=>n.id===id),addEventListener(){},removeEventListener(){}};
  const track={stop(){state.stops++;}},stream={getTracks:()=>[track],getVideoTracks:()=>[track]};
  const window={addEventListener(){},removeEventListener(){},BarcodeDetector:class{async detect(){return state.code?[{rawValue:state.code}]:[];}}};
  const context={window,document,el,button,setTimeout,clearTimeout,AbortController,Uint8Array,confirm:()=>true,
    localStorage:{getItem:()=>authorized?'test-private-scanner-key-123':'',setItem(){}},
    fetch:async(url,options)=>{
      assert.equal(url,'/api/scan-cover');
      if(options.method!=='POST')return {ok:true,json:async()=>({ready:true,authorized})};
      assert.equal(options.headers.Authorization,'Bearer test-private-scanner-key-123');state.images++;
      return {ok:true,json:async()=>({match:{title:state.title,year:2007,kind:'movie'}})};
    },
    navigator:{mediaDevices:{getUserMedia:async()=>{state.starts++;return stream;}}},
    channelSelector:()=>({wrap:el('div'),select:el('select')}),
    readableCollectionForDiscovery:()=>data,discoveryDuplicate:()=>false,existingTitle:()=>null,
    appendDiscovery:(next,hit)=>{next.items.push(hit);return hit.id;},
    persistCollection:next=>{data=next;state.saves++;return true;},render(){},rememberPlace(){},
    ClassicMetadata:{normalize:s=>s.toLowerCase().replace(/[^a-z0-9]+/g,' ').trim(),discover:async title=>{
      state.queries.push(title);
      return [{id:title==='Known Movie'?1:2,title,kind:'movie',category:'Movie',year:title==='Known Movie'?'2020':'2007'},...(title==='Known Movie'?[]:[{id:3,title:'Rise',kind:'show',category:'TV series'}])];
    },request:async(_,args)=>({id:args.id})}
  };
  vm.runInNewContext(source+'\nopenMediaScanner();',context);
  const dialog=document.getElementById('mediaScan'),get=text=>dialog.all.find(n=>n.textContent===text);
  const hit=title=>dialog.all.find(n=>n.tag==='button'&&n.children.some(c=>c.textContent===title+' · Movie'));
  return {state,dialog,get,hit,data:()=>data,context};
}
test('one camera scans saved barcode, full cover and queues before saving',async()=>{
 const {state,dialog,get,hit,data}=fixture();
 try{
   assert.equal(state.starts,1);
   (await until(()=>hit('Known Movie'))).onclick();
   assert.ok(get('Review (1)'));
   state.code='098765432109';
   await until(()=>dialog.all.some(n=>n.textContent.includes('Barcode 098765432109 read')));
   state.code='';
   (await until(()=>hit(state.title))).onclick();
   assert.equal(state.images,1);
   assert.equal(hit('Rise'),undefined);
   get('Review (2)').onclick();
   assert.equal(state.starts,1);assert.equal(state.stops,0);assert.equal(state.saves,0);
   await get('Confirm selections').onclick();
   assert.equal(state.saves,1);assert.equal(state.stops,1);assert.equal(data().items.length,2);
   assert.equal(data().scanCodes['098765432109'],state.title);assert.equal(data().extra.keep,true);
 }finally{if(dialog.open)dialog.close();}
});
test('no frame is uploaded before private AI connection',async()=>{
 const {state,dialog,hit,get}=fixture({authorized:false});
 try{
   (await until(()=>hit('Known Movie'))).onclick();state.code='';
   await wait(1200);
   assert.equal(state.images,0);assert.equal(get('Connect AI').hidden,false);
 }finally{if(dialog.open)dialog.close();}
});
test('same stable cover is not uploaded repeatedly and unrelated matches never open the results',async()=>{
 const {state,dialog,hit,context}=fixture();
 try{
   (await until(()=>hit('Known Movie'))).onclick();state.code='';
   context.ClassicMetadata.discover=async()=>[{id:55,title:'Rise',kind:'show',category:'TV series'}];
   await until(()=>state.images===1);await wait(1000);
   assert.equal(state.images,1);assert.equal(hit('Rise'),undefined);
 }finally{if(dialog.open)dialog.close();}
});
test('vision matching handles numeral variations, subtitles and release ordering',()=>{
 const context=vm.createContext({ClassicMetadata:{normalize:s=>s.toLowerCase().replace(/[^a-z0-9]+/g,' ').trim()}});
 vm.runInContext(source,context);
 context.hits=[{title:'Rise',year:'2007'},{title:'Fantastic 4: Rise of the Silver Surfer',kind:'movie',year:'2020'},{title:'Fantastic Four: Rise of the Silver Surfer',kind:'movie',year:'2007'}];
 const matches=vm.runInContext("visionHits(hits,{title:'Fantastic Four: Rise of the Silver Surfer',kind:'movie',year:2007})",context);
 assert.equal(matches.length,2);assert.equal(matches[0].year,'2007');
});
