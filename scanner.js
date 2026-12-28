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

function openMediaScanner() {
  if(document.getElementById('mediaScan')) return;
  const dialog=el('dialog','scanner-live'); dialog.id='mediaScan';
  dialog.setAttribute('aria-label','Media scanner');
  const queue=[];
  let code='',generation=0,lookup=0,panelMode='',lastKey='',lastCode='',multiple=false;
  let evidence=[],attempted=new Map(),autoPending=false,autoTicket=0;
  let cameraWorker,cameraStream,scanEpoch=0;
  const visualAPI=window.TVLandVisual;
  let visual=null,currentVisual=[],priorVisual=[],visualStreak='',visualCount=0;
  const pendingVisuals=new Map();let manualVisual=[],matchFrames=[];
  if(visualAPI){
    let storage,savedPosters={};
    try{storage=window.localStorage;savedPosters=JSON.parse(storage.getItem('comcast-posters-v1')||'{}');}catch{}
    visual=visualAPI.create({storage,createCanvas:()=>el('canvas'),loadImage:visualAPI.loadImage});
    visual.preload(visualAPI.catalog(readableCollectionForDiscovery(),savedPosters)).catch(()=>{});
  }
  const heading=el('div','scanner-header');
  const close=button('Close','secondary',()=>{if(!queue.length||confirm('Discard unsaved scans?'))dialog.close();});
  dialog.addEventListener('cancel',event=>{if(queue.length&&!confirm('Discard unsaved scans?'))event.preventDefault();});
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
  const reviewButton=button('Review (0)','',showReview);
  reviewButton.disabled=true;
  controls.append(manual,clearCode,cameraStart,reviewButton);
  const panel=el('section','scanner-panel'); panel.hidden=true;
  const panelHead=el('div','buttons');
  const panelTitle=el('h3','','Matches');
  const next=button('Scan next','secondary',resume);
  panelHead.append(panelTitle,next);
  const query=el('input');query.type='text';query.placeholder='Movie or TV show title';query.setAttribute('aria-label','Title to search');
  const search=button('Find matches','',()=>find(query.value,undefined,false,manualVisual));
  const choose=button('Choose photo','secondary',pick);
  const multi=button('Select multiple','secondary',()=>{
    multiple=!multiple;if(multiple)for(const hit of queue){if(pendingVisuals.get(hit)===matchFrames)pendingVisuals.delete(hit);}multi.textContent=multiple?'Single selection':'Select multiple';multi.setAttribute('aria-pressed',String(multiple));
  });
  multi.hidden=true;multi.setAttribute('aria-pressed','false');
  const actions=el('div','buttons');actions.append(search,choose,multi);
  const results=el('div','scanner-results'),review=el('div');
  const group=el('input'); group.type='text';group.placeholder='Optional movie collection name';group.setAttribute('aria-label',group.placeholder);
  const channels=channelSelector(null);
  const footer=el('div','buttons'),save=button('Confirm selections','',commit);
  footer.append(save);
  panel.append(panelHead,query,actions,results,review,group,channels.wrap,footer);
  dialog.append(preview,heading,message,controls,panel);document.body.append(dialog);

  function updatePanel(mode){
    panelMode=mode;panel.hidden=!mode;
    dialog.classList.toggle('scanner-review',mode==='review');
    const reviewing=mode==='review';
    panelTitle.textContent=reviewing?'Review selections':'Find matches';
    query.hidden=actions.hidden=results.hidden=reviewing;
    review.hidden=!reviewing;
    group.hidden=!reviewing||queue.filter(x=>x.kind==='movie').length<2;
    channels.wrap.hidden=!reviewing||!queue.some(x=>x.kind==='show');
    footer.hidden=!reviewing||!queue.length;
    next.textContent=reviewing?'Keep scanning':'Scan next';
    if(mode)panel.scrollTop=0;
  }
  function resetReadings(){evidence=[];attempted.clear();autoPending=false;autoTicket++;scanEpoch++;currentVisual=[];priorVisual=[];visualStreak='';visualCount=0;}
  function resume(){
    lookup++;resetReadings();manualVisual=[];code='';clearCode.hidden=true;query.value='';results.replaceChildren();
    multi.hidden=true;multiple=false;multi.textContent='Select multiple';multi.setAttribute('aria-pressed','false');
    updatePanel('');message.textContent=cameraStream?'Point at the next cover or barcode.':'Enable the camera or search.';
  }
  function openManual(){
    manualVisual=currentVisual;resetReadings();lookup++;updatePanel('matches');message.textContent=manualVisual.length?'Search and confirm the title to remember this cover.':'Search by title or choose a photo.';query.focus();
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
          await tick(220);if(!active()||panelMode)continue;
          const canvas=barcodeFrame(1000),epoch=scanEpoch;if(!canvas)continue;
          const value=await readBarcode(canvas);
          if(!active()||epoch!==scanEpoch||panelMode||!value||value===lastCode)continue;
          handleCode(value);
        }
      })().catch(()=>{});
      if(visual)(async()=>{
        const visualFrame=frameReader();
        while(active()){
          await tick(400);if(!active()||panelMode)continue;
          const canvas=visualFrame(300);if(!canvas)continue;
          const frames=visualAPI.fingerprints(canvas,()=>el('canvas'));
          if(!frames.length){currentVisual=[];priorVisual=[];visualStreak='';visualCount=0;continue;}
          const stable=visualAPI.closest(frames,priorVisual)<12;
          currentVisual=stable?frames:[];priorVisual=frames;
          const match=visual.match(frames);
          const key=match?match.hit.kind+':'+match.hit.id:'';
          if(key&&key===visualStreak&&stable)visualCount++;else {visualStreak=key;visualCount=key?1:0;}
          if(visualCount<2||!match||!stable)continue;
          if(queue.some(x=>x.id===match.hit.id&&x.kind===match.hit.kind)){message.textContent='Already queued. Move to the next case.';continue;}
          const title=match.hit.title;
          if(coverKey(title)===lastKey)continue;
          lastKey=coverKey(title);
          find(title,[match.hit],false,frames,'artwork');
        }
      })().catch(()=>{});
      coverReader().then(async worker=>{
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
          await tick(180);if(!active()||panelMode)continue;
          const [filter,region,mode]=passes[pass++%passes.length];
          const canvas=coverFrame(1200,filter,region),epoch=scanEpoch,frames=currentVisual;
          if(!canvas)continue;
          let candidates;
          try{candidates=await readCoverCandidates(worker,canvas,mode);}catch{continue;}
          if(!active()||epoch!==scanEpoch||panelMode)continue;
          evidence.push(candidates);if(evidence.length>8)evidence.shift();
          if(autoPending)continue;
          const eligible=candidates.map(candidate=>{
            const same=evidence.flat().filter(x=>x.key===candidate.key);
            return {...candidate,count:same.length,best:Math.max(...same.map(x=>x.confidence))};
          }).filter(c=>c.count>=2&&c.best>=65&&c.key!==lastKey&&(!attempted.has(c.key)||Date.now()-attempted.get(c.key)>15000))
            .sort((a,b)=>b.count-a.count||b.score-a.score);
          if(eligible.length)autoFind(eligible[0],frames);
        }
      }).catch(()=>{if(active()&&!panelMode)message.textContent='Barcode scanning is available. Use Search if cover reading is unavailable.';});
    }catch{
      if(!active())return;
      stopCamera();message.textContent='Camera unavailable. Allow access, or use Search to choose a photo.';
    }
  }
  function handleCode(value){
    lastCode=value;code=value;clearCode.hidden=false;resetReadings();
    const known=readableCollectionForDiscovery()?.scanCodes?.[value];
    if(known){lastKey=coverKey(known);find(known);return;}
    message.textContent='Barcode '+value+' read. Turn the same case to its cover.';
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
        if(value){handleCode(value);if(panelMode==='matches'&&!readableCollectionForDiscovery()?.scanCodes?.[value]){
          results.replaceChildren();
          const link=el('a','','Look up barcode '+value+' ↗');link.href='https://www.upcitemdb.com/upc/'+value;link.target='_blank';link.rel='noopener noreferrer';results.append(link);
        }return;}
        const frames=visualAPI?.fingerprints(canvas,()=>el('canvas'))||[];
        const match=visual?.match(frames);
        if(match){await find(match.hit.title,[match.hit],false,frames,'artwork');return;}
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
          if(!queue.some(h=>h.id===artwork.hit.id&&h.kind===artwork.hit.kind)){
            lastKey=coverKey(artwork.hit.title);
            await find(artwork.hit.title,[artwork.hit],false,frames,'artwork');return;
          }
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
        const unqueued=exact.filter(hit=>!queue.some(x=>x.id===hit.id&&x.kind===hit.kind));
        if(!unqueued.length){lastKey=candidate.key;message.textContent='Already queued. Move to the next case.';return;}
        lastKey=coverKey(term);await find(term,unqueued,corrected,frames);
      }
      else message.textContent=code?'Turn the same case to its cover.':'Still reading — hold the cover steady.';
    }catch{if(ticket===autoTicket&&!panelMode)message.textContent='Still reading — try holding the cover steady.';}
    finally{if(ticket===autoTicket)autoPending=false;}
  }
  async function find(value,verifiedHits,corrected=false,frames=[],method='text'){
    const term=value.trim();if(term.length<2)return;
    matchFrames=frames;resetReadings();const ticket=++lookup;
    updatePanel('matches');query.value=term;results.replaceChildren();multi.hidden=true;
    message.textContent='Searching TMDB…';
    try{
      const hits=verifiedHits||await ClassicMetadata.discover(term);
      if(ticket!==lookup||!dialog.open)return;
      message.textContent=hits.length?(method==='artwork'?'Artwork match — confirm the title.':code?'Confirm the cover matches barcode '+code+'.':corrected?'Possible title match — check the cover.':'Select the matching title.'):'No matches. Edit the title or scan next.';
      multi.hidden=hits.length<2;
      for(const hit of hits){
        const row=button('','secondary result',()=>{
          if(queue.some(x=>x.id===hit.id&&x.kind===hit.kind))return;
          const queued={...hit,code};queue.push(queued);if(frames.length&&!multiple)pendingVisuals.set(queued,frames);code='';clearCode.hidden=true;lastKey=coverKey(term);
          draw();row.disabled=true;
          if(!multiple){resume();message.textContent='Queued '+hit.title+'. Scan the next case.';}
          else message.textContent='Queued '+hit.title+'. Select more or scan next.';
        });
        row.disabled=queue.some(x=>x.id===hit.id&&x.kind===hit.kind);
        if(hit.poster){const poster=el('img');poster.alt='';poster.src=hit.poster;row.append(poster);}
        row.append(el('span','',hit.title+' · '+hit.category));results.append(row);
      }
    }catch{if(ticket===lookup&&dialog.open)message.textContent='TMDB unavailable. Try again or scan next.';}
  }
  function showReview(){lookup++;resetReadings();manualVisual=[];updatePanel('review');draw();message.textContent='Review your queued titles.';}
  function draw(){
    reviewButton.textContent='Review ('+queue.length+')';reviewButton.disabled=!queue.length;
    review.replaceChildren();
    const fresh=readableCollectionForDiscovery();
    group.hidden=panelMode!=='review'||queue.filter(x=>x.kind==='movie').length<2;
    channels.wrap.hidden=panelMode!=='review'||!queue.some(x=>x.kind==='show');
    footer.hidden=panelMode!=='review'||!queue.length;
    for(const hit of queue){
      const line=el('div','buttons');
      line.append(el('span','',hit.title+' · '+hit.category+(fresh&&discoveryDuplicate(hit,fresh)?' · Already saved':'')),
        button('Remove','secondary',()=>{queue.splice(queue.indexOf(hit),1);pendingVisuals.delete(hit);draw();}));
      review.append(line);
    }
    if(queue.length)review.append(el('p','','New titles will be marked Owned. Existing titles keep their current status.'));
  }
  async function commit() {
    stopCamera();
    const ticket=++generation;
    const selected=queue.slice();
    const name=group.hidden?'':group.value.trim();
    const status=el('p','','Checking titles…');
    footer.prepend(status);
    dialog.querySelectorAll('input,button').forEach(control=>control.disabled=true);
    close.disabled=false;
    status.scrollIntoView({block:'nearest'});
    try {
      const snapshot=readableCollectionForDiscovery();
      if(!snapshot) throw Error('Library unavailable.');
      const details=[];
      for(const hit of selected) {
        if(ticket!==generation) return;
        if(discoveryDuplicate(hit,snapshot)) {details.push(null);continue;}
        const info=await ClassicMetadata.request(hit.kind==='show'?'/tv/details':'/movie/details',{id:hit.id});
        if(Number(info.id)!==Number(hit.id)) throw Error('Check the selected title.');
        details.push(info);
      }
      if(ticket!==generation || !dialog.open) return;
      const next=JSON.parse(JSON.stringify(readableCollectionForDiscovery()));
      if(!next) throw Error('Library unavailable.');
      const members=new Set();
      let added=0;
      selected.forEach((hit,i)=>{
        const existing=existingTitle(hit,next);
        if(!existing && !details[i]) throw Error('Library changed. Review again.');
        const id=existing?.id ?? appendDiscovery(next,hit,details[i],channels.select.value,true);
        if(!existing) added++;
        if(hit.kind==='movie') members.add((existing?.parentId!=null?'child:':'item:')+id);
        if(hit.code) {
          next.scanCodes ||= {};
          next.scanCodes[hit.code]=hit.title;
        }
      });
      if(name) {
        next.customCollections ||= [];
        if(next.customCollections.some(c=>c.type==='movie' && norm(c.name)===norm(name)))
          throw Error('That collection name is in use. Choose another name.');
        next.customCollections.push({id:uid(),type:'movie',name,cover:'',description:'',members:[...members]});
      }
      if(!persistCollection(next)) throw Error('Save failed.');
      if(visual)for(const hit of selected){const frames=pendingVisuals.get(hit);if(frames)visual.learn(hit,frames);}
      render();
      rememberPlace();
      dialog.classList.remove('scanner-live');
      dialog.replaceChildren(el('h2','','Review complete'),el('p','',added+' added · '+(selected.length-added)+' already saved'),button('Done','',()=>dialog.close()));
    } catch(error) {
      status.remove();
      dialog.querySelectorAll('input,button').forEach(control=>control.disabled=false);
      footer.prepend(el('p','',error.message+' Try again.'));
      cameraStart.hidden=false;
    }
  }
  updatePanel('');draw();dialog.showModal();startCamera();
}
