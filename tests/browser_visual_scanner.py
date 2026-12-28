"""Chromium integration using a synthetic camera stream; no real device required."""
import io,json,os,time
from PIL import Image, ImageDraw
from playwright.sync_api import sync_playwright
BASE=os.environ.get('TVLAND_BASE','http://127.0.0.1:8765')
data={'channels':[],'items':[{'id':'m','title':'Artwork Fixture','type':'movie','owned':True}],
      'collectionChildren':[],'movieDetails':{'m':{'tmdbId':42,'year':'2020','poster':'https://image.tmdb.org/t/p/w500/art.jpg'}},'showDetails':{}}
img=Image.new('RGB',(400,600),'#f0b414');ImageDraw.Draw(img).rectangle((200,0,399,599),fill='#2335d0')
buf=io.BytesIO();img.save(buf,format='PNG')
with sync_playwright() as p:
 browser=p.chromium.launch(executable_path='/usr/bin/chromium',headless=True,args=['--no-sandbox'])
 context=browser.new_context(viewport={'width':390,'height':844},is_mobile=True,has_touch=True,service_workers='block')
 context.add_init_script("""
 localStorage.setItem('comcast-collection-v1',%s);
 window.BarcodeDetector=class {async detect(){return [];}};
 window.Tesseract={createWorker:async()=>({setParameters:async()=>{},recognize:async()=>({data:{lines:[]}}),terminate:async()=>{}})};
 navigator.mediaDevices.getUserMedia=async()=>{
   const canvas=document.createElement('canvas');canvas.width=400;canvas.height=600;
   const ctx=canvas.getContext('2d');function paint(){ctx.fillStyle='#f0b414';ctx.fillRect(0,0,200,600);ctx.fillStyle='#2335d0';ctx.fillRect(200,0,200,600);}
   paint();const stream=canvas.captureStream(15);const timer=setInterval(paint,60);
   for(const t of stream.getTracks()){const stop=t.stop.bind(t);t.stop=()=>{clearInterval(timer);stop()}}
   return stream;
 };
 """ % json.dumps(json.dumps(data)))
 context.route('https://image.tmdb.org/**',lambda route:route.fulfill(status=200,body=buf.getvalue(),content_type='image/png',headers={'Access-Control-Allow-Origin':'*'}))
 context.route('https://posters.thomasboydspam.workers.dev/**',lambda route:route.fulfill(status=200,json={'id':42,'title':'Artwork Fixture','year':'2020','poster':'https://image.tmdb.org/t/p/w500/art.jpg','results':[]},headers={'Access-Control-Allow-Origin':'*'}))
 page=context.new_page();errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
 page.goto(BASE)
 page.locator('#scanMedia').click()
 start=time.monotonic()
 page.get_by_text('Artwork match — confirm the title.',exact=True).wait_for(timeout=8000)
 print('Synthetic visual match: %.2f seconds'%(time.monotonic()-start))
 page.locator('#mediaScan .scanner-results button').first.click()
 page.get_by_role('button',name='Review (1)').click()
 page.get_by_role('button',name='Confirm selections').click()
 page.get_by_text('Review complete',exact=True).wait_for(timeout=5000)
 saved=page.evaluate("JSON.parse(localStorage.getItem('tv-land-visual-v1'))")
 assert saved['learned'][0]['hit']['id']==42
 assert len(saved['learned'][0]['frames'][0])==288
 assert not errors,errors
 print('PASS unified camera, poster artwork match without OCR, confirmation and learned variant')
 browser.close()
