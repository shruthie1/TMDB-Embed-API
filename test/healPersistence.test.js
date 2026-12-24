'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { openStore } = require('../utils/store');
for (const backend of ['sqlite', 'json']) test(`verified config snapshot survives restart using ${backend}`, () => {
 const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'heal-db-')), file = path.join(dir,'learning.sqlite');
 const doc={mmhub:{fields:{site:{value:'https://m1.multimovies.bar',how:'publisher',verifiedAt:123,expiresAt:456,evidence:{publisher:'https://multimovies.wtf/'}}}}};
 let s=openStore(file,{backend});
 assert.equal(s.healsGet('live'),null);
 s.healsPut('live',doc);s.close();s=openStore(file,{backend});
 assert.deepEqual(s.healsGet('live'),doc);
 assert.equal(s.healsGet('other'),null);
 s.healsPut('live',{});s.close();s=openStore(file,{backend});
 assert.deepEqual(s.healsGet('live'),{});s.close();fs.rmSync(dir,{recursive:true,force:true});
});

const { execFileSync } = require('node:child_process');
test('catalog and sibling key heals restore from DB without JSON, expire, and yield to remote edits', () => {
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'heal-restart-'));
 const env={...process.env,TMDB_STORE_PATH:path.join(dir,'learning.sqlite'),UPSTREAM_BASES_FILE:path.join(dir,'heals.json')};
 function child(code) { return execFileSync(process.execPath,['-e',code],{cwd:path.join(__dirname,'..'),env,encoding:'utf8'}); }
 child(`const up=require('./utils/upstreamBase');up.setField('mmhub','site','https://m1.multimovies.bar','publisher',undefined,{ttlMs:10*60*1000,evidence:{publisher:'https://multimovies.wtf/'}});up.setField('vidrock','key','public-test-key','bundle');require('./utils/store').getStore().close();`);
 // 2026-12-23: the JSON file is no longer written; the DB alone restores.
 assert.equal(fs.existsSync(env.UPSTREAM_BASES_FILE),false);
 child(`const a=require('node:assert/strict'),c=require('./lib/selfheal/config'),up=require('./utils/upstreamBase');a.equal(c.snapshot().mmhub.site,'https://m1.multimovies.bar');a.equal(up.getField('vidrock','key').value,'public-test-key');c.shared._setRemote({version:99,mmhub:{site:'https://operator.example'}});a.equal(c.cfg('mmhub','site','fallback'),'https://operator.example');a.equal(up.getField('mmhub','site'),null);a.equal(up.getField('vidrock','key').value,'public-test-key');`);
 child(`const a=require('node:assert/strict'),up=require('./utils/upstreamBase');a.equal(up.getField('mmhub','site'),null);a.equal(up.getField('vidrock','key').value,'public-test-key');up.setField('mmhub','site','https://m1.multimovies.bar','publisher',undefined,{ttlMs:1000});const real=Date.now;Date.now=()=>real()+2000;a.equal(up.getField('mmhub','site'),null);a.equal(up.allFields().mmhub,undefined);`);
 fs.rmSync(dir,{recursive:true,force:true});
});
test('JSON fallback reports write failure; the next independent store persists normally', () => {
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'heal-write-')), blocked=path.join(dir,'blocked');fs.mkdirSync(blocked+'.json');
 const s=openStore(blocked,{backend:'json'});assert.throws(()=>s.healsPut('x',{}),/not persistent/);s.close();
 const next=openStore(path.join(dir,'good'),{backend:'json'});next.healsPut('x',{ok:true});next.close();
 const read=openStore(path.join(dir,'good'),{backend:'json'});assert.deepEqual(read.healsGet('x'),{ok:true});read.close();fs.rmSync(dir,{recursive:true,force:true});
});
