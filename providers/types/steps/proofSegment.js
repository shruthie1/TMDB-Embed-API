'use strict';
// Part C (proof) helper: the first segment (or first file bytes) verdict of one row, from one read.
//   firstSegment({ text, url, headers, altHeaders, capMs, fetch, tracks, book }) -> { verdict, headers, profile, tracks }
//   verdict: 'ok' | 'disguised' (an image head) | <HTTP status> | null (unknown) | undefined (no answer in capMs).
//   text null = a file row (bytes of url itself); else a master or media playlist.
//   One alternate header profile on a 403 or 429 (lib/selfheal/headerProfile fetchProfiled): `headers` and
//   `profile` are the set that worked when it differs from the row's (same host as the row only).
//   tracks: true reads 20 TS packets and gives their PMT audio tracks (lib/media/tsLanguages).
const hls = require('../../../lib/media/hlsManifest');
const headerProfile = require('../../../lib/selfheal/headerProfile');
const tsLang = require('../../../lib/media/tsLanguages');

const OK = 'ok';
const DISGUISED = 'disguised';
const SEGMENT_HEAD_BYTES = 188 * 20;
const MEDIA_BOXES = new Set(['ftyp', 'styp', 'moof', 'moov', 'sidx', 'free', 'mdat']);

function looksLikeImage(bytes) {
    const b = Buffer.from(bytes || []);
    const png = b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
    const jpg = b[0] === 0xff && b[1] === 0xd8;
    const gif = b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46;
    return png || jpg || gif;
}

function looksLikeMedia(bytes) {
    const b = Buffer.from(bytes || []);
    if (b[0] === 0x47 && !looksLikeImage(b) && b.some((x) => x > 0x7e || (x < 0x20 && x !== 9 && x !== 10 && x !== 13))) return true;
    if (b.length >= 8 && MEDIA_BOXES.has(b.subarray(4, 8).toString('latin1'))) return true;
    if (b.length >= 3 && b.subarray(0, 3).toString('latin1') === 'ID3') return true;
    if (b.length >= 2 && b[0] === 0xff && (b[1] & 0xf6) === 0xf0) return true;
    return b.length >= 4 && b.readUInt32BE(0) === 0x1a45dfa3;
}

const isMediaPlaylist = (text) => !hls.parseLevels(text, 'https://x.invalid/').length && /^#EXTINF/m.test(String(text || ''));
const hostOf = (u) => { try { return new URL(u).host; } catch { return null; } };
const cancel = (r) => { if (r && r.body && r.body.cancel) r.body.cancel().catch(() => {}); };

async function headBytes(res, n = 16) {
    if (!res.body || typeof res.body.getReader !== 'function') return Buffer.from(await res.arrayBuffer()).subarray(0, n);
    const reader = res.body.getReader();
    const parts = [];
    let got = 0;
    try {
        while (got < n) {
            const { done, value } = await reader.read();
            if (done) break;
            parts.push(Buffer.from(value));
            got += value.length;
        }
    } finally { reader.cancel().catch(() => {}); }
    return Buffer.concat(parts).subarray(0, n);
}

async function firstUri(res) {
    const find = (text) => text.split(/\r?\n/).slice(0, -1).map((l) => l.trim()).find((l) => l && !l.startsWith('#'));
    if (!res.body || typeof res.body.getReader !== 'function') return find(`${await res.text()}\n`) || null;
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let text = '';
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (value) text += dec.decode(value, { stream: !done });
            const hit = find(done ? `${text}\n` : text);
            if (hit || done || text.length > 256 * 1024) return hit || null;
        }
    } finally { reader.cancel().catch(() => {}); }
}

function profiled(o, url, range, signal) {
    const opts = { init: { headers: { Range: range }, signal }, refererHeaders: o.altHeaders || null };
    if (o.book) opts.book = o.book;
    return headerProfile.fetchProfiled(o.fetch, url, o.headers || {}, opts);
}

async function fileVerdict(o, out, signal) {
    const p = await profiled(o, o.url, 'bytes=0-15', signal);
    if (!p.res.ok) { cancel(p.res); return { ...out, verdict: p.res.status }; }
    if (JSON.stringify(p.headers) !== JSON.stringify(o.headers || {})) Object.assign(out, { headers: p.headers, profile: p.profile });
    return { ...out, verdict: looksLikeMedia(await headBytes(p.res)) ? OK : null };
}

async function segmentVerdict(o, out, signal) {
    const media = isMediaPlaylist(o.text);
    const level = media ? { url: o.url } : hls.parseLevels(o.text, o.url)[0];
    if (!level || !level.url) return out;
    let seg;
    if (media) seg = String(o.text).split(/\r?\n/).map((l) => l.trim()).find((l) => l && !l.startsWith('#')) || null;
    else {
        const v = await o.fetch(level.url, { headers: o.headers || {}, signal });
        if (!v.ok) return { ...out, verdict: v.status };
        seg = await firstUri(v);
    }
    if (!seg) return out;
    const segUrl = hls.resolveUri(seg, level.url);
    const p = await profiled(o, segUrl, `bytes=0-${o.tracks ? SEGMENT_HEAD_BYTES - 1 : 15}`, signal);
    if (!p.res.ok) { cancel(p.res); return { ...out, verdict: p.res.status }; }
    if (hostOf(segUrl) === hostOf(o.url) && JSON.stringify(p.headers) !== JSON.stringify(o.headers || {})) Object.assign(out, { headers: p.headers, profile: p.profile });
    const bytes = await headBytes(p.res, o.tracks ? SEGMENT_HEAD_BYTES : 16);
    const head = bytes.subarray(0, 16);
    const verdict = looksLikeImage(head) ? DISGUISED : looksLikeMedia(head) ? OK : null;
    if (verdict === OK && o.tracks && bytes[0] === 0x47) { try { out.tracks = tsLang.pmtAudioTracks(bytes); } catch { /* no tag: unknown */ } }
    return { ...out, verdict };
}

function firstSegment(o) {
    const cap = Math.max(1, Number(o.capMs) || 1);
    const out = { verdict: null, headers: null, profile: null, tracks: null };
    const signal = AbortSignal.timeout(cap);
    let timer;
    const late = new Promise((res) => { timer = setTimeout(() => res({ ...out, verdict: undefined }), cap); });
    const read = (o.text == null ? fileVerdict(o, out, signal) : segmentVerdict(o, out, signal)).catch(() => ({ ...out, verdict: null }));
    return Promise.race([read, late]).finally(() => clearTimeout(timer));
}

module.exports = { firstSegment, looksLikeImage, looksLikeMedia, isMediaPlaylist, OK, DISGUISED };
