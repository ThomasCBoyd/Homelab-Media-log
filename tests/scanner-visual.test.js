const {test}=require('node:test');
const assert=require('node:assert/strict');
const V=require('../scanner-visual.js');
const hit=(id,title,kind='movie')=>({id,title,kind,category:kind==='show'?'TV series':'Movie'});
function image(pattern,brightness=0){
 const out=new Uint8Array(8*12*4);for(let y=0;y<12;y++)for(let x=0;x<8;x++){
  let rgb=pattern(x,y).map(v=>Math.max(0,Math.min(255,v+brightness)));
  out.set([...rgb,255],4*(y*8+x));
 }return V.signature(out);
}
let a=image((x,y)=>x<4?[185,50,20]:[20,50,140]),
    aLit=image((x,y)=>x<4?[185,50,20]:[20,50,140],22),
    b=image((x,y)=>y<6?[40,190,75]:[30,25,120]),
    alternate=image((x,y)=>(x+y)%3?[225,175,50]:[30,10,155]),
    c=image((x,y)=>y%3===1?[230,90,50]:[15,150,205]);
test('recognizes related artwork despite lighting changes; rejects unrelated art',()=>{
 assert.ok(V.distance(a,aLit)<2);
 const records=[{hit:hit(1,'X-Men'),frames:[a]},{hit:hit(2,'Fantastic Four'),frames:[b]}];
 assert.equal(V.confident(V.rank([aLit],records)).hit.id,1);
 assert.equal(V.confident(V.rank([c],records)),null);
 assert.equal(V.signature(new Uint8Array(8*12*4).fill(120)),null);
});
test('same title can match multiple editions; competing identical artwork is ambiguous',()=>{
 const records=[{hit:hit(1,'Movie'),frames:[a]},{hit:hit(1,'Movie'),frames:[alternate]},{hit:hit(2,'Other'),frames:[b]}];
 assert.equal(V.confident(V.rank([alternate],records)).hit.id,1);
 assert.equal(V.rank([alternate],records).length,2);
 records.push({hit:hit(3,'Remake'),frames:[alternate]});
 assert.equal(V.confident(V.rank([alternate],records)),null);
});
test('confirmed artwork variants survive a new session; no raw photos are stored',()=>{
 let saved;const storage={getItem:()=>saved,setItem:(_,value)=>saved=value};
 const options={storage,createCanvas:()=>null,loadImage:async()=>null};
 let index=V.create(options);
 index.learn(hit(1,'X-Men'),[a]);index.learn(hit(1,'X-Men'),[alternate]);index.close();
 index=V.create(options);
 assert.equal(index.match([aLit]).hit.id,1);assert.equal(index.match([alternate]).hit.id,1);
 assert.equal(index.match([c]),null);
 assert.equal(JSON.parse(saved).learned.length,2);
 assert.equal(JSON.parse(saved).learned[0].frames[0].length,288);
});
test('catalog extracts all available poster variants including TV seasons with safe URLs',()=>{
 const data={items:[{id:'m',type:'movie',title:'Film'},{id:'s',type:'show',title:'Series'}],
  movieDetails:{m:{tmdbId:1,tmdb:{images:{posters:[{file_path:'/alternate.jpg'},{file_path:'/international.jpg'}]},poster:'/main.jpg'}}},
  showDetails:{s:{tmdbId:2,tmdb:{poster:'/show.jpg',seasons:[{poster_path:'/s1.jpg'},{poster_path:'/s2.jpg'}]}}}};
 const entries=V.catalog(data,{m:'https://image.tmdb.org/t/p/w500/custom.jpg'});
 assert.equal(entries[0].urls.length,4);
 assert.equal(entries[1].urls.length,3);
 assert.equal(V.posterURL('https://evil.com/poster.jpg'),'');
});
test('network/tainted canvas failure falls back to no image match',async()=>{
 const index=V.create({createCanvas:()=>({getContext(){throw Error('blocked')}}),loadImage:async()=>{throw Error('offline')}});
 await index.preload([{hit:hit(1,'Movie'),urls:['/main.jpg']}]);
 assert.equal(index.match([a]),null);
 index.close();
});
