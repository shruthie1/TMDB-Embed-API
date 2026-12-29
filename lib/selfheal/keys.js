'use strict';
// Key and token extractors, and the key heal run (provider self-heal Task 6).
//
//   bundleGcmKey        GET <base>/movie/27205, its /assets/index-*.js, try
//                       each 64-hex literal on one fresh ciphertext with the
//                       GCM tag. 2 GETs.
//   bundleCbcKey        GET <front>/main.dart.js, try each 32-char literal
//                       (IV = its first 16) on one fresh ciphertext; JSON out
//                       means a pass. Also returns api host literals. 1 GET.
//   parseVaConfig       vaplayer player page `const CONFIG = {...}`.
//
// Key heal: 3 key failures in a row on one provider start one run (heal
// ledger back-off, single-flight: a second caller joins the run). A found key is tried as a TRIAL (withTrial: only
// inside that async context), and it is saved (upstreamBase.setField) only
// after the provider's own resolve of its validation title passed with the
// title proof (the registry passes that verify). Never on shape alone.
// Logs: `[heal] <name> key start|none|same|reject|adopt`, and on none/same
// `[heal] <name> key none|same -> host rediscover|skip|applied|none`.
//
// Spec: docs/superpowers/specs/2026-11-21-provider-selfheal-design.md section 4.

const { AsyncLocalStorage } = require('async_hooks');
const { createDecipheriv } = require('crypto');

const KEY_STREAK = 3;

// ---- trial values (a key under test, never seen by other requests) ----

const trialStore = new AsyncLocalStorage();
function withTrial(name, fields, fn) { return trialStore.run({ name, fields: { ...fields } }, fn); }
function trial(name, field) {
    const s = trialStore.getStore();
    return s && s.name === name && s.fields[field] !== undefined ? s.fields[field] : undefined;
}

// ---- extractors ----

