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

async function readCoverTitle(worker,canvas){
  const {data}=await worker.recognize(canvas);
  const lines=data.lines.map(line=>({
    text:line.text.replace(/\b(blu[- ]?ray|ultra hd|dvd|digital code|4k|complete series|season \d+|\d+[- ]film collection)\b/gi,' ')
      .replace(/[^\p{L}\p{N}’'&: -]/gu,' ').replace(/\s+/g,' ').trim(),
    height:line.bbox.y1-line.bbox.y0,
    confidence:line.confidence
  })).filter(line=>line.confidence>=40 && line.text.length>=2);
  const tallest=Math.max(...lines.map(line=>line.height));
  return lines.filter(line=>line.height>=tallest*0.6).slice(0,3).map(line=>line.text).join(' ');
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
  let code='',generation=0,lookup=0,panelMode='',lastKey='',lastCode='',stable='',streak=0,multiple=false;
  let cameraWorker,cameraStream,scanEpoch=0;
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
  function resetReadings(){stable='';streak=0;scanEpoch++;}
  function resume(){
    lookup++;resetReadings();code='';clearCode.hidden=true;query.value='';results.replaceChildren();
    multi.hidden=true;multiple=false;multi.textContent='Select multiple';multi.setAttribute('aria-pressed','false');
    updatePanel('');message.textContent=cameraStream?'Point at the next cover or barcode.':'Enable the camera or search.';
  }
  function openManual(){
    resetReadings();lookup++;updatePanel('matches');message.textContent='Search by title or choose a photo.';query.focus();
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
    stopCamera();document.removeEventListener('visibilitychange',pauseCamera);
    window.removeEventListener('pagehide',stopCamera);dialog.remove();
  };
  function frameReader(){
    const canvas=el('canvas'),ctx=canvas.getContext('2d',{alpha:false,willReadFrequently:true});
    return (limit,filter='none')=>{
      if(video.readyState<2||!video.videoWidth||!video.clientWidth||!guide.clientWidth) return null;
      const scale=Math.max(video.clientWidth/video.videoWidth,video.clientHeight/video.videoHeight);
      const w=guide.clientWidth/scale,h=guide.clientHeight/scale;
      const width=Math.min(limit,Math.round(w)),height=Math.round(width*h/w);
      if(!width||!height)return null;
      if(canvas.width!==width||canvas.height!==height){canvas.width=width;canvas.height=height;}
      ctx.filter=filter;ctx.drawImage(video,(video.videoWidth-w)/2,(video.videoHeight-h)/2,w,h,0,0,width,height);
      return canvas;
    };
  }
  async function startCamera(){
    if(cameraStream)return;
    const ticket=++generation,active=()=>ticket===generation&&dialog.open;
    cameraStart.hidden=true;message.textContent='Opening camera…';
    try{
      const stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'},width:{ideal:1280},height:{ideal:720},frameRate:{ideal:30}},audio:false});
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
      coverReader().then(async worker=>{
        if(!active()){await worker.terminate();return;}
        cameraWorker=worker;
        while(active()){
          await tick(280);if(!active()||panelMode)continue;
          const canvas=coverFrame(960,'grayscale(1) contrast(1.35)'),epoch=scanEpoch;
          if(!canvas)continue;
          const title=await readCoverTitle(worker,canvas);
          if(!active()||epoch!==scanEpoch||panelMode)continue;
          const key=ClassicMetadata.normalize(title);
          if(key.length<2){stable='';streak=0;continue;}
          streak=key===stable?streak+1:1;stable=key;
          if(key===lastKey){
            if(!code)message.textContent='Move to the next case.';
            continue;
          }
          if(streak>=2){lastKey=key;await find(title);}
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
    if(known){lastKey=ClassicMetadata.normalize(known);find(known);return;}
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
        const canvas=el('canvas'),scale=Math.min(1,1800/Math.max(image.width,image.height));
        canvas.width=Math.round(image.width*scale);canvas.height=Math.round(image.height*scale);
        canvas.getContext('2d').drawImage(image,0,0,canvas.width,canvas.height);
        const detect=await barcodeReader(),value=await detect(canvas);
        if(ticket!==lookup||!dialog.open)return;
        if(value){handleCode(value);if(panelMode==='matches'&&!readableCollectionForDiscovery()?.scanCodes?.[value]){
          results.replaceChildren();
          const link=el('a','','Look up barcode '+value+' ↗');link.href='https://www.upcitemdb.com/upc/'+value;link.target='_blank';link.rel='noopener noreferrer';results.append(link);
        }return;}
        const worker=await coverReader();
        try{const title=await readCoverTitle(worker,canvas);if(ticket===lookup&&dialog.open&&title)await find(title);}
        finally{await worker.terminate();}
      }catch{if(ticket===lookup&&dialog.open)message.textContent='Could not read photo. Try another or search by title.';}
      finally{URL.revokeObjectURL(image.src);}
    };
    input.click();
  }
  query.oninput=()=>{lookup++;results.replaceChildren();};
  query.onkeydown=event=>{if(event.key==='Enter')find(query.value);};
  async function find(value){
    const term=value.trim();if(term.length<2)return;
    resetReadings();const ticket=++lookup;
    updatePanel('matches');query.value=term;results.replaceChildren();multi.hidden=true;
    message.textContent='Searching TMDB…';
    try{
      const hits=await ClassicMetadata.discover(term);
      if(ticket!==lookup||!dialog.open)return;
      message.textContent=hits.length?(code?'Confirm the cover matches barcode '+code+'.':'Select the matching title.'):'No matches. Edit the title or scan next.';
      multi.hidden=hits.length<2;
      for(const hit of hits){
        const row=button('','secondary result',()=>{
          if(queue.some(x=>x.id===hit.id&&x.kind===hit.kind))return;
          queue.push({...hit,code});code='';clearCode.hidden=true;lastKey=ClassicMetadata.normalize(term);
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
