#!/usr/bin/env node
/* global window */ // page-side code runs in the browser
'use strict';
// Find the HubCloud (HDPlay4u) v2 seal secret X from the live page, and prove it.
//
//   node scripts/hubcloud-secret-discover.js [--url <watch url>] [--write]
//
// The page ships its master URLs in __PA_PLAY__.k, encrypted with
// key = sha256(`${s}:${n}:${X}`). An obfuscated inline script builds X at run
// time, so X can rotate with a site deploy. Format and the original trace:
// docs/diagnostics/2026-12-19-hubcloud-v2-payload.md sections 2 and 5.
//
// How X is found (nothing hard-coded to a column):
//   1. Init script stubs window.DisableDevtool (the site sends automation to /).
//   2. Init script hooks TextEncoder.encode (the page hashes `${s}:${n}:${X}`
//      through it) and TextDecoder.decode / JSON.parse (the page decodes the
//      plaintext through them). A decode that looks like the patch list runs a
//      `debugger` statement; CDP pauses inside the decrypt call and the script
//      scans every local/closure/block scope of every frame for 64-hex strings
//      and Uint8Array(32) values.
//   3. Every candidate is tried offline: solve the proof of work from `k` in
//      the HTML, derive the key, decrypt `b`. A candidate is accepted only when
//      that plaintext equals the one the page decoded. Never on shape alone.
//
// Prints {secret, verified, title, n, ms, ...}. Exit 0 only when verified.
//
// --write  saves the secret as hubcloud.sealSecrets (first = current) through
//          the existing heal store, utils/upstreamBase.setField. That store
//          mirrors to Supabase when CHITRAM_SUPABASE_* is set, so --write is a
//          shared-config change: run it only when that is intended.
//
// Playwright: the repo does not depend on it. Set PLAYWRIGHT_MODULE to a
// playwright package dir if `require('playwright')` fails. A bundled Chromium
// is used when present, else the installed Google Chrome (channel "chrome").

const crypto = require('crypto');

const DEFAULT_URL = 'https://hdplay4u.net/watch/tt39390582?embed=1'; // hdplay4u.tv 301s here since 2026-12-23
const HEX64 = /^[0-9a-f]{64}$/i;
const MAX_SECRETS = 8; // matches the served cap in lib/selfheal/config.js snapshot()
const PAGE_TIMEOUT_MS = 45000;

// ---- offline crypto (same as the reference decoder in the diagnostics doc) ----

const sha = (b) => crypto.createHash('sha256').update(b).digest();

function parseK(html) {
    const m = /"k"\s*:\s*(\{"v"\s*:\s*2[^}]*\})/.exec(String(html || ''));
    if (!m) return null;
    try {
        const k = JSON.parse(m[1]);
        return k && typeof k.s === 'string' && typeof k.c === 'string' && typeof k.b === 'string' ? k : null;
    } catch { return null; }
}

function parseTitle(html) {
    const m = /"title"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(String(html || ''));
    if (!m) return null;
    try { return JSON.parse(`"${m[1]}"`); } catch { return m[1]; }
}

function solvePow(k) {
    const max = Number(k.m) || 0;
    for (let i = 0; i <= max; i++) if (sha(k.s + i).toString('hex') === k.c) return i;
    return -1;
}

function decrypt(k, n, X) {
    const key = sha(`${k.s}:${n}:${X}`);
    const ct = Buffer.from(k.b, 'base64');
    const out = Buffer.alloc(ct.length);
    for (let blk = 0; blk * 32 < ct.length; blk++) {
        const ctr = Buffer.alloc(4); ctr.writeUInt32BE(blk);
        const ks = sha(Buffer.concat([key, ctr]));
        for (let j = 0; j < 32 && blk * 32 + j < ct.length; j++) out[blk * 32 + j] = ct[blk * 32 + j] ^ ks[j];
    }
    return out;
}

/** True only when X decrypts k.b to exactly the plaintext the page decoded. */
function verifyCandidate(k, n, X, plaintext) {
    if (typeof X !== 'string' || !X || typeof plaintext !== 'string' || !plaintext || n < 0) return false;
    return decrypt(k, n, X).toString('utf8') === plaintext;
}

// ---- --write: the existing heal store, never a new one ----

/**
 * Put `secret` first in hubcloud.sealSecrets, keeping older verified values
 * after it (rollback after a rotation), at most MAX_SECRETS.
 * deps.config   { cfg(provider, field, fallback) }  (lib/selfheal/config)
 * deps.upstream { setField(name, field, value, how, over, options) }  (utils/upstreamBase)
 * deps.cloud    optional { status(), sync() }  (lib/selfheal/cloudConfig), flushed before exit
 */
