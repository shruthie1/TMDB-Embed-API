'use strict';

// Sealed page payload, version 2: payload.k = {v:2,s,c,m,b} carries the master
// URLs that streams[].m3u8_url used to hold. Moved from test/helpers/hubcloudV2.js
// (fault 5, 2026-12-27), which re-exports it with its own error label. Spec and
// evidence: docs/diagnostics/2026-12-19-hubcloud-v2-payload.md.
//   1. proof of work: n in 0..m with sha256(s + String(n)) hex == c
//   2. key = sha256(`${s}:${n}:${secret}`)
//   3. keystream block i = sha256(key || uint32BE(i))
//   4. plaintext = base64(b) XOR keystream, a JSON patch list [[path, value], ...]
// The secret is built at runtime by the page bundle and is not in the HTML, so
// it is config (the record's secrets, first is current). Data only: no page JS.
const crypto = require('crypto');
const { publicBase } = require('../mmhub/publishedSources');

const POW_CAP = 1000000;
const MAX_CIPHER_BYTES = 64 * 1024;
const MAX_STREAM_INDEX = 63;
const MAX_RELAYS = 3;
const MEMO_TTL_MS = 10 * 60 * 1000;
const MEMO_MAX = 64;
const SECRET_RE = /^[a-f0-9]{64}$/;
const STREAM_FIELDS = new Set(['m3u8_url', 'label', 'thumbs_vtt_url', 'thumbs_sprite_url']);
// Seek thumbnails (docs/api/thumbnails.md): kept, never counted as a master.
const THUMB_KEYS = { thumbs_vtt_url: 'thumbsVtt', thumbs_sprite_url: 'thumbsSprite' };
const ITEM_THUMB_KEYS = { thumbs_url: 'vtt', thumbs_sprite_url: 'sprite' };

const memo = new Map();
const _counters = { pow: 0 };
const sha = value => crypto.createHash('sha256').update(value).digest();

function secretsFrom(list) {
    const out = [];
    for (const s of Array.isArray(list) ? list : []) if (typeof s === 'string' && SECRET_RE.test(s) && !out.includes(s)) out.push(s);
    return out;
}

// Error texts start with `label`: the caller's name (engine3 SPEC 10 R11).
const LABEL = 'sealed page';

