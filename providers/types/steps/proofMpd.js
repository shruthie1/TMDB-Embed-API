'use strict';
// Part C (proof) helper: the audio tag of a DASH manifest that sits beside a source. The host and the signing
// parameters come from the record (languages.oneClaimWins.evidence.mpd); no server is named here.
//   mpdUrlOf(url, { host, signParams }) -> the signed manifest url, or null
//   mpdAudioLang(text) -> the one audio lang (lower case), or null (none, several or empty)
//   mpdTag(url, { fetch, headers, timeoutMs, remember }) -> { ok: true, lang, durationSec } | { ok: false, error }

function layersOf(url) {
    const layers = [];
    let u = String(url || '');
    for (let i = 0; i < 4; i++) {
        let p;
        try { p = new URL(u); } catch { break; }
        layers.push(p);
        const inner = p.searchParams.get('url');
        if (!inner || !/^https?:/i.test(inner)) break;
        u = inner;
    }
    return layers;
}

function mpdUrlOf(url, { host, signParams }) {
    const layers = layersOf(url);
    const target = layers[layers.length - 1];
    if (!target || target.host !== host || !/^\/dash\/[^/]+\//.test(target.pathname)) return null;
    const from = [...layers].reverse().find((l) => signParams.every((k) => l.searchParams.has(k)));
    if (!from) return null;
    const q = signParams.map((k) => `${k}=${encodeURIComponent(from.searchParams.get(k))}`).join('&');
    return `https://${host}${target.pathname.replace(/[^/]*$/, 'index.mpd')}?${q}`;
}

function mpdAudioLang(text) {
    const langs = new Set();
    for (const m of String(text || '').matchAll(/<AdaptationSet\b[^>]*>/g)) {
        const tag = m[0];
        if (!/contentType="audio"|mimeType="audio\//.test(tag)) continue;
        const l = (/\slang="([^"]*)"/.exec(tag) || [])[1];
        if (l && l.trim()) langs.add(l.trim().toLowerCase());
    }
    return langs.size === 1 ? [...langs][0] : null;
}

async function mpdTag(url, o) {
    const cap = Math.max(1, Number(o.timeoutMs) || 1);
    try {
        const r = await o.fetch(url, { headers: o.headers || {}, signal: AbortSignal.timeout(cap) });
        if (!r.ok) { if (r.body && r.body.cancel) r.body.cancel().catch(() => {}); return { ok: false, error: `HTTP ${r.status}` }; }
        const text = await r.text();
        if (!/<MPD\b/.test(text)) return { ok: false, error: 'not an MPD' };
        let parsed = null;
        if (o.remember) { try { parsed = o.remember(url, text); } catch (e) { return { ok: false, error: e.message }; } }
        return { ok: true, lang: mpdAudioLang(text), durationSec: Number(parsed && parsed.duration) || null };
    } catch (e) {
        return { ok: false, error: e && e.name === 'TimeoutError' ? `no answer in ${cap}ms` : (e && e.message) || String(e) };
    }
}

module.exports = { mpdUrlOf, mpdAudioLang, mpdTag };
