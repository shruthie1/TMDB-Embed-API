#!/usr/bin/env node
'use strict';
// Turn recorded cassettes and the server engine's rows on them into a replay fixture that is safe
// for the repo, so the app's replay tests run in a clean checkout (review rev-app 7).
//
//   node tools/provider-fixtures/replay-fixture.js --id vidrock \
//        --cases ~/.chitram-fixtures/wave2 --rows REPLAY-vidrock-node.json \
//        --out android/app/src/test/resources/fixtures/vidrock-replay
//
// Writes <out>/<case>/cassette.json.gz and <out>/node.json. One rewrite runs over every url in
// requests, answers, link values and rows, so the replay still matches:
// - a host the record names (and the TMDB API host) stays; every other host becomes hN.example.net;
// - a path part or query value of 20 or more characters (a token) becomes a short hash;
// - link values sealed with the record's public key (decode.field, AES-256-GCM) are opened,
//   rewritten and sealed again with the same key;
// - addresses become documentation addresses (192.0.2.x, 2001:db8::x); only plain answer
//   headers are kept; the recording's own paths and tool names are dropped.
// No request leaves the machine.

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

function argv() {
    const out = {};
    const a = process.argv.slice(2);
    for (let i = 0; i < a.length; i++) if (a[i].startsWith('--')) out[a[i].slice(2)] = a[i + 1];
    return out;
}

const KEEP_HEADERS = new Set(['content-type', 'content-range', 'accept-ranges', 'content-length', 'location', 'cache-control', 'retry-after']);