function checkShape(k, label = LABEL) {
    if (!k || typeof k !== 'object' || Array.isArray(k)) throw new Error(`${label} payload seal unavailable`);
    if (k.v !== 2) throw new Error(`${label} payload version ${String(k.v).slice(0, 16)} unsupported`);
    if (typeof k.s !== 'string' || !/^[A-Za-z0-9]{1,64}$/.test(k.s)) throw new Error(`${label} payload salt invalid`);
    if (typeof k.c !== 'string' || !/^[a-f0-9]{64}$/.test(k.c)) throw new Error(`${label} payload target invalid`);
    if (!Number.isInteger(k.m) || k.m < 0) throw new Error(`${label} payload work bound invalid`);
    if (typeof k.b !== 'string' || !k.b.length || k.b.length > Math.ceil(MAX_CIPHER_BYTES / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(k.b))
        throw new Error(`${label} payload ciphertext invalid`);
}

// The loop is synchronous, so a timer abort cannot fire inside it: poll the
// signal and the wall-clock deadline every 4096 tries.
function proofOfWork(k, { signal, deadline, label = LABEL } = {}) {
    _counters.pow++;
    const limit = Math.min(k.m, POW_CAP);
    for (let i = 0; i <= limit; i++) {
        if ((i & 4095) === 0) {
            if (signal?.aborted) throw signal.reason || new Error(`${label} cancelled`);
            if (deadline && Date.now() > deadline) throw new Error(`${label} proof of work over budget`);
        }
        if (sha(k.s + i).toString('hex') === k.c) return i;
    }
    throw new Error(`${label} proof of work not found`);
}

// engine3 SPEC 10 R12: the same search, same limit and result, yielding to the
// event loop every YIELD_EVERY tries so a timer can fire, and stopped with an
// abort error once the signal fires.
const YIELD_EVERY = 8192;
const aborted = (label) => Object.assign(new Error(`${label} proof of work cancelled`), { name: 'AbortError' });
async function proofOfWorkYielding(k, { signal, deadline, label = LABEL } = {}) {
    _counters.pow++;
    const limit = Math.min(k.m, POW_CAP);
    for (let i = 0; i <= limit; i++) {
        if (i % YIELD_EVERY === 0) {
            if (i) await new Promise((resolve) => setImmediate(resolve));
            if (signal?.aborted) throw aborted(label);
            if (deadline && Date.now() > deadline) throw new Error(`${label} proof of work over budget`);
        }
        if (sha(k.s + i).toString('hex') === k.c) return i;
    }
    throw new Error(`${label} proof of work not found`);
}

function decrypt(cipher, key) {
    const out = Buffer.alloc(cipher.length);
    const counter = Buffer.alloc(4);
    for (let block = 0; block * 32 < cipher.length; block++) {
        counter.writeUInt32BE(block);
        const stream = sha(Buffer.concat([key, counter]));
        for (let j = 0; j < 32 && block * 32 + j < cipher.length; j++) out[block * 32 + j] = cipher[block * 32 + j] ^ stream[j];
    }
    return out;
}

// Keep only the patches the parser needs: master URLs, labels, seek thumbnail
// URLs and relays. Unknown paths are ignored, never applied to anything.
function patchesFrom(plain, publicUrl) {
    let list;
    try { list = JSON.parse(plain.toString('utf8')); } catch { return null; }
    if (!Array.isArray(list) || !list.length) return null;
    const result = { streams: [], videoUrl: null, relays: [], thumbs: null };
    let urls = 0;
    for (const entry of list) {
        if (!Array.isArray(entry) || entry.length !== 2 || !Array.isArray(entry[0])) return null;
        const [path, value] = entry;
        if (path[0] !== 'p') continue;
        if (path.length === 4 && path[1] === 'streams' && Number.isInteger(path[2]) && path[2] >= 0 && path[2] <= MAX_STREAM_INDEX && STREAM_FIELDS.has(path[3])) {
            if (typeof value !== 'string') continue;
            const slot = result.streams[path[2]] || (result.streams[path[2]] = {});
            if (path[3] === 'label') slot.label = value.slice(0, 80);
            else if (THUMB_KEYS[path[3]]) { if (publicUrl(value)) slot[THUMB_KEYS[path[3]]] = value; }
            else if (publicUrl(value)) { slot.m3u8_url = value; urls++; }
        } else if (path.length === 3 && path[1] === 'item' && path[2] === 'video_url') {
            if (publicUrl(value)) { result.videoUrl = value; urls++; }
        } else if (path.length === 3 && path[1] === 'item' && ITEM_THUMB_KEYS[path[2]]) {
            if (typeof value === 'string' && publicUrl(value)) (result.thumbs || (result.thumbs = {}))[ITEM_THUMB_KEYS[path[2]]] = value;
        } else if (path.length === 2 && path[1] === 'rv' && Array.isArray(value)) {
            for (const host of value.slice(0, 16)) {
                const origin = typeof host === 'string' ? publicBase(host) : null;
                // An origin with no path only: "https://h.example" or "https://h.example/".
                if (origin && (host === origin || host === `${origin}/`) && !result.relays.includes(origin) && result.relays.length < MAX_RELAYS)
                    result.relays.push(origin);
            }
        }
    }
    return urls ? result : null;
}

function remember(key, value) {
    if (memo.size >= MEMO_MAX && !memo.has(key)) memo.delete(memo.keys().next().value);
    memo.delete(key);
    memo.set(key, { value, at: Date.now() });
}

/** Shape, secrets, memo and cipher of a seal: { hit } from the memo, else { keys, digest, cipher }. */
function prepare(k, secrets, label) {
    checkShape(k, label);
    const keys = secretsFrom(secrets);
    if (!keys.length) throw new Error(`${label} seal secret rejected: no valid secret configured`);
    const digest = sha(k.b).toString('hex').slice(0, 16);
    for (const secret of keys) {
        const hit = memo.get(`${k.s}|${k.c}|${digest}|${secret}`);
        if (hit && Date.now() - hit.at < MEMO_TTL_MS) return { hit: hit.value };
    }
    const cipher = Buffer.from(k.b, 'base64');
    if (!cipher.length || cipher.length > MAX_CIPHER_BYTES) throw new Error(`${label} payload ciphertext invalid`);
    return { keys, digest, cipher };
}

/** The first secret whose plaintext is a patch list with a public master URL, remembered. */
function open(k, { keys, digest, cipher }, n, publicUrl, label) {
    for (let i = 0; i < keys.length; i++) {
        const found = patchesFrom(decrypt(cipher, sha(`${k.s}:${n}:${keys[i]}`)), publicUrl);
        if (found) {
            const value = { ...found, secretIndex: i };
            remember(`${k.s}|${k.c}|${digest}|${keys[i]}`, value);
            return value;
        }
    }
    throw new Error(`${label} seal secret rejected`);
}

/**
 * Decode a v2 seal. secrets: the record's seal secrets, first is current; the first
 * whose plaintext is a patch list with a public master URL wins.
 * Returns { streams: [{m3u8_url,label,thumbsVtt,thumbsSprite}], videoUrl, relays: [origin],
 * thumbs: {vtt,sprite} | null (item level), secretIndex }. label: error text start.
 */
function decode(k, secrets, { publicUrl, signal, deadline, label = LABEL } = {}) {
    const p = prepare(k, secrets, label);
    if (p.hit) return p.hit;
    return open(k, p, proofOfWork(k, { signal, deadline, label }), publicUrl, label);
}

/** decode with the yielding proof of work (engine3 SPEC 10 R12): a promise of the same result. */
async function decodeYielding(k, secrets, { publicUrl, signal, deadline, label = LABEL } = {}) {
    const p = prepare(k, secrets, label);
    if (p.hit) return p.hit;
    return open(k, p, await proofOfWorkYielding(k, { signal, deadline, label }), publicUrl, label);
}

// Test helper: the site's algorithm run forwards, to build fixtures.
function _encrypt(patches, secret, { s = '0123456789abcdef', n = 1234, m = 150000 } = {}) {
    const plain = Buffer.from(JSON.stringify(patches), 'utf8');
    const c = sha(s + n).toString('hex');
    return { v: 2, s, c, m, b: decrypt(plain, sha(`${s}:${n}:${secret}`)).toString('base64') };
}

module.exports = { decode, decodeYielding, secretsFrom, LABEL, SECRET_RE, POW_CAP, MAX_CIPHER_BYTES, MEMO_TTL_MS, _counters, _encrypt,
    _resetMemo: () => { memo.clear(); _counters.pow = 0; } };
