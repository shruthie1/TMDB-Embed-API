'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {capture,capabilities}=require('../lib/selfheal/runtimeSnapshot');
test('snapshot covers every registered provider including disabled and unknown providers without probing',()=>{
 let reads=0;
 const list=[{name:'vidrock',enabled:true},{name:'showsst',enabled:false},{name:'future',enabled:true}];
 const cfg={version:7,vidrift:{bases:['https://healed.example']}};
 const result=capture({config:{snapshot:()=>{reads++;return cfg;}},registry:{listProviders:()=>list}});
 a.deepEqual(result.effective_config,cfg);a.equal(reads,1);a.equal(result.providers.length,3);
 a.deepEqual(result.providers[0].autoHeal,['host','key']);a.equal(result.providers[1].enabled,false);a.deepEqual(result.providers[2].autoHeal,[]);
});
test('published heal capability map matches provider host/key exports, without invoking providers',()=>{
 const root=path.join(__dirname,'../providers');
 for(const file of fs.readdirSync(root).filter(f=>f.endsWith('.js')&&f!=='registry.js')){
  const name=file.slice(0,-3).toLowerCase(),source=fs.readFileSync(path.join(root,file),'utf8');
  const exports=source.includes('module.exports')?source.slice(source.lastIndexOf('module.exports')):'';
  a.equal(capabilities(name).autoHeal.includes('host'),/\bUPSTREAM\b/.test(exports),name);
  a.equal(capabilities(name).autoHeal.includes('key'),/\bkeyHeal\b/.test(exports),name);
 }
});
