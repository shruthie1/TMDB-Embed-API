'use strict';

// HDPlay4u publishes this data and URL decoder in its own player page.
// Parse data only: never evaluate the page, its guard, or downloaded JavaScript.
const { publicBase } = require('./publishedSources');
const v2 = require('./hubcloudV2');
const LIMIT = 1024 * 1024;

function assignment(text, name, object = false) {
    if (!/^[A-Z_]+$/.test(String(name))) return null;
    if (typeof text !== 'string' || text.length > LIMIT) throw new Error('HubCloud page size limit');
    const match = new RegExp(`\\bwindow\\.${name}\\s*=\\s*`).exec(text);
    if (!match) return null;
    const start = match.index + match[0].length;
    if (!object) {
        const value = /^"(?:[^"\\]|\\.)*"/.exec(text.slice(start));
        try { return value ? JSON.parse(value[0]) : null; } catch { return null; }
    }
    if (text[start] !== '{') return null;
    let depth = 0, string = false, escape = false;
    for (let i = start; i < text.length; i++) {
        const c = text[i];
        if (string) { if (escape) escape = false; else if (c === '\\') escape = true; else if (c === '"') string = false; continue; }
        if (c === '"') string = true;
        else if (c === '{') { if (++depth > 64) throw new Error('HubCloud page nesting limit'); }
        else if (c === '}' && --depth === 0) {
            try { return JSON.parse(text.slice(start, i + 1)); } catch { return null; }
        }
    }
    return null;
}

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

// opts: { secrets, signal, deadline } for the v2 seal (lib/mmhub/hubcloudV2.js).
function parse(html, ctx, opts = {}) {
    const payload = assignment(html, '__PA_PLAY__', true);
    const key = assignment(html, '__PA_SEAL_KEY__');
    if (!payload || payload.ok !== true || !payload.item) throw new Error('HubCloud player data unavailable');
    const item = payload.item;
    if (String(item.tmdb_id) !== String(ctx.tmdbId) || (ctx.imdbId && item.imdb_id && item.imdb_id !== ctx.imdbId))
        throw new Error('HubCloud title identity mismatch');
    if (payload.movie?.tmdb_id != null && String(payload.movie.tmdb_id) !== String(ctx.tmdbId))
        throw new Error('HubCloud contradictory title identity');
    if (ctx.type !== 'movie') {
        if (!(Number(ctx.season) > 0 && Number(ctx.episode) > 0) || Number(item.season) !== Number(ctx.season) || Number(item.episode) !== Number(ctx.episode))
            // otherEpisode: the right series, another of its episodes.
            throw Object.assign(new Error('HubCloud episode identity mismatch'), { otherEpisode: Number(item.season) > 0 && Number(item.episode) > 0 });
    } else if (Number(item.season) > 0 || Number(item.episode) > 0 || (item.type_slug && item.type_slug !== 'movie')) throw new Error('HubCloud media type mismatch');
    let streams = Array.isArray(payload.streams) && payload.streams.length ? payload.streams : [{ m3u8_url: item.video_url }];
    let relays = [];
    let incomplete = false;
    // Seek thumbnails (docs/api/thumbnails.md): per stream, else the item's.
    let itemThumbs = null;
    // v1 publishes m3u8_url in the page. v2 leaves it "" and seals it in
    // payload.k; decode only when a stream needs it, and keep any v1 URL as is.
    const empty = s => !(typeof s?.m3u8_url === 'string' && s.m3u8_url.length);
    if (payload.k != null && streams.slice(0, 8).some(empty)) {
        let sealed = null;
        try { sealed = v2.decode(payload.k, opts.secrets, { publicUrl, signal: opts.signal, deadline: opts.deadline }); }
        catch (error) {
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
    if (!sources.length) throw new Error('HubCloud player has no supported public HLS source');
    const runtime = Number(item.runtime_minutes || payload.movie?.runtime_minutes);
    return { sources, runtimeMinutes: runtime > 0 && runtime < 1440 ? runtime : null, incomplete, relays };
}

module.exports = { assignment, unseal, parse, publicUrl };
