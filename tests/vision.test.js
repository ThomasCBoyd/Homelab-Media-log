const {test}=require('node:test');
const assert=require('node:assert/strict');
const load=()=>import('../functions/api/scan-cover.js');
const key='test-scan-private-key-12345678';
const image=new Uint8Array([255,216,255,224,1,2,255,217]);
const url='https://tvland.example/api/scan-cover';
const post=(options={})=>new Request(url,{method:'POST',headers:{Origin:'https://tvland.example','Content-Type':'image/jpeg',Authorization:'Bearer '+key,...options.headers},body:options.body||image});
test('vision endpoint refuses unconfigured, unauthenticated and cross-origin requests without inference',async()=>{
 const {onRequest}=await load();let calls=0;const env={SCAN_ACCESS_KEY:key,AI:{run:async()=>{calls++;}}};
 assert.equal((await onRequest({request:post(),env:{}})).status,503);
 assert.equal((await onRequest({request:post({headers:{Authorization:'Bearer wrong'}}),env})).status,401);
 assert.equal((await onRequest({request:post({headers:{Origin:'https://other.example'}}),env})).status,403);
 assert.equal((await onRequest({request:post({body:new Uint8Array(400001)}),env})).status,400);
 assert.equal(calls,0);
 const status=await onRequest({request:new Request(url,{headers:{Authorization:'Bearer '+key}}),env});
 assert.deepEqual(await status.json(),{ready:true,authorized:true});
});
test('vision endpoint sends image and fixed prompt to model and returns only validated title fields',async()=>{
 const {onRequest}=await load();let call;
 const env={SCAN_ACCESS_KEY:key,AI:{run:async(...args)=>{call=args;return {choices:[{message:{content:JSON.stringify({title:'Fantastic Four: Rise of the Silver Surfer',year:2007,kind:'movie',confidence:'high',extra:'discard'})}}]};}}};
 const result=await onRequest({request:post(),env});
 assert.equal(result.status,200);
 assert.equal(call[0],'@cf/google/gemma-4-26b-a4b-it');
 assert.match(call[1].messages[0].content[1].image_url.url,/^data:image\/jpeg;base64,/);
 assert.deepEqual(await result.json(),{match:{title:'Fantastic Four: Rise of the Silver Surfer',year:2007,kind:'movie'}});
 assert.equal(result.headers.get('cache-control'),'no-store');
});
test('ambiguous output returns null and quota failure is reported',async()=>{
 const {onRequest,parseVisionResult}=await load();
 assert.equal(parseVisionResult({response:'{"title":"Rise","confidence":"low"}'}),null);
 assert.equal(parseVisionResult({response:'not JSON'}),null);
 const env={SCAN_ACCESS_KEY:key,AI:{run:async()=>{throw Error('daily quota exceeded');}}};
 assert.equal((await onRequest({request:post(),env})).status,429);
});
