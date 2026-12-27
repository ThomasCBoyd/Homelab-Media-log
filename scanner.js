// Ventura 1.3. Photos stay on this device. Only reviewed queries go to TMDB.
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

async function readMediaPhoto(file, barcode) {
  const image = new Image();
  image.src = URL.createObjectURL(file);
  try {
    await image.decode();
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 1800 / Math.max(image.width, image.height));
    canvas.width = Math.round(image.width * scale);
    canvas.height = Math.round(image.height * scale);
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
    if (barcode) {
      if (window.BarcodeDetector) {
        const codes = await new BarcodeDetector().detect(canvas).catch(() => []);
        const code = codes.find(c => /^\d{8,14}$/.test(c.rawValue));
        if (code) return code.rawValue;
      }
      const zxing = await scanLibrary('ZXing', '@zxing/library@0.21.3/umd/index.min.js');
      const result = await new zxing.BrowserMultiFormatReader().decodeFromImageElement(image);
      if (!/^\d{8,14}$/.test(result.getText())) throw Error('Unreadable code');
      return result.getText();
    }
    const worker=await coverReader();
    try {return await readCoverTitle(worker,canvas);}
    finally {await worker.terminate();}
  } finally { URL.revokeObjectURL(image.src); }
}

function openMediaScanner() {
  if (document.getElementById('mediaScan')) return;
  const dialog = el('dialog');
  dialog.id = 'mediaScan';
  dialog.setAttribute('aria-label', 'Scan media');
  document.body.append(dialog);
  const queue = [];
  let mode = 'Cover', code = '', generation = 0;
  const heading = el('div','buttons');
  heading.append(el('h2','','Scan Media'),button('Close','secondary',()=>dialog.close()));
  const tabs = el('div','buttons'), photos = el('div','buttons');
  const message = el('p');
  message.setAttribute('role','status');
  const query = el('input'), results = el('div'), review = el('div');
  query.type = 'text';
  query.placeholder = 'Movie or TV show title';
  query.setAttribute('aria-label','Title to search');
  const search = button('Find matches','',find);
  const actions = el('div','buttons');
  actions.append(search);
  const group = el('input');
  group.type = 'text';
  group.placeholder = 'Optional movie collection name';
  group.setAttribute('aria-label',group.placeholder);
  const channels = channelSelector(null);
  const save = button('Add as Owned','',commit);
  const footer = el('div','buttons');
  footer.append(save);
  dialog.append(heading,tabs,photos,message,query,actions,results,review,group,channels.wrap,footer);
  const preview = el('div');
  preview.className='camera-preview';
  photos.classList.add('camera-controls');
  message.className='camera-message';
  const video = el('video');
  video.muted = true;
  video.playsInline = true;
  video.autoplay=true;
  const guide = el('div');
  guide.className='camera-guide';
  preview.append(video,guide);
  preview.hidden = true;
  dialog.insertBefore(preview,photos);
  const live = button('Scan live','',()=>preview.hidden ? startCamera() : stopCamera());
  const useTitle=button('Use title','',()=>find());
  useTitle.hidden=true;
  let cameraWorker;
  function stopCamera(keepReader=false){
    generation++;
    video.srcObject?.getTracks().forEach(track=>track.stop());
    video.srcObject=null;
    if(keepReader!==true){
      cameraWorker?.terminate();
      cameraWorker=null;
    }
    dialog.classList.remove('scanning');
    useTitle.hidden=true;
    preview.hidden=true;
    live.textContent='Scan live';
    if(dialog.open) message.textContent='Scan stopped. You can edit the title below.';
  }
  function pauseCamera(){
    if(document.hidden && (!preview.hidden || cameraWorker)) stopCamera();
  }
  document.addEventListener('visibilitychange',pauseCamera);
  window.addEventListener('pagehide',stopCamera);
  dialog.onclose=()=>{
    stopCamera();
    document.removeEventListener('visibilitychange',pauseCamera);
    window.removeEventListener('pagehide',stopCamera);
    dialog.remove();
  };
  async function startCamera(){
    const ticket=++generation;
    const active=()=>ticket===generation && dialog.open;
    dialog.classList.add('scanning');
    dialog.scrollTop=0;
    useTitle.hidden=false;
    useTitle.disabled=true;
    preview.hidden=false;
    live.textContent='Stop scan';
    results.replaceChildren();
    query.value='';
    message.textContent='Allow camera access to scan the title.';
    try {
      const stream=await navigator.mediaDevices.getUserMedia({
        video:{facingMode:{ideal:'environment'},width:{ideal:1280},height:{ideal:720},frameRate:{ideal:30}},audio:false
      });
      if(!active()){stream.getTracks().forEach(track=>track.stop());return;}
      video.srcObject=stream;
      stream.getVideoTracks()[0].onended=()=>{
        if(active()) stopCamera();
      };
      await video.play();
      if(!active()) return;
      message.textContent='Center the title in the gold frame. Loading text reader…';
      const worker=cameraWorker || await coverReader();
      if(!active()){worker.terminate();return;}
      cameraWorker=worker;
      const frame=el('canvas');
      const ctx=frame.getContext('2d',{alpha:false});
      const readings=[];
      const deadline=performance.now()+30000;
      let nextRead=0;
      while(active() && performance.now()<deadline){
        await new Promise(resolve=>setTimeout(resolve,Math.max(16,nextRead-performance.now())));
        if(!active()) return;
        if(video.readyState<2 || !video.videoWidth || !video.clientWidth) continue;
        // Map the visible guide back through the centered object-fit crop.
        const scale=Math.max(video.clientWidth/video.videoWidth,video.clientHeight/video.videoHeight);
        const w=guide.clientWidth/scale;
        const h=guide.clientHeight/scale;
        if(!w || !h) continue;
        const width=Math.min(960,Math.round(w));
        const height=Math.round(width*h/w);
        if(frame.width!==width || frame.height!==height){
          frame.width=width;
          frame.height=height;
          ctx.filter='grayscale(1) contrast(1.5)';
        }
        ctx.drawImage(video,(video.videoWidth-w)/2,(video.videoHeight-h)/2,w,h,0,0,width,height);
        nextRead=performance.now()+160;
        const title=await readCoverTitle(worker,frame);
        if(!active()) return;
        const key=ClassicMetadata.normalize(title);
        if(key.length>=2){
          query.value=title;
          useTitle.disabled=false;
          if(readings.includes(key)){
            stopCamera(true);
            await find();
            return;
          }
        }
        readings.push(key);
        if(readings.length>2) readings.shift();
        message.textContent=query.value?'Hold steady · '+query.value:'Center the title inside the gold frame.';
      }
      if(active()){
        stopCamera();
        message.textContent='Couldn’t get a steady match. Edit the title or scan again.';
      }
    } catch(error){
      if(!active()) return;
      const opened=!!video.srcObject;
      stopCamera();
      message.textContent=opened?'Text reader unavailable. Check your connection or enter the title.':
        'Camera unavailable. Allow camera access in Safari, choose a photo, or enter the title.';
    }
  }

  function setMode(next) {
    stopCamera();
    mode = next;
    photos.replaceChildren(mode==='Barcode'?button('Take photo','',()=>pick(true)):live,button('Choose photo','secondary',()=>pick(false)),useTitle);
    tabs.replaceChildren();
    for (const name of ['Cover','Barcode','Batch']) {
      const tab = button(name,name===mode?'':'secondary',()=>setMode(name));
      tab.setAttribute('aria-pressed',String(name===mode));
      tabs.append(tab);
    }
    message.textContent = mode==='Barcode'?'Photograph the barcode straight on.':
      mode==='Batch'?'Scan each cover and select its match. Review the batch below.':
      'Tap Scan live and hold the title in the gold frame. A steady reading searches TMDB.';
    results.replaceChildren();
    query.value = '';
  }
  function pick(camera) {
    if(!preview.hidden) stopCamera();
    const input = el('input');
    input.type = 'file';
    input.accept = 'image/*';
    if (camera) input.setAttribute('capture','environment');
    const ticket = ++generation;
    input.onchange = async () => {
      if (!input.files.length || ticket!==generation) return;
      results.replaceChildren();
      if(mode==='Barcode') code='';
      query.value = '';
      message.textContent = 'Reading photo on your device…';
      try {
        const value = await readMediaPhoto(input.files[0],mode==='Barcode');
        if (ticket!==generation) return;
        if (!value) throw Error('No text');
        if (mode==='Barcode') {
          code = value;
          const known = readableCollectionForDiscovery()?.scanCodes?.[code];
          if (known) {
            message.textContent = code+' · Previously scanned: '+known;
            query.value = known;
          } else {
            message.textContent = 'New barcode '+code+'. Enter the title or scan its cover to pair it.';
            const link = el('a','','Look up '+code+' on UPCitemdb ↗');
            link.href = 'https://www.upcitemdb.com/upc/'+code;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.style.color = '#ffd15a';
            results.append(link);
          }
        } else {
          query.value = value;
          message.textContent = 'Check the title. For a box set, search the franchise and select the included movies.';
        }
      } catch {
        if (ticket===generation) message.textContent = 'Could not read this photo. Try a closer photo or enter the title below.';
      }
    };
    input.click();
  }

  query.oninput = () => { if(!preview.hidden) stopCamera(); generation++; results.replaceChildren(); };
  query.onkeydown = event => { if(event.key==='Enter') find(); };
  async function find() {
    if(!preview.hidden) stopCamera();
    const term = query.value.trim();
    if (term.length<2) {message.textContent='Enter at least two characters.';return;}
    const ticket = ++generation;
    results.replaceChildren();
    message.textContent = 'Searching TMDB…';
    try {
      const hits = await ClassicMetadata.discover(term);
      if(ticket!==generation) return;
      message.textContent = hits.length?'Select each matching title to review.':'No matches. Try a shorter title.';
      for (const hit of hits) {
        const row = button('','secondary result',()=>{
          if(queue.some(x=>x.id===hit.id && x.kind===hit.kind)) return;
          queue.push({...hit,code});
          code = '';
          draw();
          message.textContent = 'Selected '+hit.title+'. Review below or scan another box.';
          row.disabled=true;
          if(mode==='Batch') results.replaceChildren();
          review.scrollIntoView({block:'nearest'});
        });
        if(hit.poster) {
          const poster=el('img');
          poster.alt='';
          poster.src=hit.poster;
          row.append(poster);
        }
        row.append(el('span','',hit.title+' · '+hit.category));
        results.append(row);
      }
    } catch { if(ticket===generation) message.textContent='TMDB unavailable. Check your connection and try again.'; }
  }
  function draw() {
    review.replaceChildren();
    const fresh=readableCollectionForDiscovery();
    group.hidden=queue.filter(x=>x.kind==='movie').length<2;
    channels.wrap.hidden=!queue.some(x=>x.kind==='show');
    footer.hidden=!queue.length;
    if(!queue.length) return;
    review.append(el('h3','','Review selections'));
    for(const hit of queue) {
      const line=el('div','buttons');
      const existing=fresh && discoveryDuplicate(hit,fresh);
      line.append(el('span','',hit.title+' · '+hit.category+(existing?' · Already saved':'')),
        button('Remove','secondary',()=>{queue.splice(queue.indexOf(hit),1);results.replaceChildren();draw()}));
      review.append(line);
    }
    review.append(el('p','','New titles will be marked Owned. Existing titles keep their current status.'));
    save.textContent='Confirm selections';
  }
  async function commit() {
    if(!preview.hidden) stopCamera();
    const ticket=++generation;
    const selected=queue.slice();
    const name=group.hidden?'':group.value.trim();
    const status=el('p','','Checking titles…');
    footer.prepend(status);
    dialog.querySelectorAll('input,button').forEach(control=>control.disabled=true);
    heading.querySelector('button').disabled=false;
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
      dialog.replaceChildren(el('h2','','Review complete'),el('p','',added+' added · '+(selected.length-added)+' already saved'),button('Done','',()=>dialog.close()));
    } catch(error) {
      status.remove();
      dialog.querySelectorAll('input,button').forEach(control=>control.disabled=false);
      footer.prepend(el('p','',error.message+' Try again.'));
    }
  }
  setMode(mode);
  draw();
  dialog.showModal();
}