async function writeSecret(secret, deps = {}, evidence = {}) {
    if (!HEX64.test(String(secret))) throw new Error('secret is not 64 hex');
    const s = String(secret).toLowerCase();
    const config = deps.config || require('../lib/selfheal/config');
    const upstream = deps.upstream || require('../utils/upstreamBase');
    const current = config.cfg('hubcloud', 'sealSecrets', []);
    const prior = (Array.isArray(current) ? current : []).filter((x) => typeof x === 'string' && HEX64.test(x)).map((x) => x.toLowerCase());
    if (prior[0] === s) return { changed: false, list: prior, saved: false };
    const list = [s, ...prior.filter((x) => x !== s)].slice(0, MAX_SECRETS);
    const saved = upstream.setField('hubcloud', 'sealSecrets', list, 'discover', undefined, { evidence });
    let cloud = null;
    const c = deps.cloud === undefined ? require('../lib/selfheal/cloudConfig') : deps.cloud;
    if (c && typeof c.status === 'function' && c.status().enabled && typeof c.sync === 'function') cloud = await c.sync();
    return { changed: true, list, saved, cloud };
}

// ---- browser side ----

// Runs in the page before any page script. Plain ES5-ish: no closures over Node.
function initScript() {
    try {
        Object.defineProperty(window, 'DisableDevtool', {
            configurable: false,
            get: function () { return function () {}; },
            set: function () {},
        });
    } catch (e) { /* a second definition in a reused context throws; contexts are fresh */ }
    var cap = { enc: [], dec: null, decStack: null };
    Object.defineProperty(window, '__hubcap', { value: cap, configurable: false, enumerable: false });
    var looks = function (t) { return typeof t === 'string' && t.indexOf('[[[') === 0 && t.indexOf('m3u8_url') > 0; };
    var enc = TextEncoder.prototype.encode;
    TextEncoder.prototype.encode = function (input) {
        if (typeof input === 'string' && /^[0-9a-f]{16}:\d+:/.test(input) && cap.enc.length < 20) cap.enc.push(input);
        return enc.apply(this, arguments);
    };
    var dec = TextDecoder.prototype.decode;
    TextDecoder.prototype.decode = function () {
        var out = dec.apply(this, arguments);
        if (looks(out) && !cap.dec) {
            cap.dec = out;
            cap.decStack = String(new Error().stack);
            var __hubcapPause = true; // marker the CDP side looks for
            debugger; // eslint-disable-line no-debugger
            __hubcapPause = false;
        }
        return out;
    };
    var jp = JSON.parse;
    JSON.parse = function (t) {
        if (looks(t) && !cap.dec) { cap.dec = t; cap.decStack = String(new Error().stack); }
        return jp.apply(this, arguments);
    };
}

function loadPlaywright() {
    const tries = ['playwright', process.env.PLAYWRIGHT_MODULE].filter(Boolean);
    for (const t of tries) {
        try { return require(t); } catch { /* next */ }
    }
    throw new Error('playwright not found: the repo has no playwright dependency. Set PLAYWRIGHT_MODULE=<path to a playwright package>');
}

