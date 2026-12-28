// Ventura 1.3. Cloud vision analyzes individual cropped covers; barcodes stay local.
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

// Live cover images are sent only after the user connects the private vision key.
// Barcodes remain local. Camera frames are not saved or sent continuously.
const VISION_KEY='tvland-vision-access-v1';
const VISION_ENDPOINT='/api/scan-cover';
function coverKey(title){return ClassicMetadata.normalize(title)
  .replace(/\b(one|two|three|four|five|six|seven|eight|nine|ten)\b/g,x=>String(['one','two','three','four','five','six','seven','eight','nine','ten'].indexOf(x)+1))
  .replace(/\s/g,'');}
function visionHits(hits,match){
  const exact=hits.filter(hit=>[hit.title,hit.originalTitle].some(name=>name&&coverKey(name)===coverKey(match.title)));
  return exact.sort((a,b)=>((b.kind===match.kind?4:0)+(Number(b.year)===match.year?2:0))-((a.kind===match.kind?4:0)+(Number(a.year)===match.year?2:0)));
}
function frameFingerprint(canvas,sample){
  const ctx=sample.getContext('2d',{willReadFrequently:true});
  sample.width=16;sample.height=24;ctx.drawImage(canvas,0,0,16,24);
  const {data}=ctx.getImageData(0,0,16,24),values=new Uint8Array(384);
  let sum=0,sum2=0;
  for(let i=0;i<values.length;i++){
    const v=Math.round(.299*data[i*4]+.587*data[i*4+1]+.114*data[i*4+2]);
    values[i]=v;sum+=v;sum2+=v*v;
  }
  return {values,contrast:Math.sqrt(Math.max(0,sum2/384-(sum/384)**2))};
}
function frameDistance(a,b){
  if(!a||!b)return Infinity;
  let sum=0;for(let i=0;i<a.values.length;i++)sum+=Math.abs(a.values[i]-b.values[i]);
  return sum/a.values.length;
}
function toScanJPEG(canvas){
  return new Promise((resolve,reject)=>canvas.toBlob(blob=>{
    if(!blob||blob.size>400000)reject(Error('Image too large'));else resolve(blob);
  },'image/jpeg',.72));
}
async function requestVision(canvas,key,signal){
  const blob=await toScanJPEG(canvas);
  const result=await fetch(VISION_ENDPOINT,{method:'POST',headers:{'Content-Type':'image/jpeg',Authorization:'Bearer '+key},body:blob,signal,cache:'no-store'});
  if(!result.ok){const error=Error('AI unavailable');error.status=result.status;throw error;}
  return (await result.json()).match;
}

