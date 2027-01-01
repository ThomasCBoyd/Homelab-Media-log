// Ventura 1.3. Images stay on this device; recognized titles are searched using TMDB.
async function scanLibrary(name, path) {
  if (window[name]) return window[name];
  const script = document.createElement('script');
  script.src = 'https://cdn.jsdelivr.net/npm/' + path;
  await new Promise((resolve, reject) => {
    script.onload = resolve;
    script.onerror = reject;
    document.head.append(script);
  });
  return window[name];
}

async function coverReader(){
  const ocr=await scanLibrary('Tesseract','tesseract.js@5.1.1/dist/tesseract.min.js');
  const worker=await ocr.createWorker('eng');
  await worker.setParameters({tessedit_pageseg_mode:'11'});
  return worker;
}

// Reject retail labels, disc specs and short OCR fragments before any live lookup.
function cleanCoverText(text){
  return String(text||'').normalize('NFKC')
    .replace(/\b(blu[- ]?ray|ultra hd|dvd(?: video)?|digital(?: code| copy)?|4k|complete series|season \d+|\d+[- ]film collection|widescreen|fullscreen|special edition|collector'?s edition|rated [a-z]+)\b/gi,' ')
    .replace(/\$\s*\d+(?:[.,]\d+)?/g,' ')
    .replace(/[^\p{L}\p{N}’'&: -]/gu,' ').replace(/\s+/g,' ').trim()
    .replace(/^-+|-+$/g,'').replace(/\s*-\s*/g,'-').trim();
}
function coverKey(title){return ClassicMetadata.normalize(title)
  .replace(/\b(one|two|three|four|five|six|seven|eight|nine|ten)\b/g,x=>String(['one','two','three','four','five','six','seven','eight','nine','ten'].indexOf(x)+1))
  .replace(/\s/g,'');}
function plausibleCoverTitle(text,confidence){
  const letters=(text.match(/\p{L}/gu)||[]).length, digits=(text.match(/\p{N}/gu)||[]).length;
  if(!Number.isFinite(confidence)||confidence<52||letters<2||text.length>100)return false;
  if(letters<3)return digits===0&&confidence>=90&&/^\p{L}{2}$/u.test(text);
  return digits<=letters && !/^(?:disc|video|movie|collection|edition|the|and|with|from|new|used|price|scan|media)$/i.test(text);
}
function coverCandidates(data){
  const rows=(Array.isArray(data?.lines)?data.lines:[]).map(line=>{
    const text=cleanCoverText(line.text),box=line.bbox||{};
    return {text,confidence:Number(line.confidence),height:Math.max(1,(box.y1||0)-(box.y0||0)),y:box.y0||0,end:box.y1||0};
  }).filter(r=>plausibleCoverTitle(r.text,r.confidence)).sort((a,b)=>a.y-b.y);
  const tallest=Math.max(1,...rows.map(r=>r.height)),out=new Map();
  function add(text,confidence,height){
    if(!plausibleCoverTitle(text,confidence))return;
    const key=coverKey(text),score=confidence+35*Math.min(1,height/tallest);
    if(key&&(!out.has(key)||out.get(key).score<score))out.set(key,{text,key,confidence,score});
  }
  for(let i=0;i<rows.length;i++){
    const row=rows[i];add(row.text,row.confidence,row.height);
    let text=row.text,confidence=row.confidence,prior=row;
    for(let j=i+1;j<Math.min(i+3,rows.length);j++){
      const next=rows[j];
      if(next.y-prior.end>Math.max(row.height,next.height)*1.2||next.height<row.height*.48||next.height>row.height*2.1)break;
      text+=' '+next.text;confidence=Math.min(confidence,next.confidence);prior=next;
      add(text,confidence,Math.max(row.height,next.height));
    }
  }
  // Some OCR builds return only plain text rather than line geometry.
  if(!rows.length&&!data?.lines?.length){
    for(const line of String(data?.text||'').split('\n'))add(cleanCoverText(line),Number(data?.confidence),1);
  }
  return [...out.values()].sort((a,b)=>b.score-a.score).slice(0,5);
}
async function readCoverCandidates(worker,canvas,mode='11'){
  await worker.setParameters({tessedit_pageseg_mode:mode});
  const {data}=await worker.recognize(canvas);
  return coverCandidates(data);
}
async function readCoverTitle(worker,canvas){return (await readCoverCandidates(worker,canvas))[0]?.text||'';}
// A small bounded set of common OCR letter confusions, not a movie-specific list.
function coverCorrections(title){
  if(coverKey(title).length<4)return [];
  const swaps={m:'n',n:'m',i:'l',l:'i',o:'0',s:'5',v:'y'};
  const output=[];
  for(let i=title.length-1;i>=0&&output.length<3;i--){
    const ch=title[i],replacement=swaps[ch.toLowerCase()];
    if(replacement)output.push(title.slice(0,i)+(ch===ch.toUpperCase()?replacement.toUpperCase():replacement)+title.slice(i+1));
  }
  return output;
}
function exactCoverHits(hits,title){
  const key=coverKey(title);
  return hits.filter(hit=>[hit.title,hit.originalTitle].some(name=>name&&coverKey(name)===key));
}

// One stream for barcodes and text. Run native detection when available;
// ZXing supplies a canvas-based fallback for browsers such as iOS Safari.
async function barcodeReader(){
  let native;
  try {
    if(window.BarcodeDetector) native=new window.BarcodeDetector({formats:['ean_13','ean_8','upc_a','upc_e']});
  } catch {}
  let fallback;
  async function detectFallback(canvas){
    fallback ||= scanLibrary('ZXing','@zxing/library@0.21.3/umd/index.min.js').then(z=>{
      const reader=new z.MultiFormatReader();
      return {z,reader};
    });
    try {
      const {z,reader}=await fallback;
      const {data}=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height);
      const pixels=new Uint8ClampedArray(canvas.width*canvas.height);
      for(let i=0;i<pixels.length;i++) pixels[i]=(data[4*i]+2*data[4*i+1]+data[4*i+2])/4;
      const source=new z.RGBLuminanceSource(pixels,canvas.width,canvas.height);
      const bitmap=new z.BinaryBitmap(new z.HybridBinarizer(source));
      return reader.decode(bitmap).getText();
    } catch {return '';}
  }
  return async canvas=>{
    if(native){
      try {
        const codes=await native.detect(canvas);
        return codes.find(c=>/^\d{8,14}$/.test(c.rawValue))?.rawValue||'';
      } catch {native=null;}
    }
    const code=await detectFallback(canvas);
    return /^\d{8,14}$/.test(code)?code:'';
  };
}

// Cloud vision is optional and activated once per device with the private key.
const VISION_ENDPOINT='https://tvlandscanner.thomasboydspam.workers.dev/';
const VISION_KEY='tvland-vision-access-v1';
function visionFingerprint(canvas,sample){
  sample.width=16;sample.height=24;
  const ctx=sample.getContext('2d',{willReadFrequently:true});
  ctx.drawImage(canvas,0,0,16,24);
  const {data}=ctx.getImageData(0,0,16,24),values=new Uint8Array(384);
  let sum=0,squares=0;
  for(let i=0;i<values.length;i++){
    const v=Math.round(.299*data[i*4]+.587*data[i*4+1]+.114*data[i*4+2]);
    values[i]=v;sum+=v;squares+=v*v;
  }
  return {values,contrast:Math.sqrt(Math.max(0,squares/384-(sum/384)**2))};
}
function visionDistance(a,b){
  if(!a||!b)return Infinity;
  let sum=0;for(let i=0;i<a.values.length;i++)sum+=Math.abs(a.values[i]-b.values[i]);
  return sum/a.values.length;
}
function visionJPEG(canvas){
  return new Promise((resolve,reject)=>canvas.toBlob(blob=>{
    if(!blob||blob.size>400000)reject(Error('Image too large'));else resolve(blob);
  },'image/jpeg',.68));
}
async function recognizeVisionBlob(blob,key,signal,strong=false){
  const response=await window.fetch(strong?VISION_ENDPOINT+'?retry=1':VISION_ENDPOINT,{method:'POST',headers:{'Content-Type':'image/jpeg',Authorization:'Bearer '+key},body:blob,signal,cache:'no-store'});
  if(!response.ok){const e=Error('AI unavailable');e.status=response.status;throw e;}
  const match=(await response.json()).match;
  return match&&typeof match.title==='string'&&match.title.trim().length>=2?match:null;
}
function verifiedVisionHits(hits,match){
  // DVD titles often omit articles; compare full normalized titles rather than fragments.
  const articleKey=title=>coverKey(ClassicMetadata.normalize(title).replace(/\b(?:the|a|an)\b/g,' '));
  const key=articleKey(match.title);
  const exact=hits.filter(h=>[h.title,h.originalTitle].some(name=>name&&(coverKey(name)===coverKey(match.title)||(key.length>=8&&articleKey(name)===key))));
  const matches=exact.filter(h=>match.kind==='unknown'||!match.kind||h.kind===match.kind);
  const byYear=matches.filter(h=>Number(h.year)===Number(match.year));
  if(match.year){
    if(byYear.length)return byYear;
    const near=matches.filter(h=>h.year&&Math.abs(Number(h.year)-Number(match.year))<=1);
    if(near.length)return near;
    // DVD artwork may show an edition year, not the original release.
    // Only offer a unique exact full title, and never save it automatically.
    if(matches.length===1&&key.length>=8)return matches;
    return [];
  }
  if(/^\p{L}{1,4}$/u.test(match.title.trim()))return [];
  return matches;
}
// Only use a unique, exact local title for a known barcode or an AI match with
// matching release year and media type. Never guess between remakes.
function localScannerHit(hits,match,knownBarcode=false){
  const exact=verifiedVisionHits(hits,match);
  const candidates=exact.filter(h=>knownBarcode||(match.year&&match.kind&&match.kind!=='unknown'&&Number(h.year)===Number(match.year)&&h.kind===match.kind));
  const unique=[...new Map(candidates.map(h=>[h.kind+':'+h.id,h])).values()];
  return unique.length===1?unique:[];
}
function barcodeTitle(item){
  if(!item||typeof item.title!=='string')return '';
  if(!/\b(?:dvd|blu[- ]?ray|uhd|vhs|movies?|films?)\b/i.test(item.title+' '+(item.category||'')))return '';
  return item.title.replace(/\s*[([](?:[^\])]*\b(?:dvd|blu[- ]?ray|widescreen|fullscreen|edition|digital|4k|uhd|region)\b[^\])]*)[\])]/gi,'').replace(/\s*[-,:]?\s+\b(?:dvd|blu[- ]?ray|vhs|4k uhd|widescreen|fullscreen)\b.*$/i,'').trim();
}
function openMediaScanner() {
  if(document.getElementById('mediaScan')) return;
  const dialog=el('dialog','scanner-live'); dialog.id='mediaScan';
  dialog.setAttribute('aria-label','Media scanner');
  let code='',generation=0,lookup=0,panelMode='',lastKey='',lastCode='',saving=false;
  let evidence=[],attempted=new Map(),autoPending=false,autoTicket=0;
  let cameraWorker,cameraStream,scanEpoch=0;
  let visionReady=false,visionKey='',visionChecking=false,visionController=null,lastVision=null,priorVision=null,visionBlocked=false,retryStrong=false;
  try{visionKey=window.localStorage?.getItem(VISION_KEY)||'';}catch{}
  const visualAPI=window.TVLandVisual;
  let catalogHits=[],visual=null,currentVisual=[],priorVisual=[],visualStreak='',visualCount=0;
  let manualVisual=[],matchedHits=[],matchedFrames=[],matchedMethod='text',detailStatus=null;
  if(visualAPI){
    let storage,savedPosters={};
    try{storage=window.localStorage;savedPosters=JSON.parse(storage.getItem('comcast-posters-v1')||'{}');}catch{}
    visual=visualAPI.create({storage,createCanvas:()=>el('canvas'),loadImage:visualAPI.loadImage});
    const catalog=visualAPI.catalog(readableCollectionForDiscovery(),savedPosters);catalogHits=catalog.map(e=>e.hit);
    visual.preload(catalog,{cachedOnly:Boolean(visionKey)}).catch(()=>{});
  }
  const heading=el('div','scanner-header');
  const close=button('Close','secondary',()=>dialog.close());
  heading.append(el('h2','','Scan media'),close);
  const preview=el('div','camera-preview'), video=el('video'), guide=el('div','camera-guide');
  video.muted=true;video.playsInline=true;video.autoplay=true;
  preview.append(video,guide);
  const cameraStart=button('Enable camera','secondary',startCamera);
  cameraStart.hidden=true;
  const message=el('p','camera-message','Opening camera…');message.setAttribute('role','status');
  const controls=el('div','camera-controls buttons');
  const manual=button('Search','secondary',()=>openManual());
  const clearCode=button('Clear barcode','secondary',()=>{code='';clearCode.hidden=true;resetReadings();message.textContent='Point at a cover or barcode.';});
  clearCode.hidden=true;
  const connectAI=button('Connect AI','secondary',connectVision);
  connectAI.hidden=typeof window.fetch!=='function';
  const retryAI=button('Retry cover','secondary',()=>{lastVision=null;priorVision=null;retryStrong=true;message.textContent='Hold the cover steady.';});
  retryAI.hidden=true;
  controls.append(manual,clearCode,cameraStart,connectAI,retryAI);
  const panel=el('section','scanner-panel'); panel.hidden=true;
  const panelHead=el('div','buttons');
  const panelTitle=el('h3','','Matches');
  const next=button('Scan next','secondary',resume);
  panelHead.append(panelTitle,next);
  const query=el('input');query.type='text';query.placeholder='Movie or TV show title';query.setAttribute('aria-label','Title to search');
  const search=button('Find matches','',()=>find(query.value,undefined,false,manualVisual));
  const choose=button('Choose photo','secondary',pick);
  const actions=el('div','buttons');actions.append(search,choose);
  const results=el('div','scanner-results'),detail=el('section','scanner-detail');
  const nextRow=el('div','buttons scanner-next');nextRow.append(next);
  panelHead.replaceChildren(panelTitle);
  panel.append(panelHead,query,actions,results,nextRow,detail);
  dialog.append(preview,heading,message,controls,panel);document.body.append(dialog);

  function updatePanel(mode){
    panelMode=mode;panel.hidden=!mode;
    dialog.classList.toggle('scanner-detail-open',mode==='detail');
    dialog.classList.toggle('scanner-matched',mode==='matches');
    const manualMode=mode==='manual';
    panelHead.hidden=!manualMode;
    query.hidden=actions.hidden=!manualMode;
    results.hidden=mode==='detail';nextRow.hidden=mode==='detail';
    detail.hidden=mode!=='detail';
    controls.hidden=mode==='matches'||mode==='detail';
    if(mode)panel.scrollTop=0;
  }
  function resetReadings(){visionController?.abort();visionController=null;priorVision=null;retryAI.hidden=true;evidence=[];attempted.clear();autoPending=false;autoTicket++;scanEpoch++;currentVisual=[];priorVisual=[];visualStreak='';visualCount=0;}
  async function checkVision(){
    if(typeof window.fetch!=='function'||!visionKey)return;
    visionChecking=true;
    const key=visionKey;
    try{
      const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),5000);
      let response;
      try{response=await window.fetch(VISION_ENDPOINT,{headers:{Authorization:'Bearer '+key},cache:'no-store',signal:controller.signal});}finally{clearTimeout(timeout);}
      const status=await response.json();
      if(!dialog.open||key!==visionKey)return;
      visionReady=Boolean(response.ok&&status.ready&&status.authorized);
      visionBlocked=!visionReady;connectAI.hidden=visionReady;
      if(!panelMode&&!visionReady)message.textContent='AI not connected. Tap Connect AI or scan normally.';
    }catch{if(dialog.open&&key===visionKey){visionReady=false;visionBlocked=true;connectAI.hidden=false;}}
    finally{if(key===visionKey)visionChecking=false;}
  }
  async function connectVision(){
    const key=window.prompt('Enter the private TV Land scanner key. Cropped covers are sent to Cloudflare AI when enabled. Your key stays on this device.',visionKey);
    if(!key||key.trim().length<24)return;
    visionKey=key.trim();visionReady=false;visionBlocked=false;lastVision=null;
    try{window.localStorage.setItem(VISION_KEY,visionKey);}catch{}
    resetReadings();message.textContent='Connecting AI…';await checkVision();
    if(dialog.open&&!panelMode&&visionReady)message.textContent='AI connected. Point at a cover or barcode.';
  }
  // One captured image, at most two AI attempts: fast first, deeper only if needed.
  // This avoids repeated uploads while the same physical case stays in the frame.
  async function verifyCover(blob,current,strongFirst=false){
    let lastError=null;
    for(const strong of strongFirst?[true]:[false,true]){
      if(!current())return {stale:true};
      const controller=new AbortController();visionController=controller;
      const timeout=setTimeout(()=>controller.abort(),strong?11000:4500);
      message.textContent=strong?'Checking cover in more detail…':'Recognizing cover…';
      try{
        const match=await recognizeVisionBlob(blob,visionKey,controller.signal,strong);
        if(!current())return {stale:true};
        if(!match)continue;
        message.textContent='Checking title in TMDB…';
        const local=localScannerHit(catalogHits,match);
        if(local.length)return {match,hits:local};
        const hits=verifiedVisionHits(await ClassicMetadata.discover(match.title,undefined,match.kind),match);
        if(!current())return {stale:true};
        if(hits.length)return {match,hits};
      }catch(error){
        if(!current())return {stale:true};
        if([401,403,429,503].includes(error.status))throw error;
        lastError=error;
      }finally{clearTimeout(timeout);if(visionController===controller)visionController=null;}
    }
    if(lastError)throw lastError;
    return {hits:[]};
  }
  function resume(){
    if(saving)return;
    lookup++;resetReadings();manualVisual=[];code='';clearCode.hidden=true;query.value='';results.replaceChildren();
    matchedHits=[];matchedFrames=[];detail.replaceChildren();
    updatePanel('');message.textContent=cameraStream?'Point at the next cover or barcode.':'Enable the camera or search.';
  }
  function openManual(){
    manualVisual=currentVisual;resetReadings();lookup++;updatePanel('manual');message.textContent=manualVisual.length?'Search and confirm the title to remember this cover.':'Search by title or choose a photo.';query.focus();
  }
  function stopCamera(){
    generation++;lookup++;resetReadings();
    cameraStream?.getTracks().forEach(track=>track.stop());
    cameraStream=null;video.srcObject=null;
    if(cameraWorker){Promise.resolve(cameraWorker.terminate()).catch(()=>{});cameraWorker=null;}
    cameraStart.hidden=false;
  }
  function pauseCamera(){
    if(document.hidden && cameraStream){stopCamera();message.textContent='Camera paused. Tap Enable camera to continue.';}
  }
  document.addEventListener('visibilitychange',pauseCamera);
  window.addEventListener('pagehide',stopCamera);
  dialog.onclose=()=>{
    stopCamera();visual?.close();document.removeEventListener('visibilitychange',pauseCamera);
    window.removeEventListener('pagehide',stopCamera);dialog.remove();
  };
  function frameReader(){
    const canvas=el('canvas'),ctx=canvas.getContext('2d',{alpha:false,willReadFrequently:true});
    return (limit,filter='none',region={})=>{
      if(video.readyState<2||!video.videoWidth||!video.clientWidth||!guide.clientWidth) return null;
      const scale=Math.max(video.clientWidth/video.videoWidth,video.clientHeight/video.videoHeight);
      const baseW=guide.clientWidth/scale,baseH=guide.clientHeight/scale;
      const pad=region.pad||0,w=Math.min(video.videoWidth,baseW*(1+pad*2)),fullH=Math.min(video.videoHeight,baseH*(1+pad*2));
      const h=fullH*(region.height||1),cy=(video.videoHeight-fullH)/2+fullH*(region.top||0);
      const width=Math.min(limit,Math.max(Math.round(w),region.minWidth||0)),height=Math.round(width*h/w);
      if(!width||!height)return null;
      if(canvas.width!==width||canvas.height!==height){canvas.width=width;canvas.height=height;}
      ctx.filter=filter;ctx.drawImage(video,(video.videoWidth-w)/2,cy,w,h,0,0,width,height);
      // Light lettering on dark artwork (a common DVD logo treatment).
      if(region.threshold&&ctx.getImageData){
        const image=ctx.getImageData(0,0,width,height),pixels=image.data;
        for(let i=0;i<pixels.length;i+=4){
          const luminance=.299*pixels[i]+.587*pixels[i+1]+.114*pixels[i+2];
          pixels[i]=pixels[i+1]=pixels[i+2]=luminance>=region.threshold?0:255;
        }
        ctx.putImageData(image,0,0);
      }
      return canvas;
    };
  }
  async function startCamera(){
    if(cameraStream)return;
    const ticket=++generation,active=()=>ticket===generation&&dialog.open;
    cameraStart.hidden=true;message.textContent='Opening camera…';
    try{
      const stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'},width:{ideal:1920},height:{ideal:1080},frameRate:{ideal:30}},audio:false});
      if(!active()){stream.getTracks().forEach(t=>t.stop());return;}
      cameraStream=stream;video.srcObject=stream;
      stream.getVideoTracks()[0].onended=()=>{if(active()){stopCamera();message.textContent='Camera ended. Tap Enable camera to continue.';}};
      await video.play();if(!active())return;
      if(!panelMode)message.textContent='Point at a cover or barcode.';
      // Both readers run independently. OCR cannot block barcode detection or video playback.
      const barcodeFrame=frameReader(),coverFrame=frameReader();
      const readBarcode=await barcodeReader();
      const tick=ms=>new Promise(resolve=>setTimeout(resolve,ms));
      (async()=>{
        while(active()){
          await tick(visionReady?450:220);if(!active()||panelMode)continue;
          const canvas=barcodeFrame(visionReady?720:1000),epoch=scanEpoch;if(!canvas)continue;
          const value=await readBarcode(canvas);
          if(!active()||epoch!==scanEpoch||panelMode||!value||value===lastCode)continue;
          handleCode(value);
        }
      })().catch(()=>{});
      if(visual)(async()=>{
        const visualFrame=frameReader();
        while(active()){
          await tick(visionReady?250:300);if(!active()||panelMode)continue;
          const canvas=visualFrame(300);if(!canvas)continue;
          const frames=visualAPI.fingerprints(canvas,()=>el('canvas'));
          if(!frames.length){currentVisual=[];priorVisual=[];visualStreak='';visualCount=0;continue;}
          const stable=visualAPI.closest(frames,priorVisual)<12;
          currentVisual=stable?frames:[];priorVisual=frames;
          const match=visual.match(frames);
          const key=match?match.hit.kind+':'+match.hit.id:'';
          if(key&&key===visualStreak&&stable)visualCount++;else {visualStreak=key;visualCount=key?1:0;}
          if(visualCount<2||!match||!stable)continue;
          const title=match.hit.title;
          if(coverKey(title)===lastKey)continue;
          lastKey=coverKey(title);
          find(title,[match.hit],false,frames,'artwork');
        }
      })().catch(()=>{});
      // The AI path gets one steady, full-cover image; local barcodes and known artwork
      // stay active. No background upload until the user connects a private key.
      if(typeof window.fetch==='function')(async()=>{
        const aiFrame=frameReader(),sample=el('canvas');
        while(active()){
          await tick(180);
          if(!active()||panelMode||!visionReady||visionBlocked)continue;
          const canvas=aiFrame(640,'none',{pad:.08});if(!canvas)continue;
          const fp=visionFingerprint(canvas,sample),stable=visionDistance(fp,priorVision)<13;
          priorVision=fp;
          if(!stable||fp.contrast<13||visionDistance(fp,lastVision)<13)continue;
          const epoch=scanEpoch;
          // Capture compact artwork signatures from this same frame, even before
          // the slower local reader has completed its first two readings.
          const frames=visualAPI?.fingerprints(canvas,()=>el('canvas'))||currentVisual;
          const artwork=frames.length&&visual?.match(frames);
          lastVision=fp;retryAI.hidden=true;
          if(artwork){
            lastKey=coverKey(artwork.hit.title);await find(artwork.hit.title,[artwork.hit],false,frames,'artwork');continue;
          }
          const strong=retryStrong;retryStrong=false;
          const valid=()=>active()&&epoch===scanEpoch&&!panelMode;
          const current=()=>{
            if(!valid())return false;
            const fresh=aiFrame(640,'none',{pad:.08});
            return Boolean(fresh&&visionDistance(fp,visionFingerprint(fresh,sample))<=32);
          };
          try{
            const blob=await visionJPEG(canvas);
            const result=await verifyCover(blob,current,strong);
            if(!valid())continue;
            if(result.stale){lastVision=null;continue;}
            if(!result.hits.length){message.textContent='No verified match. Try a different angle or Search.';retryAI.hidden=false;continue;}
            lastKey=coverKey(result.match.title);await find(result.match.title,result.hits,false,frames,'ai');
          }catch(error){
            if(!valid())continue;
            if([401,403,429,503].includes(error.status)){visionBlocked=true;visionReady=false;connectAI.hidden=false;}
            message.textContent=error.status===429?'AI limit reached. Barcode and local reading remain available.':'AI unavailable. Try Search or another angle.';
            retryAI.hidden=!visionReady;
          }
        }
      })().catch(()=>{if(active()){visionReady=false;connectAI.hidden=false;}});
      (async()=>{
        // Avoid loading or running the slow text reader when AI is connected.
        while(active()&&(visionReady||visionChecking))await tick(350);
        if(!active())return;
        const worker=await coverReader();
        if(!active()){await worker.terminate();return;}
        cameraWorker=worker;
        // Cycle over the padded cover and title bands. Raw/gray variants help stylized
        // logos; a single erroneous reading cannot interrupt the live view.
        const passes=[
          ['none',{pad:.10,minWidth:900},'11'],
          ['grayscale(1)',{pad:.14,top:0,height:.48,minWidth:1100},'11'],
          ['none',{pad:.14,top:.14,height:.18,minWidth:1050,threshold:140},'7'],
          ['none',{pad:.14,top:.07,height:.29,minWidth:1050},'7'],
          ['grayscale(1) contrast(1.15)',{pad:.14,top:.28,height:.48,minWidth:1050},'11'],
          ['grayscale(1)',{pad:.14,top:.59,height:.41,minWidth:1050},'11'],
          ['none',{pad:.14,minWidth:1050},'11']
        ];
        let pass=0;
        while(active()){
          await tick(180);if(!active()||panelMode||visionReady||visionChecking)continue;
          const [filter,region,mode]=passes[pass++%passes.length];
          const canvas=coverFrame(1200,filter,region),epoch=scanEpoch,frames=currentVisual;
          if(!canvas)continue;
          let candidates;
          try{candidates=await readCoverCandidates(worker,canvas,mode);}catch{continue;}
          if(!active()||epoch!==scanEpoch||panelMode||visionReady||visionChecking)continue;
          evidence.push(candidates);if(evidence.length>8)evidence.shift();
          if(autoPending)continue;
          const eligible=candidates.map(candidate=>{
            const same=evidence.flat().filter(x=>x.key===candidate.key);
            return {...candidate,count:same.length,best:Math.max(...same.map(x=>x.confidence))};
          }).filter(c=>c.count>=2&&c.best>=65&&c.key!==lastKey&&(!attempted.has(c.key)||Date.now()-attempted.get(c.key)>15000))
            .sort((a,b)=>b.count-a.count||b.score-a.score);
          if(eligible.length)autoFind(eligible[0],frames);
        }
      })().catch(()=>{if(active()&&!panelMode&&!visionReady)message.textContent='Barcode scanning is available. Use Search if cover reading is unavailable.';});
    }catch{
      if(!active())return;
      stopCamera();message.textContent='Camera unavailable. Allow access, or use Search to choose a photo.';
    }
  }
  function handleCode(value){
    lastCode=value;code=value;clearCode.hidden=false;resetReadings();
    const known=readableCollectionForDiscovery()?.scanCodes?.[value];
    if(known){lastKey=coverKey(known);const local=localScannerHit(catalogHits,{title:known,kind:'unknown'},true);find(known,local.length?local:undefined,false,[],'barcode');return;}
    message.textContent='Barcode '+value+' read. Turn the same case to its cover.';
    if(visionReady&&!panelMode)lookupBarcode(value,scanEpoch);
  }
  async function lookupBarcode(value,epoch){
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),3500);
    const current=()=>dialog.open&&epoch===scanEpoch&&!panelMode&&code===value;
    try{
      const response=await window.fetch(VISION_ENDPOINT+'?upc='+encodeURIComponent(value),{headers:{Authorization:'Bearer '+visionKey},signal:controller.signal,cache:'no-store'});
      if(!response.ok||!current())return;
      const data=await response.json();
      const titles=[...new Set((Array.isArray(data.items)?data.items:[]).map(barcodeTitle).filter(Boolean))];
      if(titles.length!==1||!current())return;
      const match={title:titles[0],kind:'unknown'},local=localScannerHit(catalogHits,match,true);
      const hits=local.length?local:verifiedVisionHits(await ClassicMetadata.discover(match.title),match);
      if(!current()||!hits.length)return;
      lastKey=coverKey(match.title);await find(match.title,hits,false,[],'barcode');
    }catch{}finally{clearTimeout(timer);}
  }
  function pick(){
    const input=el('input');input.type='file';input.accept='image/*';
    input.onchange=async()=>{
      if(!input.files.length||!dialog.open)return;
      const ticket=++lookup;manualVisual=[];
      message.textContent='Reading photo…';
      const image=new Image();image.src=URL.createObjectURL(input.files[0]);
      try{
        await image.decode();
        const canvas=el('canvas'),scale=Math.min(1,1800/Math.max(image.width,image.height));
        canvas.width=Math.round(image.width*scale);canvas.height=Math.round(image.height*scale);
        canvas.getContext('2d').drawImage(image,0,0,canvas.width,canvas.height);
        const detect=await barcodeReader(),value=await detect(canvas);
        if(ticket!==lookup||!dialog.open)return;
        if(value){handleCode(value);if(panelMode==='manual'&&!readableCollectionForDiscovery()?.scanCodes?.[value]){
          results.replaceChildren();
          const link=el('a','','Look up barcode '+value+' ↗');link.href='https://www.upcitemdb.com/upc/'+value;link.target='_blank';link.rel='noopener noreferrer';results.append(link);
        }return;}
        const frames=visualAPI?.fingerprints(canvas,()=>el('canvas'))||[];
        const match=visual?.match(frames);
        if(match){await find(match.hit.title,[match.hit],false,frames,'artwork');return;}
        if(visionReady){
          const aiCanvas=el('canvas'),factor=Math.min(1,800/Math.max(canvas.width,canvas.height));
          aiCanvas.width=Math.round(canvas.width*factor);aiCanvas.height=Math.round(canvas.height*factor);
          aiCanvas.getContext('2d').drawImage(canvas,0,0,aiCanvas.width,aiCanvas.height);
          const result=await verifyCover(await visionJPEG(aiCanvas),()=>ticket===lookup&&dialog.open);
          if(ticket!==lookup||!dialog.open||result.stale)return;
          if(result.hits.length){await find(result.match.title,result.hits,false,frames,'ai');return;}
          message.textContent='No verified AI match. Try a clearer photo or Search.';return;
        }
        const worker=await coverReader();
        try{const title=await readCoverTitle(worker,canvas);if(ticket===lookup&&dialog.open&&title)await find(title,undefined,false,frames);}
        finally{await worker.terminate();}
      }catch{if(ticket===lookup&&dialog.open)message.textContent='Could not read photo. Try another or search by title.';}
      finally{URL.revokeObjectURL(image.src);}
    };
    input.click();
  }
  query.oninput=()=>{lookup++;results.replaceChildren();};
  query.onkeydown=event=>{if(event.key==='Enter')find(query.value,undefined,false,manualVisual);};
  async function autoFind(candidate,frames=[]){
    const epoch=scanEpoch,ticket=++autoTicket;
    autoPending=true;attempted.set(candidate.key,Date.now());
    message.textContent='Checking recognized title…';
    try{
      const hits=await ClassicMetadata.discover(candidate.text);
      if(ticket!==autoTicket||epoch!==scanEpoch||!dialog.open||panelMode)return;
      let exact=exactCoverHits(hits,candidate.text),term=candidate.text,corrected=false;
      // Use the same cropped frame to compare returned candidates' artwork.
      // Fetching never blocks the camera or barcode reader; OCR keeps its fallback.
      if(visual&&frames.length){
        const shortlist=hits.slice(0,12);
        await Promise.race([Promise.allSettled(shortlist.flatMap(hit=>visualAPI.variants(hit.poster,hit.posters||[]).map(url=>visual.add(hit,url)))),new Promise(resolve=>setTimeout(resolve,850))]);
        if(ticket!==autoTicket||epoch!==scanEpoch||!dialog.open||panelMode)return;
        const artwork=visual.match(frames);
        if(artwork&&shortlist.some(h=>h.id===artwork.hit.id&&h.kind===artwork.hit.kind)){
          lastKey=coverKey(artwork.hit.title);
          await find(artwork.hit.title,[artwork.hit],false,frames,'artwork');return;
        }
      }
      // Only try a bounded correction when a repeated reading has no exact title.
      // A corrected result is visibly labeled and still requires user selection.
      if(!exact.length&&candidate.best>=65){
        const variants=coverCorrections(candidate.text).filter(variant=>!attempted.has(coverKey(variant)));
        for(const variant of variants)attempted.set(coverKey(variant),Date.now());
        const checked=await Promise.allSettled(variants.map(async variant=>({variant,hits:exactCoverHits(await ClassicMetadata.discover(variant),variant)})));
        const result=checked.find(r=>r.status==='fulfilled'&&r.value.hits.length);
        if(result){term=result.value.variant;exact=result.value.hits;corrected=true;}
      }
      if(ticket!==autoTicket||epoch!==scanEpoch||!dialog.open||panelMode)return;
      // Short isolated words are often subtitles or retail text (e.g. "RISE").
      // Without visual corroboration do not interrupt scanning for these fragments.
      if(/^\p{L}{2,4}$/u.test(candidate.text)&&visual){message.textContent='Reading the full title…';return;}
      if(frames.length&&(!currentVisual.length||visualAPI.closest(frames,currentVisual)>12)){attempted.delete(candidate.key);return;}
      if(exact.length){
        lastKey=coverKey(term);await find(term,exact,corrected,frames);
      }
      else message.textContent=code?'Turn the same case to its cover.':'Still reading — hold the cover steady.';
    }catch{if(ticket===autoTicket&&!panelMode)message.textContent='Still reading — try holding the cover steady.';}
    finally{if(ticket===autoTicket)autoPending=false;}
  }
  function savedTitle(hit,snapshot=readableCollectionForDiscovery()){
    return snapshot&&typeof existingTitle==='function'?existingTitle(hit,snapshot):null;
  }
  const destination=hit=>hit.kind==='show'?'TV Shows':'Movies';
  function addLabel(hit){
    const existing=savedTitle(hit);
    return existing?.owned?'Already owned':existing?'Mark as Owned':'Add to '+destination(hit);
  }
  function navigateSaved(hit,item){
    const snapshot=readableCollectionForDiscovery();
    const parent=item.parentId!=null?snapshot?.items.find(x=>String(x.id)===String(item.parentId)):null;
    if(matchedFrames.length&&visual)visual.learn(hit,matchedFrames);
    dialog.close();
    if(hit.kind==='show')openShow(item);else openMovie(item,parent);
  }
  function showMatches(){
    updatePanel('matches');results.replaceChildren();
    message.textContent=matchedHits.length===1?(matchedMethod==='barcode'?'Barcode recognized':'Cover recognized'):matchedHits.length?'Select the matching title.':'No verified matches. Try Search.';
    for(const hit of matchedHits){
      const card=el('div','scanner-match-card'),row=button('','secondary result scanner-match-title',()=>viewDetails(hit));
      if(hit.poster){const poster=el('img');poster.alt='';poster.src=hit.poster;row.append(poster);}
      const summary=el('div','scanner-match-summary');
      summary.append(el('strong','',hit.title),el('span','scanner-kind',hit.category||destination(hit)),
        el('span','scanner-detail-link',savedTitle(hit)?.owned?'Already owned · View details →':'View '+(hit.kind==='show'?'series':'movie')+' details →'));
      row.append(summary);
      const add=button(addLabel(hit),'scanner-add',()=>saveHit(hit,add,false));
      add.disabled=!!savedTitle(hit)?.owned;
      card.append(row,add);results.append(card);
    }
  }
  async function find(value,verifiedHits,corrected=false,frames=[],method='text'){
    const term=value.trim();if(term.length<2||saving)return;
    resetReadings();const ticket=++lookup;matchedFrames=frames;matchedMethod=method;
    updatePanel('manual');query.value=term;results.replaceChildren();
    message.textContent='Searching TMDB…';
    try{
      const hits=verifiedHits||await ClassicMetadata.discover(term);
      if(ticket!==lookup||!dialog.open)return;
      matchedHits=hits;
      if(hits.length){showMatches();if(corrected)message.textContent='Possible title match — check the cover.';}
      else message.textContent='No matches. Edit the title or scan next.';
    }catch{if(ticket===lookup&&dialog.open)message.textContent='TMDB unavailable. Try again or scan next.';}
  }
  function renderScannedDetails(hit,info=null){
    detail.replaceChildren();
    const back=button('‹ Back to scan','scanner-detail-back',()=>{if(!saving){lookup++;showMatches();}});
    const series=hit.kind==='show',meta=info?ClassicMetadata.fields(info):{};
    const hero=el('section','scanner-detail-hero');
    const posterUrl=meta.poster||hit.poster;
    const backdropPath=info?.backdrop_path;
    const backdropUrl=typeof backdropPath==='string'&&/^\/[\w.-]+$/.test(backdropPath)?'https://image.tmdb.org/t/p/w780'+backdropPath:posterUrl;
    if(backdropUrl){
      const art=el('img','scanner-detail-art');art.src=backdropUrl;art.alt='';art.setAttribute('aria-hidden','true');hero.append(art);
    }
    const header=el('div','scanner-detail-heading');
    if(posterUrl){const poster=el('img','scanner-detail-poster');poster.src=posterUrl;poster.alt=hit.title+' poster';header.append(poster);}
    header.append(el('p','scanner-detail-eyebrow',series?'TV SERIES':'MOVIE'),el('h2','scanner-detail-title',hit.title));
    const category=[meta.year||hit.year,meta.genres,series?info?.status:meta.runtime].filter(Boolean).join(' · ');
    if(category)header.append(el('p','scanner-detail-meta',category));
    hero.append(header);
    const statuses=el('div','scanner-detail-statuses');
    for(const label of ['Owned','Ripped','In Jellyfin','In Ampchor'])statuses.append(el('span','',label+' —'));
    hero.append(statuses);
    const description=meta.description||hit.overview;
    if(description)hero.append(el('p','scanner-detail-description',description));
    const status=el('p','scanner-detail-notice',info?'Not in your collection yet.':'Loading details…');
    status.setAttribute('role','status');detailStatus=status;hero.append(status);
    if(info){
      const add=button(addLabel(hit),'scanner-add',()=>saveHit(hit,add,true,info));
      add.disabled=!!savedTitle(hit)?.owned;hero.append(add);
    }
    detail.append(back,hero);
    if(info){
      const collection=el('section','scanner-detail-collection');
      const tracking=el('div','scanner-detail-tracking');
      const labels=series?['Episodes Owned','Episodes Ripped','In Jellyfin','In Ampchor']:['Owned','Ripped','In Jellyfin','In Ampchor'];
      const count=Number.isInteger(info.number_of_episodes)&&info.number_of_episodes>0?info.number_of_episodes:null;
      for(const label of labels){
        const tile=el('div','scanner-detail-track');
        tile.append(el('strong','',series?(count?'0/'+count:'—'):'No'),el('span','',label));tracking.append(tile);
      }
      collection.append(el('h2','','My Collection'),tracking,el('p','scanner-detail-notice','Add this title to manage collection tracking.'));
      detail.append(collection);
    }
    if(series&&info&&Array.isArray(info.seasons)){
      const seasons=info.seasons.filter(season=>season.season_number>0);
      if(seasons.length){
        const section=el('section','scanner-detail-collection');
        section.append(el('h2','','Seasons & Episodes'));
        for(const season of seasons){
          const row=el('div','scanner-detail-season');
          row.append(el('strong','',season.name||'Season '+season.season_number));
          if(Number.isInteger(season.episode_count))row.append(el('span','',season.episode_count+' episodes'));
          section.append(row);
        }
        detail.append(section);
      }
    }
    if(info)detail.append(el('p','scanner-detail-footer','Metadata provided by TMDB. This product uses the TMDB API but is not endorsed or certified by TMDB.'));
    return {status,hero};
  }
  async function viewDetails(hit){
    if(saving)return;
    const existing=savedTitle(hit);
    if(existing){navigateSaved(hit,existing);return;}
    const ticket=++lookup;
    updatePanel('detail');
    const {status,hero}=renderScannedDetails(hit);
    try{
      const info=await ClassicMetadata.request(hit.kind==='show'?'/tv/details':'/movie/details',{id:hit.id});
      if(ticket!==lookup||!dialog.open)return;
      if(Number(info.id)!==Number(hit.id))throw Error('Could not verify title.');
      renderScannedDetails(hit,info);
    }catch{if(ticket===lookup&&dialog.open){status.textContent='Could not load full details. Return to the scan or try again.';hero.append(button('Try again','secondary',()=>viewDetails(hit)));}}
  }
  async function saveHit(hit,add,openAfter=false,info=null){
    if(saving)return;
    const ticket=lookup,scanCode=code,frames=matchedFrames;
    const current=()=>dialog.open&&ticket===lookup;
    saving=true;add.disabled=true;next.disabled=true;add.textContent='Adding…';
    message.textContent='Adding '+hit.title+'…';if(openAfter&&detailStatus)detailStatus.textContent=message.textContent;
    try{
      const snapshot=readableCollectionForDiscovery();
      if(!snapshot)throw Error('Library unavailable.');
      if(!savedTitle(hit,snapshot)){
        info ||= await ClassicMetadata.request(hit.kind==='show'?'/tv/details':'/movie/details',{id:hit.id});
        if(Number(info.id)!==Number(hit.id))throw Error('Could not verify title.');
      }
      if(!current())return;
      // Re-read before writing, so other collection edits are never overwritten.
      const latest=readableCollectionForDiscovery();
      if(!latest)throw Error('Library unavailable.');
      const updated=JSON.parse(JSON.stringify(latest));
      let item=savedTitle(hit,updated),id;
      if(item){item.owned=true;id=item.id;}
      else{
        if(!info)throw Error('Collection changed. Try again.');
        id=appendDiscovery(updated,hit,info,null,true);
        item=updated.items.find(x=>String(x.id)===String(id));
      }
      if(scanCode){updated.scanCodes ||= {};updated.scanCodes[scanCode]=hit.title;}
      if(!persistCollection(updated))throw Error('Save failed.');
      if(frames.length&&visual)visual.learn(hit,frames);
      render();rememberPlace();
      if(openAfter&&item){navigateSaved(hit,item);return;}
      matchedHits=[hit];showMatches();message.textContent='✓ Added '+hit.title+' — scan the next case.';
      code='';clearCode.hidden=true;
    }catch(error){if(current()){add.disabled=false;add.textContent=addLabel(hit);message.textContent=error.message+' Try again.';if(openAfter&&detailStatus)detailStatus.textContent=message.textContent;}}
    finally{saving=false;next.disabled=false;}
  }
  updatePanel('');dialog.showModal();checkVision();startCamera();
}