function makeRewriter(keepHosts) {
    const hosts = new Map();
    const hostOf = (h) => {
        const k = h.toLowerCase();
        if (keepHosts.has(k)) return k;
        if (!hosts.has(k)) hosts.set(k, `h${hosts.size + 1}.example.net`);
        return hosts.get(k);
    };
    const token = (t) => (t.length >= 20 ? `t${crypto.createHash('sha256').update(t).digest('hex').slice(0, 16)}` : t);
    const part = (p) => p.replace(/[A-Za-z0-9_.~%-]{20,}/g, (t) => {
        const ext = /\.(m3u8|mp4|ts|vtt|srt|m4s|key|json)$/i.exec(t);
        return ext ? token(t.slice(0, -ext[0].length)) + ext[0] : token(t);
    });
    const url = (u) => (/^https?:\/\/api\.(tmdb|themoviedb)\.org\//i.test(u) ? u : u.replace(/^(https?:\/\/)([^/?#:\s]+)(:\d+)?([^?#\s]*)(\?[^#\s]*)?/i, (m, s, h, port, p, q) =>
        `${s}${hostOf(h)}${port || ''}${part(p || '')}${q ? '?' + q.slice(1).split('&').map((kv) => {
            const i = kv.indexOf('=');
            return i < 0 ? kv : `${kv.slice(0, i)}=${part(kv.slice(i + 1))}`;
        }).join('&') : ''}`));
    const text = (s) => String(s)
        .replace(/https?:\/\/[^\s"'<>\\)]+/gi, (u) => url(u))
        .replace(/(?<![\w/.])(?:\d{1,3}\.){3}\d{1,3}\b/g, '192.0.2.1') // not a version such as Chrome/120.0.0.0
        .replace(/\/(?:Users|private|home|tmp)\/[^\s"']+/g, '/fixture');
    return { text, url, hosts };
}

/** decode.field link values: base64url(iv 12 | body | tag 16), AES-256-GCM, key hex (the record's public config key). */
function sealer(keyHex) {
    const key = Buffer.from(keyHex, 'hex');
    const b64 = (s) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
    return {
        open(v) {
            const b = b64(v);
            const d = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
            d.setAuthTag(b.subarray(b.length - 16));
            return Buffer.concat([d.update(b.subarray(12, b.length - 16)), d.final()]).toString('utf8');
        },
        seal(plain, like) {
            const iv = crypto.createHash('sha256').update(plain).digest().subarray(0, 12);
            const c = crypto.createCipheriv('aes-256-gcm', key, iv);
            const out = Buffer.concat([iv, c.update(plain, 'utf8'), c.final(), c.getAuthTag()]).toString('base64');
            const url = out.replace(/\+/g, '-').replace(/\//g, '_');
            return /=$/.test(like) ? url : url.replace(/=+$/, '');
        },
    };
}

function isText(buf) { return !buf.includes(0); }

function cleanEntry(e, rw, seal) {
    if (e.kind === 'dns') {
        let n4 = 0; let n6 = 0;
        return { ...e, url: rw.url(`https://${e.url}`).replace(/^https:\/\//, ''),
            answer: (e.answer || []).map((a) => ({ ...a, address: a.family === 6 ? `2001:db8::${++n6}` : `192.0.2.${++n4}` })) };
    }
    const out = { ...e };
    for (const k of ['url', 'loose', 'pathKey', 'finalUrl', 'error']) if (typeof out[k] === 'string') out[k] = rw.text(out[k]);
    if (out.error && typeof out.error === 'object') out.error = JSON.parse(rw.text(JSON.stringify(out.error)));
    const headers = (e.headers || []).filter((h) => KEEP_HEADERS.has(String(h[0]).toLowerCase()));
    const gz = (e.headers || []).some((h) => /^content-encoding$/i.test(h[0]) && /gzip/i.test(h[1]));
    if (typeof e.body === 'string' && e.body) {
        let b = Buffer.from(e.body, 'base64');
        if (gz) { try { b = zlib.gunzipSync(b); } catch { /* kept as is */ } }
        if (isText(b)) {
            let t = b.toString('utf8');
            // Sealed link values in a JSON answer: open, rewrite, seal again.
            if (seal && e.status === 200 && /\/api\//.test(e.url)) {
                try {
                    const j = JSON.parse(t);
                    for (const v of Object.values(j)) {
                        if (v && typeof v === 'object' && typeof v.url === 'string' && v.url) {
                            try { v.url = seal.seal(rw.text(seal.open(v.url)), v.url); } catch { v.url = rw.text(v.url); }
                        }
                    }
                    t = JSON.stringify(j);
                } catch { /* not JSON */ }
            }
            b = Buffer.from(rw.text(t), 'utf8');
        }
        out.body = b.toString('base64');
        out.headers = headers.filter((h) => !/^content-length$/i.test(h[0])).map((h) => [h[0], rw.text(h[1])]);
        if (!isText(b)) out.headers = headers.map((h) => [h[0], rw.text(h[1])]);
    } else if (e.headers) out.headers = headers.map((h) => [h[0], rw.text(h[1])]);
    return out;
}

function main() {
    const a = argv();
    const root = path.resolve(__dirname, '..', '..');
    const records = JSON.parse(fs.readFileSync(path.join(root, 'lib/providers/records.json'), 'utf8'));
    const rec = records.providers.find((r) => r.id === a.id);
    if (!rec || !a.cases || !a.rows || !a.out) { console.error('usage: replay-fixture.js --id <id> --cases <dir> --rows <server rows json> --out <dir>'); process.exit(2); }
    const keep = new Set(['api.tmdb.org', 'api.themoviedb.org']);
    for (const m of JSON.stringify(rec).matchAll(/https?:\/\/([a-z0-9.-]+)/gi)) keep.add(m[1].toLowerCase());
    const rw = makeRewriter(keep);
    const seal = rec.config && /^[0-9a-f]{64}$/i.test(String(rec.config.key || '')) ? sealer(rec.config.key) : null;
    const rows = JSON.parse(fs.readFileSync(a.rows, 'utf8'));
    fs.mkdirSync(a.out, { recursive: true });
    for (const name of Object.keys(rows).sort()) {
        const src = path.join(a.cases, name, 'cassette.json.gz');
        if (!fs.existsSync(src)) { console.error(`missing ${src}`); process.exit(1); }
        const c = JSON.parse(zlib.gunzipSync(fs.readFileSync(src)));
        const meta = { startEpochMs: c.meta.startEpochMs, seed: c.meta.seed, case: c.meta.case, mode: c.meta.mode };
        const clean = { meta, entries: c.entries.map((e) => cleanEntry(e, rw, seal)) };
        fs.mkdirSync(path.join(a.out, name), { recursive: true });
        fs.writeFileSync(path.join(a.out, name, 'cassette.json.gz'), zlib.gzipSync(JSON.stringify(clean), { level: 9 }));
    }
    const node = JSON.parse(rw.text(JSON.stringify(rows)));
    fs.writeFileSync(path.join(a.out, 'node.json'), JSON.stringify(node, null, 1) + '\n');
    console.log(`cases ${Object.keys(rows).length}; hosts kept ${[...keep].sort().join(', ')}; hosts replaced ${rw.hosts.size}`);
}

if (require.main === module) main();
module.exports = { makeRewriter, sealer };