// One stream for barcodes and cloud vision. Run native detection when available;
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
  let cameraStream,scanEpoch=0,visionController,visionReady=false,visionKey='',lastSent=null,stableFrame=null,stableCount=0,visionBusy=false,visionBlocked=false;
  try{visionKey=localStorage.getItem(VISION_KEY)||'';}catch{}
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
  const connect=button('Connect AI','secondary',connectVision);
  connect.hidden=true;
  const retry=button('Try again','secondary',()=>{lastSent=null;stableFrame=null;stableCount=0;message.textContent='Hold the cover steady.';});
  retry.hidden=true;
  const reviewButton=button('Review (0)','',showReview);
  reviewButton.disabled=true;
  controls.append(manual,clearCode,cameraStart,connect,retry,reviewButton);
  const panel=el('section','scanner-panel'); panel.hidden=true;
  const panelHead=el('div','buttons');
  const panelTitle=el('h3','','Matches');
  const next=button('Scan next','secondary',resume);
  panelHead.append(panelTitle,next);
  const query=el('input');query.type='text';query.placeholder='Movie or TV show title';query.setAttribute('aria-label','Title to search');
  const search=button('Find matches','',()=>find(query.value));
  const choose=button('Choose photo','secondary',pick);
  const multi=button('Select multiple','secondary',()=>{
    multiple=!multiple;multi.textContent=multiple?'Single selection':'Select multiple';multi.setAttribute('aria-pressed',String(multiple));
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
  function resetReadings(){
    scanEpoch++;visionController?.abort();visionController=null;visionBusy=false;stableFrame=null;stableCount=0;retry.hidden=true;
  }
  function statusMessage(){return visionReady?'Point at a cover or barcode.':visionBlocked?'AI is unavailable. You can still scan barcodes or search.':'Connect AI to scan covers; barcodes are ready.';}
  async function checkVision(){
    try{
      const result=await fetch(VISION_ENDPOINT,{headers:visionKey?{Authorization:'Bearer '+visionKey}:{},cache:'no-store'});
      const state=await result.json();
      if(!dialog.open)return;
      visionReady=Boolean(result.ok&&state.ready&&state.authorized);visionBlocked=false;
      connect.hidden=visionReady||!state.ready;
      if(!panelMode&&!code)message.textContent=state.ready?statusMessage():'AI setup is required in Cloudflare. Barcode and search are available.';
    }catch{if(dialog.open&&!panelMode&&!code)message.textContent='AI setup is required. Barcode and search are available.';}
  }
  async function connectVision(){
    const entered=prompt('Enter your private TV Land scanner key. It will be saved on this device. Cropped covers will be sent to Cloudflare AI for identification.',visionKey);
    if(!entered)return;
    visionKey=entered.trim();
    try{localStorage.setItem(VISION_KEY,visionKey);}catch{}
    lastSent=null;resetReadings();await checkVision();
  }
  function resume(){
    lookup++;resetReadings();code='';clearCode.hidden=true;query.value='';results.replaceChildren();
    multi.hidden=true;multiple=false;multi.textContent='Select multiple';multi.setAttribute('aria-pressed','false');
    updatePanel('');message.textContent=cameraStream?statusMessage():'Enable the camera or search.';
  }
  function openManual(){
    resetReadings();lookup++;updatePanel('matches');message.textContent='Search by title or choose a photo.';query.focus();
  }
  function stopCamera(){
    generation++;lookup++;resetReadings();
    cameraStream?.getTracks().forEach(track=>track.stop());
    cameraStream=null;video.srcObject=null;
    cameraStart.hidden=false;
  }
  function pauseCamera(){
    if(document.hidden && cameraStream){stopCamera();message.textContent='Camera paused. Tap Enable camera to continue.';}
  }
  document.addEventListener('visibilitychange',pauseCamera);
  window.addEventListener('pagehide',stopCamera);
  dialog.onclose=()=>{
    stopCamera();document.removeEventListener('visibilitychange',pauseCamera);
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
      if(!panelMode)message.textContent=statusMessage();
      // Barcode detection remains independent of cloud vision.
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
      const sample=el('canvas');
      checkVision();
      (async()=>{
        while(active()){
          await tick(250);
          if(!active()||panelMode||!visionReady||visionBusy||visionBlocked)continue;
          const canvas=coverFrame(240,'none',{pad:.04});
          if(!canvas)continue;
          let fingerprint;
          try{fingerprint=frameFingerprint(canvas,sample);}catch{continue;}
          if(fingerprint.contrast<12){stableFrame=null;stableCount=0;continue;}
          const distance=frameDistance(fingerprint,stableFrame);
          stableCount=distance<9?stableCount+1:0;stableFrame=fingerprint;
          if(stableCount<2||frameDistance(fingerprint,lastSent)<15)continue;
          const image=coverFrame(800,'none',{pad:.05,minWidth:640});
          if(!image)continue;
          lastSent=fingerprint;stableCount=0;
          identifyCover(image);
        }
      })().catch(()=>{if(active()&&!panelMode)message.textContent='AI vision unavailable; use Search or barcode.';});
    }catch{
      if(!active())return;
      stopCamera();message.textContent='Camera unavailable. Allow access, or use Search to choose a photo.';
    }
  }
  function handleCode(value){
    lastCode=value;code=value;clearCode.hidden=false;resetReadings();
    const known=readableCollectionForDiscovery()?.scanCodes?.[value];
    if(known){lastKey=coverKey(known);find(known);return;}
    lastSent=null;
    message.textContent='Barcode '+value+' read. Turn the same case to its cover.';
  }
  function pick(){
    const input=el('input');input.type='file';input.accept='image/*';
    input.onchange=async()=>{
      if(!input.files.length||!dialog.open)return;
      const ticket=++lookup;
      message.textContent='Reading photo…';
      const image=new Image();image.src=URL.createObjectURL(input.files[0]);
      try{
        await image.decode();
        const canvas=el('canvas'),scale=Math.min(1,1050/Math.max(image.width,image.height));
        canvas.width=Math.round(image.width*scale);canvas.height=Math.round(image.height*scale);
        canvas.getContext('2d').drawImage(image,0,0,canvas.width,canvas.height);
        const detect=await barcodeReader(),value=await detect(canvas);
        if(ticket!==lookup||!dialog.open)return;
        if(value){handleCode(value);if(panelMode==='matches'&&!readableCollectionForDiscovery()?.scanCodes?.[value]){
          results.replaceChildren();
          const link=el('a','','Look up barcode '+value+' ↗');link.href='https://www.upcitemdb.com/upc/'+value;link.target='_blank';link.rel='noopener noreferrer';results.append(link);
        }return;}
        if(!visionReady){message.textContent='Connect AI to identify covers or enter the title.';return;}
        await identifyCover(canvas,true);
      }catch{if(ticket===lookup&&dialog.open)message.textContent='Could not read photo. Try another or search by title.';}
      finally{URL.revokeObjectURL(image.src);}
    };
    input.click();
  }
  query.oninput=()=>{lookup++;results.replaceChildren();};
  query.onkeydown=event=>{if(event.key==='Enter')find(query.value);};
  async function identifyCover(canvas,manualPhoto=false){
    const epoch=scanEpoch,ticket=lookup,controller=new AbortController();
    visionController=controller;visionBusy=true;retry.hidden=true;
    const timeout=setTimeout(()=>controller.abort(),10000);
    const current=()=>dialog.open&&epoch===scanEpoch&&ticket===lookup&&(!panelMode||manualPhoto);
    message.textContent='Recognizing cover…';
    try{
      const match=await requestVision(canvas,visionKey,controller.signal);
      if(!current())return;
      if(!match?.title){message.textContent='Cover not recognized. Reposition it or try again.';retry.hidden=manualPhoto;return;}
      message.textContent='Verifying '+match.title+'…';
      const exact=visionHits(await ClassicMetadata.discover(match.title,undefined,match.kind),match);
      if(!current())return;
      if(!exact.length){message.textContent='No verified title. Reposition the cover or search.';retry.hidden=manualPhoto;return;}
      const unqueued=exact.filter(hit=>!queue.some(x=>x.id===hit.id&&x.kind===hit.kind));
      if(!unqueued.length){message.textContent='Already queued. Move to the next cover.';return;}
      lastKey=coverKey(match.title);await find(match.title,unqueued,true);
    }catch(error){
      if(!current())return;
      if(error.status===401||error.status===403){visionReady=false;connect.hidden=false;message.textContent='Reconnect your AI scanner key.';}
      else if(error.status===429){visionBlocked=true;message.textContent='AI daily limit or rate limit reached. Barcode and search still work.';}
      else if(error.status===503){visionReady=false;message.textContent='AI setup is required in Cloudflare.';}
      else{message.textContent='AI unavailable. Try again or search.';retry.hidden=manualPhoto;}
    }finally{
      clearTimeout(timeout);
      if(visionController===controller){visionController=null;visionBusy=false;}
    }
  }
  async function find(value,verifiedHits,corrected=false){
    const term=value.trim();if(term.length<2)return;
    resetReadings();const ticket=++lookup;
    updatePanel('matches');query.value=term;results.replaceChildren();multi.hidden=true;
    message.textContent='Searching TMDB…';
    try{
      const hits=verifiedHits||await ClassicMetadata.discover(term);
      if(ticket!==lookup||!dialog.open)return;
      message.textContent=hits.length?(code?'Confirm the cover matches barcode '+code+'.':corrected?'AI identified this cover — confirm the title.':'Select the matching title.'):'No matches. Edit the title or scan next.';
      multi.hidden=hits.length<2;
      for(const hit of hits){
        const row=button('','secondary result',()=>{
          if(queue.some(x=>x.id===hit.id&&x.kind===hit.kind))return;
          queue.push({...hit,code});code='';clearCode.hidden=true;lastKey=coverKey(term);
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
  function showReview(){lookup++;resetReadings();updatePanel('review');draw();message.textContent='Review your queued titles.';}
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
        button('Remove','secondary',()=>{queue.splice(queue.indexOf(hit),1);draw();}));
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