function b64urlBuf(s) { return Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64'); }

/** AES-256-GCM, 12-byte IV, 16-byte tag (vidrock). Throws on a bad tag. */
function gcmDecrypt(keyBuf, encoded) {
    const buf = b64urlBuf(encoded);
    if (buf.length <= 28) throw new Error('ciphertext too short');
    const d = createDecipheriv('aes-256-gcm', keyBuf, buf.subarray(0, 12));
    d.setAuthTag(buf.subarray(buf.length - 16));
    return Buffer.concat([d.update(buf.subarray(12, buf.length - 16)), d.final()]).toString('utf8');
}

function uniq(list) { return [...new Set(list)]; }

async function getText(fetchFn, url, headers) {
    const r = await fetchFn(url, { headers: headers || {}, signal: AbortSignal.timeout(10000) });
    if (!r || r.status < 200 || r.status >= 300) throw new Error(`HTTP ${r && r.status} for ${url}`);
    return r.text();
}

// A 64-hex AES-GCM key literal in the player page's /assets/index-*.js bundle, proven by
// decrypting `sample` to a URL. label: the record id, for the log line.
async function bundleGcmKey({ fetch: fetchFn, base, sample, headers, label = 'key' }) {
    const b = String(base).replace(/\/+$/, '');
    const page = await getText(fetchFn, `${b}/movie/27205`, headers);
    const m = /["'(]([^"'()]*\/assets\/index-[\w-]+\.js)["')]/.exec(page);
    if (!m) { console.warn(`[heal] ${label} key none: no /assets/index-*.js on ${b}/movie/27205`); return null; }
    const bundle = await getText(fetchFn, new URL(m[1], `${b}/`).href, headers);
    const literals = uniq([...bundle.matchAll(/["']([0-9a-f]{64})["']/gi)].map((x) => x[1].toLowerCase()));
    for (const hex of literals) {
        try {
            const out = gcmDecrypt(Buffer.from(hex, 'hex'), sample);
            if (/^https?:\/\//i.test(out)) return { key: hex, tried: literals.length };
        } catch { /* wrong key: tag fails */ }
    }
    console.warn(`[heal] ${label} key none: ${literals.length} literal(s), none passed the GCM tag`);
    return null;
}

function cbcJson(key, iv, encoded) {
    let s = String(encoded).replace(/-_\./g, '/').replace(/@/g, '+').replace(/\s+/g, '');
    if (s.length % 4) s += '='.repeat(4 - (s.length % 4));
    const d = createDecipheriv('aes-256-cbc', Buffer.from(key, 'utf8'), Buffer.from(iv, 'utf8'));
    return JSON.parse(Buffer.concat([d.update(Buffer.from(s, 'base64')), d.final()]).toString('utf8'));
}

/** API host literals in a bundle: ="https://api[0-9]*.<host>". */
function apiHostsFromBundle(text) {
    return uniq([...String(text).matchAll(/="(https:\/\/api[0-9]*\.[a-z0-9.-]+\.[a-z]{2,})[^"]*"/gi)]
        .map((x) => x[1].toLowerCase()));
}

// A 32-char AES-CBC key literal in a Flutter main.dart.js (iv = its first 16), proven by
// decrypting `sample` to JSON, plus the bundle's API hosts. label: the record id, for the log line.
async function bundleCbcKey({ fetch: fetchFn, front, sample, headers, label = 'key' }) {
    const f = String(front).replace(/\/+$/, '');
    const bundle = await getText(fetchFn, `${f}/main.dart.js`, headers);
    const hosts = apiHostsFromBundle(bundle);
    const literals = uniq([...bundle.matchAll(/"([A-Za-z0-9]{32})"/g)].map((x) => x[1]));
    if (sample) {
        for (const key of literals) {
            try {
                cbcJson(key, key.slice(0, 16), sample);
                return { key, iv: key.slice(0, 16), hosts, tried: literals.length };
            } catch { /* bad padding or not JSON */ }
        }
    }
    console.warn(`[heal] ${label} key none: ${literals.length} literal(s), none decrypted to JSON`);
    return { key: null, iv: null, hosts, tried: literals.length };
}

/** Body of `<const|let|var> CONFIG = {...}` as an object, or null. */
function parseVaConfig(html) {
    const text = String(html || '');
    const m = /\b(?:const|let|var)\s+CONFIG\s*=\s*\{/.exec(text);
    if (!m) return null;
    let i = m.index + m[0].length - 1;
    let depth = 0; let quote = null; let end = -1;
    for (; i < text.length; i++) {
        const c = text[i];
        if (quote) { if (c === '\\') i++; else if (c === quote) quote = null; continue; }
        if (c === '"' || c === "'" || c === '`') quote = c;
        else if (c === '{') depth++;
        else if (c === '}' && --depth === 0) { end = i; break; }
    }
    if (end < 0) return null;
    const src = text.slice(m.index + m[0].length - 1, end + 1);
    try { return JSON.parse(src); } catch { /* JS literal, below */ }
    // A plain object literal: quote bare keys, single-quoted strings to JSON,
    // drop trailing commas. No code is run.
    try {
        // Strings are kept as tokens so a ':' or ',' inside one is not touched.
        const json = src.match(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^"']+/g).map((t) => {
            if (t[0] === '"') return t;
            if (t[0] === "'") return JSON.stringify(t.slice(1, -1).replace(/\\'/g, "'"));
            return t.replace(/([{,]\s*)([A-Za-z_$][\w$]*)\s*:/g, '$1"$2":').replace(/,(\s*[}\]])/g, '$1');
        }).join('');
        return JSON.parse(json);
    } catch { return null; }
}

// Only a visible heading counts, not comments, CSS or script strings.
function vaMaintenancePage(html) {
    const visible = String(html || '').replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
    return /<h[1-6]\b[^>]*>\s*Our\s+service\s+is\s+under\s+maintenance\s*<\/h[1-6]\s*>/i.test(visible);
}

// The classifier calls this `blocked` (lib/selfheal/classify.js BLOCKED_RE).
function rateLimitedMessage(label) { return `${label}: player page says rateLimited:true (IP gate)`; }

// ---- the key heal run ----
//
// Back-off, attempts and quarantine live in the shared heal ledger
// (lib/selfheal/ledger.js), the same row a host rediscover writes
// (utils/upstreamBase.js triggerRediscover). The old private 30-min cooldown
// was in memory: a restart reset it and a key heal never reached quarantine
// (audit 2026-12-19). One run per provider at a time: a second caller (the
// canary during a request-path run) joins the running run, so one failure is
// written once, by the run (audit 2026-12-19: canary heal-none plus the run's
// host fallback counted twice).

const streak = new Map();
const running = new Map();
let ledgerOverride = null;

function healLedger() { return ledgerOverride || require('./ledger').ledger(); }
function keyStreak(name) { return streak.get(name) || 0; }
function noteKeyOk(name) { streak.set(name, 0); }

/**
 * opts (or a function returning it, called when a run starts):
 *   { extract(): {field:value}|null, verify(fields): bool, current?(): {field:value} }
 * Returns the run's promise when this failure started or joined one, else null.
 */
function noteKeyFail(name, opts) {
    const n = keyStreak(name) + 1;
    streak.set(name, n);
    console.warn(`[heal] ${name} key-fail ${n}/${KEY_STREAK}`);
    if (n < KEY_STREAK) return null;
    return start(name, opts);
}

/** The canary's entry: one run now (no streak), same ledger back-off. Resolves to true when applied. */
async function healNow(name, opts) {
    const p = start(name, opts);
    return p ? p : false;
}

function start(name, opts) {
    if (running.has(name)) { console.warn(`[heal] ${name} key join (running)`); return running.get(name); }
    const L = healLedger();
    if (!L.canAttempt(name)) {
        console.warn(`[heal] ${name} key skip (ledger back-off until ${new Date(Number(L.get(name).next_allowed_at)).toISOString()})`);
        return null;
    }
    streak.set(name, 0);
    const p = runKeyHealDetailed(name, opts)
        .catch((e) => { console.warn(`[heal] ${name} key failed: ${e.message}`); return { result: false, why: 'error', error: e.message, recorded: false }; })
        .then((o) => {
            // A host fallback that ran wrote the ledger itself (triggerRediscover).
            if (!o.recorded) {
                if (o.result === true) L.recordApplied(name, { how: 'key:bundle' });
                else L.recordFail(name, { kind: 'key', result: o.why, error: o.error || null });
            }
            return o.result;
        })
        .finally(() => running.delete(name));
    running.set(name, p);
    return p;
}

/** One key run. Resolves true (adopted), 'host' (fallback applied a host) or false. No ledger write. */
async function runKeyHeal(name, optsOrFactory) {
    return (await runKeyHealDetailed(name, optsOrFactory)).result;
}

// { result, why, recorded }: recorded is true when a host fallback ran and
// wrote the ledger.
async function runKeyHealDetailed(name, optsOrFactory) {
    // A factory is built only when a run starts (the registry passes one).
    const opts = typeof optsOrFactory === 'function' ? optsOrFactory() : optsOrFactory;
    console.warn(`[heal] ${name} key start (${KEY_STREAK} key failures in a row)`);
    const found = await opts.extract();
    const fields = found && Object.fromEntries(Object.entries(found).filter(([k, v]) => ['key', 'iv'].includes(k) && v));
    if (!fields || !fields.key) { console.warn(`[heal] ${name} key none`); return hostFallback(name, opts, 'none'); }
    const cur = typeof opts.current === 'function' ? opts.current() : null;
    if (cur && Object.keys(fields).every((k) => cur[k] === fields[k])) {
        console.warn(`[heal] ${name} key same (the bundle key is the one in use)`);
        return hostFallback(name, opts, 'same');
    }
    const ok = await withTrial(name, fields, () => opts.verify(fields));
    if (!ok) { console.warn(`[heal] ${name} key reject (own resolve or title proof failed)`); return { result: false, why: 'reject', recorded: false }; }
    const upstream = require('../../utils/upstreamBase');
    for (const [field, value] of Object.entries(fields)) upstream.setField(name, field, value, 'bundle');
    console.warn(`[heal] ${name} key adopt via bundle (${Object.keys(fields).join('+')})`);
    return { result: true, why: 'adopt', recorded: false };
}

// Review I1: no new key in the bundle (or the same one) means the key is not
// the fault; the host may have moved (a dead host's answers fail to decrypt).
// opts.fallback() starts one host rediscover (registry startRediscover, under
// the same heal-ledger back-off) or joins the running one; either way that run
// writes the ledger. null means it did not run (back-off).
async function hostFallback(name, opts, why) {
    if (typeof opts.fallback !== 'function') return { result: false, why, recorded: false };
    console.warn(`[heal] ${name} key ${why} -> host rediscover`);
    const r = await opts.fallback();
    if (!r) { console.warn(`[heal] ${name} key ${why} -> host skip (back-off)`); return { result: false, why, recorded: false }; }
    console.warn(`[heal] ${name} key ${why} -> host ${r.applied ? 'applied' : 'none'}`);
    return { result: r.applied ? 'host' : false, why, recorded: true };
}

// Test seams. _reset forgets module state only (a restart): the ledger keeps
// the back-off. _setLedger swaps the ledger (a fake clock); null restores it.
function _reset() { streak.clear(); running.clear(); ledgerOverride = null; }
function _setLedger(l) { ledgerOverride = l || null; }

module.exports = {
    bundleGcmKey, bundleCbcKey, parseVaConfig, apiHostsFromBundle, gcmDecrypt, cbcJson,
    rateLimitedMessage, vaMaintenancePage, withTrial, trial,
    noteKeyFail, noteKeyOk, keyStreak, healNow, runKeyHeal, KEY_STREAK, _reset, _setLedger,
};
