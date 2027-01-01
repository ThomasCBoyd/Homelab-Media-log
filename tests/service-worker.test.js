const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const source=fs.readFileSync(require('node:path').join(__dirname,'../sw.js'),'utf8');
function fixture(network){
 const handlers={},calls=[];
 const cached=new Response('old shell');
 const cache={match:async(request,options)=>{calls.push(['cache',request.url||request,options]);return cached;}};
 const base='https://example.com/Homelab-Media-log/';
 const ctx={URL,Request,Response,Error,self:{location:{origin:'https://example.com'},registration:{scope:base},addEventListener:(name,handler)=>{handlers[name]=handler;}},
  caches:{open:async()=>cache},fetch:async(request,options)=>{calls.push(['network',options]);return network(request);}};
 vm.runInNewContext(source,ctx);
 const read=(path,mode='cors')=>{let promise;handlers.fetch({request:{method:'GET',url:base+path,mode},respondWith:value=>promise=value});return promise;};
 return {calls,read};
}
test('online app code and navigation use the network instead of stale shell cache',async()=>{
 for(const [path,mode] of [['scanner.js','cors'],['index.html','navigate']]){
  const f=fixture(()=>new Response('fresh shell'));
  assert.equal(await (await f.read(path,mode)).text(),'fresh shell');
  assert.equal(f.calls.length,1);
  assert.equal(f.calls[0][0],'network');
  assert.equal(f.calls[0][1].cache,'no-cache');
 }
});
test('offline navigation and scripts fall back to the precached shell',async()=>{
 const f=fixture(()=>{throw Error('offline');});
 assert.equal(await (await f.read('movie.html?id=7','navigate')).text(),'old shell');
 assert.equal(f.calls[0][0],'network');
 assert.equal(f.calls[1][0],'cache');
 assert.equal(f.calls[1][2].ignoreSearch,true);
});
test('server failure can use offline shell, but missing files do not return stale code',async()=>{
 const server=fixture(()=>new Response('unavailable',{status:503}));
 assert.equal(await (await server.read('scanner.js')).text(),'old shell');
 const missing=fixture(()=>new Response('missing',{status:404}));
 assert.equal((await missing.read('scanner.js')).status,404);
 assert.equal(missing.calls.length,1);
});