async function launch(chromium) {
    if (process.env.PW_CHANNEL) return chromium.launch({ headless: true, channel: process.env.PW_CHANNEL });
    try { return await chromium.launch({ headless: true }); } catch (e) {
        if (!/Executable doesn't exist|browserType\.launch/i.test(e.message)) throw e;
        return chromium.launch({ headless: true, channel: 'chrome' });
    }
}

// Scan one paused stack: every non-global scope of every frame, own properties.
async function scanScopes(cdp, callFrames) {
    const found = new Set();
    const add = (v) => { if (typeof v === 'string' && HEX64.test(v)) found.add(v.toLowerCase()); };
    const scopes = [];
    for (const f of callFrames) for (const sc of f.scopeChain || []) {
        if (sc.type === 'global' || !sc.object || !sc.object.objectId) continue;
        scopes.push(sc.object.objectId);
    }
    for (const id of scopes) {
        let props;
        try { props = (await cdp.send('Runtime.getProperties', { objectId: id, ownProperties: true })).result || []; } catch { continue; }
        for (const p of props) {
            const v = p.value;
            if (!v) continue;
            if (v.type === 'string') add(v.value);
            else if (v.type === 'object' && v.subtype === 'typedarray' && v.objectId && /Uint8Array\(32\)/.test(v.description || '')) {
                try {
                    const r = await cdp.send('Runtime.callFunctionOn', {
                        objectId: v.objectId, returnByValue: true,
                        functionDeclaration: 'function(){return Array.prototype.map.call(this,function(b){return(b<16?"0":"")+b.toString(16)}).join("")}',
                    });
                    add(r.result && r.result.value);
                } catch { /* skip */ }
            }
        }
    }
    return [...found];
}

async function discover({ url = DEFAULT_URL } = {}) {
    const t0 = Date.now();
    const { chromium } = loadPlaywright();
    const browser = await launch(chromium);
    const result = { url, title: null, n: -1, candidates: { encoder: 0, scopes: 0 }, pausedInDecrypt: false, decStackTop: null };
    try {
        const context = await browser.newContext({
            userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        });
        await context.addInitScript(initScript);
        const page = await context.newPage();
        const cdp = await context.newCDPSession(page);
        let scopeCandidates = [];
        let scanning = null;
        cdp.on('Debugger.paused', (ev) => {
            scanning = (async () => {
                try {
                    const top = ev.callFrames[0];
                    const local = (top.scopeChain || []).find((s) => s.type === 'local');
                    let ours = false;
                    if (local && local.object.objectId) {
                        const props = (await cdp.send('Runtime.getProperties', { objectId: local.object.objectId, ownProperties: true })).result || [];
                        ours = props.some((p) => p.name === '__hubcapPause' && p.value && p.value.value === true);
                    }
                    if (ours) {
                        result.pausedInDecrypt = true;
                        const f1 = ev.callFrames[1];
                        if (f1) result.decStackTop = `${f1.functionName || '(anon)'} line ${f1.location.lineNumber + 1} col ${f1.location.columnNumber + 1}`;
                        scopeCandidates = await scanScopes(cdp, ev.callFrames.slice(1));
                    }
                } catch (e) { result.scanError = e.message; }
                finally { await cdp.send('Debugger.resume').catch(() => {}); }
            })();
        });
        await cdp.send('Debugger.enable');
        const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: PAGE_TIMEOUT_MS });
        const html = resp ? await resp.text() : '';
        result.status = resp ? resp.status() : null;
        result.finalUrl = page.url();
        const deadline = Date.now() + 20000;
        let cap = null;
        while (Date.now() < deadline) {
            cap = await page.evaluate(() => (window.__hubcap ? { enc: window.__hubcap.enc, dec: window.__hubcap.dec, decStack: window.__hubcap.decStack } : null)).catch(() => null);
            if (cap && cap.dec) break;
            await new Promise((r) => setTimeout(r, 250));
        }
        if (scanning) await scanning;
        await cdp.send('Debugger.disable').catch(() => {});

        const k = parseK(html);
        result.title = parseTitle(html);
        if (!k) throw new Error(`no v2 k blob in the page HTML (status ${result.status}, final ${result.finalUrl})`);
        if (!cap || !cap.dec) throw new Error('page never decoded the patch list (TextDecoder/JSON.parse hook saw nothing)');
        result.n = solvePow(k);
        if (result.n < 0) throw new Error('proof of work not found');
        if (!result.decStackTop && cap.decStack) {
            const line = cap.decStack.split('\n').find((l) => /:\d+:\d+\)?$/.test(l) && !/initScript|__hubcap/.test(l));
            result.decStackTop = line ? line.trim() : null;
        }

        // Encoder inputs are `${s}:${n}:${X}`; only those for this k count.
        const prefix = `${k.s}:${result.n}:`;
        const encCandidates = (cap.enc || []).filter((x) => x.startsWith(prefix)).map((x) => x.slice(prefix.length));
        result.candidates = { encoder: encCandidates.length, scopes: scopeCandidates.length };
        const ordered = [...new Set([...encCandidates, ...scopeCandidates])];
        const secret = ordered.find((X) => verifyCandidate(k, result.n, X, cap.dec)) || null;
        result.secret = secret;
        result.verified = Boolean(secret);
        result.via = secret ? [encCandidates.includes(secret) && 'TextEncoder', scopeCandidates.includes(secret) && 'CDP scope'].filter(Boolean).join('+') : null;
        result.plaintextBytes = Buffer.byteLength(cap.dec, 'utf8');
        await context.close();
    } finally {
        await browser.close().catch(() => {});
    }
    result.ms = Date.now() - t0;
    return result;
}

async function main(argv = process.argv.slice(2)) {
    const write = argv.includes('--write');
    const ui = argv.indexOf('--url');
    const url = ui >= 0 && argv[ui + 1] ? argv[ui + 1] : DEFAULT_URL;
    let r;
    try { r = await discover({ url }); } catch (e) {
        console.log(JSON.stringify({ secret: null, verified: false, error: e.message }));
        return 2;
    }
    const out = { secret: r.secret, verified: r.verified, title: r.title, n: r.n, ms: r.ms,
        via: r.via, candidates: r.candidates, pausedInDecrypt: r.pausedInDecrypt, decrypt: r.decStackTop, plaintextBytes: r.plaintextBytes, url: r.url };
    if (r.verified && write) {
        out.write = await writeSecret(r.secret, {}, { url: r.url, title: r.title, n: r.n, at: new Date().toISOString() });
    }
    console.log(JSON.stringify(out));
    return r.verified ? 0 : 1;
}

if (require.main === module) {
    main().then((code) => { process.exitCode = code; }, (e) => { console.error(e); process.exitCode = 2; });
}

module.exports = { parseK, parseTitle, solvePow, decrypt, verifyCandidate, writeSecret, initScript, main, DEFAULT_URL };
