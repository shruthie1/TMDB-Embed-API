'use strict';
// Prod VM1 2026-12-24 [80ec579d] 1417487: Nexus took 10331 ms inside the
// fan-out against its 8000 ms cut. Alone from the VM (05:01 UTC) the same
// title took 3887 ms: catalog 1498, token 354, extract 688, 7 file checks in
// parallel 624, then the 2 HLS servers one after the other, 346 + 337 ms,
// both answering "OK" (2 bytes). The HLS checks do not depend on the files:
// they run beside them (still one after the other: a quota answer stops the
// rest). Every row is still checked; none is dropped unread.
const test=require('node:test');
const assert=require('node:assert/strict');
const nexus=require('../providers/nexus');
const original={...nexus._deps};
test.afterEach(()=>{Object.assign(nexus._deps,original);nexus._reset();});
const KEY='nexus-super-secret-key-999';
const enc=(s)=>Buffer.from(s,'utf8').map((b,i)=>b^KEY.charCodeAt(i%KEY.length)).toString('hex');
const sleep=(ms)=>new Promise((r)=>setTimeout(r,ms));
const MEDIA_MS=200;
const MASTER='#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Telugu",LANGUAGE="te",URI="te.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=1280x720,AUDIO="a"\nv.m3u8\n';
function stub(hls){
 nexus._deps.catalog=async()=>({servers:[{name:'Nexus',url:'https://nexus.example/movie/1417487'}]});
 nexus._deps.read=async(url,options={})=>{
  if(options.method==='POST')return {status:200,text:'1:{"token":"t","nonce":"n","timestamp":1}'};
  if(url.includes('/api/extract?'))return {status:200,text:JSON.stringify({success:true,servers:[
   {id:'multi-audio',type:'mp4',quality:'360p',headers:{Referer:'https://mzfi.me/'},url:enc('https://bcdnxw.hakunaymatata.com/bt/hi.mp4?sign=a'),
    audioTracks:[{label:'Hindi',url:enc('https://bcdnxw.hakunaymatata.com/bt/hi.mp4?sign=a')},{label:'Telugu',url:enc('https://bcdnxw.hakunaymatata.com/bt/te.mp4?sign=a')}]},
   ...hls.map((h,i)=>({id:`hls${i}`,type:'hls',url:enc(h.url)}))]})};
  await sleep(MEDIA_MS);
  if(url.includes('hakunaymatata.com'))return {status:206,text:'\0\0\0\x20ftypisom',bytes:Buffer.from('\0\0\0\x20ftypisom','latin1')};
  const h=hls.find((x)=>x.url===url);
  return h?{status:200,text:h.body}:{status:404,text:''};
 };
}

test('HLS servers are checked beside the files, not after them',async()=>{
 stub([{url:'https://w1.example.workers.dev/a/m.m3u8',body:'OK'}]);
 // The call opens the learning store lazily (utils/upstreamBase -> utils/store):
 // 50-140 ms under load (2026-12-24, load avg 36), not a media round. Opened
 // before the clock starts, so the bound measures the rounds only.
 require('../utils/store').getStore();
 const t0=Date.now();
 const rows=await nexus.getNexusStreams('1417487','movie');
 const ms=Date.now()-t0;
 assert.equal(rows.length,2,'both files kept');
 assert.match(rows.upstreamError,/manifest format unavailable/,'dead HLS servers still reported');
 assert.ok(ms<MEDIA_MS*2,`one media round, not two: ${ms}ms`);
});

test('a live HLS server keeps its row, after the file rows',async()=>{
 stub([{url:'https://w1.example.workers.dev/a/m.m3u8',body:'OK'},{url:'https://hls.example/te/master.m3u8',body:MASTER}]);
 const rows=await nexus.getNexusStreams('1417487','movie');
 assert.equal(rows.length,3);
 assert.deepEqual(rows.slice(0,2).map((r)=>r.container),['mp4','mp4']);
 assert.equal(rows[2].url,'https://hls.example/te/master.m3u8');
});
