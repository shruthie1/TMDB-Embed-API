'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const gd=require('../lib/mmhub/gdDirectory');
const {resolveLinked}=require('../lib/mmhub/linkedResolver');
const page='https://streams.theneozen.com/embed/movie/tt39390582';
const context={tmdbId:'1709391',type:'movie',imdbId:'tt39390582'};
const html='let FinalID="tt39390582";let idType="imdbid";let myKey="public-page-key";let api_url="streams.theneozen.com";let player_base="pro.theneozen.com";';

test('published scheme-less GD hosts normalize to HTTPS and the next invocation starts independently',async()=>{
 const calls=[];
 const read=async(url,opts={})=>{calls.push({url,opts});return url.includes('/mymovieapi')
  ?{status:200,text:'[{"fileslug":"movie-file"}]'}
  :{status:200,text:JSON.stringify({sources:{a:'https://api.insertunit.ws/embed/imdb/'},mresult:{a:'tt39390582'}})};};
 for(let n=0;n<2;n++){
  const links=await gd.links(html,page,context,{read});
  assert.equal(links[0].url,'https://api.insertunit.ws/embed/imdb/tt39390582');
 }
 assert.equal(calls.length,4);
 assert.ok(calls[0].url.startsWith('https://streams.theneozen.com/mymovieapi?'));
 assert.equal(calls[1].url,'https://pro.theneozen.com/embedhelper2.php');
 assert.equal(calls[1].opts.headers.Referer,page);
 assert.equal(new URLSearchParams(calls[1].opts.body).get('sid'),'movie-file');
});

test('current GD host invokes the directory protocol and retains child tags and credentials',async()=>{
 const calls=[];
 const result=await resolveLinked(page,context,{provider:'gdmirror',display:'GD mirror',seedText:html,
  read:async(url)=>{calls.push(url);return url.includes('/mymovieapi')
   ?{status:200,text:'[{"fileslug":"movie-file"}]'}
   :{status:200,text:JSON.stringify({sources:{a:'https://api.insertunit.ws/embed/imdb/'},mresult:{a:'tt39390582'}})};},
  resolveService:async(name,ctx)=>{
   assert.equal(name,'insertunit');assert.equal(ctx.imdbId,'tt39390582');
   return [{url:'https://cdn.example/real.m3u8',headers:{Referer:'https://media.example/'},audio:[{languageCode:'te',name:'Telugu 5.1',channels:'6'}]}];
  }});
 assert.equal(calls.length,2);
 assert.deepEqual(result[0].languages,['Telugu']);
 assert.equal(result[0].audio[0].channels,'6');
 assert.equal(result[0].headers.Referer,'https://media.example/');
});

test('untrusted GD host fields issue no lookup; an available published fallback remains partial',async()=>{
 const malformed=html.replace('streams.theneozen.com','user:pass@streams.theneozen.com');
 let requests=0;
 await assert.rejects(()=>gd.links(malformed,page,context,{read:async()=>{requests++;throw new Error('must not run');}}),/host|URL/i);
 assert.equal(requests,0);
 const result=await gd.links(malformed+'link:`https://api.insertunit.ws/embed/imdb/${FinalID}`;',page,context,
  {read:async()=>{requests++;throw new Error('must not run');}});
 assert.equal(result.length,1);assert.ok(result.upstreamError);assert.equal(requests,0);
});

test('abort after directory response prevents the helper and a fresh invocation can resolve',async()=>{
 const controller=new AbortController();let reads=0;
 await assert.rejects(()=>gd.links(html,page,context,{signal:controller.signal,read:async()=>{
  reads++;controller.abort(new Error('viewer left'));return {status:200,text:'[{"slug":"do-not-start"}]'};
 }}),/viewer left/);
 assert.equal(reads,1);
 const next=await gd.links(html,page,context,{read:async()=>({status:200,text:'[]'})});
 assert.deepEqual(next,[]);
});

test('a copied directory script on an unverified host does not activate the protocol',async()=>{
 let requests=0;
 await assert.rejects(()=>resolveLinked('https://unlisted.example/embed',context,
  {provider:'gdmirror',display:'GD mirror',seedText:html,read:async()=>{requests++;throw new Error('must not run');}}),
  /no supported playable sources/);
 assert.equal(requests,0);
});
