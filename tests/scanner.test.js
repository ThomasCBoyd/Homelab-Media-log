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
test('single camera automatically identifies a saved barcode and then a cover and reviews before saving',async()=>{
  const body=new Node('body'), state={code:'012345678905',title:'',starts:0,stops:0,saves:0};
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
    readableCollectionForDiscovery:()=>data,discoveryDuplicate:()=>false,existingTitle:()=>null,
    appendDiscovery:(next,hit)=>{next.items.push(hit);return hit.id;},
    persistCollection:next=>{data=next;state.saves++;return true;},render(){},rememberPlace(){},
    ClassicMetadata:{normalize:s=>s.toLowerCase(),discover:async title=>[{id:title==='Known Movie'?1:2,title,kind:'movie',category:'Movie'}],request:async(_,args)=>({id:args.id})}
  };
  vm.runInNewContext(source+'\nopenMediaScanner();',context);
  const dialog=document.getElementById('mediaScan');
  const get=text=>dialog.all.find(n=>n.textContent===text);
  const hit=title=>dialog.all.find(n=>n.tag==='button'&&n.children.some(c=>c.textContent===title+' · Movie'));
  try {
    assert.equal(state.starts,1);
    assert.equal(get('Cover'),undefined);assert.equal(get('Batch'),undefined);
    (await until(()=>hit('Known Movie'))).onclick();
    assert.ok(get('Review (1)'));
    state.code='098765432109';
    await until(()=>dialog.all.some(n=>n.textContent.includes('Barcode 098765432109 read')));
    state.code='';state.title='Second Movie';
    (await until(()=>hit('Second Movie'))).onclick();
    get('Review (2)').onclick();
    assert.equal(state.starts,1);assert.equal(state.stops,0);assert.equal(state.saves,0);
    await get('Confirm selections').onclick();
    assert.equal(state.saves,1);assert.equal(state.stops,1);assert.equal(data.items.length,2);
    assert.equal(data.scanCodes['098765432109'],'Second Movie');assert.equal(data.extra.keep,true);
  }finally{if(dialog.open)dialog.close();}
});
