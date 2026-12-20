'use strict';
// GD mirror test 2026-12-21, Dhootha S1E1 (200946), captured embed page with
// the key redacted. Before: `${epname}` templates were dropped, the IMDb list
// and `//` commented entries were read with a TMDB id, and unknown embed pages
// were visited before known services. GD mirror answered 1 Insertunit Russian
// row plus "linked-page, linked-http-403"; Vidrift and VidBolt (Telugu) were
// never asked. Prod canary logged that partial 3 times in 48 h.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('fs'),path=require('path');
const gd=require('../lib/mmhub/gdDirectory');
const {resolveLinked}=require('../lib/mmhub/linkedResolver');
const html=fs.readFileSync(path.join(__dirname,'fixtures/mmhub/gd-embed-tv-200946-s1e1.html'),'utf8');
const page='https://streams.theneozen.com/embed/tv/200946/1/1';
const ctx={tmdbId:'200946',type:'tv',season:1,episode:1};

test('tmdbid page: only the list the page uses, no commented or IMDb-only embeds',()=>{
 const urls=gd.templates(html,gd.variables(html)).map(x=>x.url);
 assert.equal(urls[0],'https://embed.vidrift.net/embed/tv/200946/1/1');
 assert.equal(urls[1],'https://vidbolt.xyz/tv/200946/1/1');
 for(const bad of ['autoembed.cc','multiembed.mov','vidsrc.cc','rivestream','api.insertunit.ws/embed/imdb'])
  assert.ok(!urls.some(u=>u.includes(bad)),bad);
});

test('imdbid page: the IMDb list is used, commented entries are skipped',()=>{
 const imdb=html.replace('let FinalID = "200946"','let FinalID = "tt1234567"').replace('let idType = "tmdbid"','let idType = "imdbid"');
 const urls=gd.templates(imdb,gd.variables(imdb)).map(x=>x.url);
 assert.equal(urls[0],'https://player.autoembed.cc/embed/tv/tt1234567');
 assert.ok(!urls.some(u=>u.includes('multiembed.mov')||u.includes('vidsrc.cc')||u.includes('embed.vidrift.net')));
});

test('a page without the ternary keeps every template (old shape)',()=>{
 const flat='let FinalID="1";let idType="tmdbid";link:`https://a.example/${FinalID}`, link:`https://b.example/${FinalID}`';
 assert.deepEqual(gd.templates(flat,gd.variables(flat)).map(x=>x.url),['https://a.example/1','https://b.example/1']);
});

test('known services are asked before unknown embed pages, so Telugu survives a slow page',async()=>{
 const order=[];
 const read=async(url,{signal}={})=>{
  order.push(`read ${new URL(url).hostname}`);
  if(url.includes('/myseriesapi'))return {status:200,text:'{"success":false,"message":"Invalid ID or no results found","data":[]}'};
  // Unknown embed pages hang until the budget aborts them.
  return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
 };
 const resolveService=async(name)=>{order.push(`svc ${name}`);
  return name==='vidrift'?[{url:'https://grey58.example/te/master.m3u8',audio:[{languageCode:'te',name:'Telugu'}]}]:[];};
 const rows=await resolveLinked(page,ctx,{provider:'gdmirror',display:'GD mirror',seedText:html,read,resolveService,budgetMs:3000});
 assert.deepEqual(rows.map(r=>r.languages),[['Telugu']]);
 assert.equal(rows[0].serverLabel,'GD mirror / Vidrift');
 const firstUnknown=order.findIndex(x=>x.startsWith('read ')&&!x.includes('streams.theneozen.com'));
 assert.ok(order.indexOf('svc vidrift')<firstUnknown||firstUnknown<0,order.join(','));
 assert.ok(order.indexOf('svc multimovies')<firstUnknown||firstUnknown<0,order.join(','));
});
