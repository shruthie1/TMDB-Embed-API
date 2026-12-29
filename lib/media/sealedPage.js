'use strict';
// A sealed player page (engine3 SPEC 2.7): the stream list is published plain
// (v1) or sealed in payload.k (v2, ./sealCipher.js), and each URL may be
// XOR-sealed with a page key (`pa!~`). Data only: never evaluate the page or
// downloaded JavaScript. Moved from test/helpers/hubcloudPage.js (fault 5,
// 2026-12-27); that file keeps the HubCloud error texts by passing its label.
// Used by the engine decode hook sealedPage (providers/types/hooks/sealedPage.js).
const { publicBase } = require('../mmhub/publishedSources');
const cipher = require('./sealCipher');

const LABEL = cipher.LABEL;

function publicUrl(value) {
    if (typeof value !== 'string' || /[\x00-\x20\x7f]/.test(value)) return null;
    try {
        const u = new URL(value);
        return u.protocol === 'https:' && !u.username && !u.password && publicBase(u.origin) ? u.href : null;
    } catch { return null; }
}

function unseal(value, key) {
    if (typeof value !== 'string' || value.length > 16384) return null;
    let decoded = value;
    if (value.startsWith('pa!~')) {
        if (typeof key !== 'string' || !key.length || key.length > 256 || !/^[\x20-\x7e]+$/.test(key)) return null;
        const input = value.slice(4);
        if (!/^[A-Za-z0-9_-]+$/.test(input)) return null;
        const bytes = Buffer.from(input, 'base64url');
        const secret = Buffer.from(key, 'ascii');
        for (let i = 0; i < bytes.length; i++) bytes[i] ^= secret[i % secret.length];
        decoded = bytes.toString('utf8');
    }
    return publicUrl(decoded);
}

// Seek thumbnail URLs on one stream (plain, or sealed like m3u8_url). The VTT
// is required; the sprite is optional because the VTT names its own images.
function thumbsOf(stream, key) {
    const vtt = unseal(stream?.thumbs_vtt_url, key);
    if (!vtt) return null;
    const sprite = unseal(stream?.thumbs_sprite_url, key);
    return { vtt, ...(sprite ? { sprite } : {}) };
}

// The stream list of a player payload: v1 URLs as published, v2 URLs from the
// sealed payload.k (sealCipher.decode), each unsealed with the page key, at
// most 8, deduped, with seek thumbnails. Throws when no source is left.
// opts: { secrets, signal, deadline, cap, label }. label starts the error texts
// (engine3 SPEC 10 R11); none = LABEL.
const empty = s => !(typeof s?.m3u8_url === 'string' && s.m3u8_url.length);

// The streams as published and the seal to decode (null when no stream needs it).
function sealPlan(payload, opts) {
    const item = payload.item || {};
    const streams = Array.isArray(payload.streams) && payload.streams.length ? payload.streams : [{ m3u8_url: item.video_url }];
    // v1 publishes m3u8_url in the page. v2 leaves it "" and seals it in
    // payload.k; decode only when a stream needs it, and keep any v1 URL as is.
    const k = payload.k != null && streams.slice(0, 8).some(empty)
        ? (opts.cap && Number.isInteger(payload.k?.m) ? { ...payload.k, m: Math.min(payload.k.m, opts.cap) } : payload.k) : null;
    return { item, streams, k };
}

function sourcesFrom(payload, key, plan, sealed, error, opts) {
    const label = opts.label || LABEL;
    const item = plan.item;
    let streams = plan.streams;
    let relays = [];
    let incomplete = false;
    // Seek thumbnails (docs/api/thumbnails.md): per stream, else the item's.
    let itemThumbs = null;
    if (error) {
        if (opts.signal?.aborted || !streams.slice(0, 8).some(s => !empty(s))) throw error;
        incomplete = true;
    }
    if (sealed) {
        const base = Array.isArray(payload.streams) && payload.streams.length ? payload.streams : [];
        const count = Math.max(base.length, sealed.streams.length);
        streams = Array.from({ length: count }, (_, i) => {
            const stream = { ...(base[i] || {}) };
            const patch = sealed.streams[i];
            if (patch?.label != null) stream.label = patch.label;
            if (empty(stream) && patch?.m3u8_url) stream.m3u8_url = patch.m3u8_url;
            if (patch?.thumbsVtt) stream.thumbs_vtt_url = patch.thumbsVtt;
            if (patch?.thumbsSprite) stream.thumbs_sprite_url = patch.thumbsSprite;
            return stream;
        }).filter(s => s && Object.keys(s).length);
        if (!streams.length || (streams.every(empty) && sealed.videoUrl)) streams = [{ m3u8_url: sealed.videoUrl }];
        relays = sealed.relays;
        itemThumbs = sealed.thumbs || null;
    }
    const seen = new Set();
    if (streams.length > 8) incomplete = true;
    const sources = streams.slice(0, 8).flatMap(stream => {
        const url = unseal(stream?.m3u8_url, key);
        if (!url) { incomplete = true; return []; }
        if (seen.has(url)) return [];
        seen.add(url);
        const thumbs = thumbsOf(stream, key) || thumbsOf({ thumbs_vtt_url: item.thumbs_url, thumbs_sprite_url: item.thumbs_sprite_url }, key)
            || (itemThumbs?.vtt ? { vtt: itemThumbs.vtt, ...(itemThumbs.sprite ? { sprite: itemThumbs.sprite } : {}) } : null);
        return [{ url, label: typeof stream.label === 'string' ? stream.label.slice(0, 80) : null, ...(thumbs ? { thumbs } : {}) }];
    });
    if (!sources.length) throw new Error(`${label} player has no supported public HLS source`);
    return { sources, incomplete, relays };
}

const sealOpts = opts => ({ publicUrl, signal: opts.signal, deadline: opts.deadline, ...(opts.label ? { label: opts.label } : {}) });

function sealedSources(payload, key, opts = {}) {
    const plan = sealPlan(payload, opts);
    let sealed = null, error = null;
    if (plan.k) { try { sealed = cipher.decode(plan.k, opts.secrets, sealOpts(opts)); } catch (e) { error = e; } }
    return sourcesFrom(payload, key, plan, sealed, error, opts);
}

// The same, with the proof of work yielding to the event loop (engine3 SPEC 10 R12).
async function sealedSourcesYielding(payload, key, opts = {}) {
    const plan = sealPlan(payload, opts);
    let sealed = null, error = null;
    if (plan.k) { try { sealed = await cipher.decodeYielding(plan.k, opts.secrets, sealOpts(opts)); } catch (e) { error = e; } }
    return sourcesFrom(payload, key, plan, sealed, error, opts);
}

module.exports = { publicUrl, unseal, sealedSources, sealedSourcesYielding, LABEL };
