'use strict';
// Part B helper (not a part): what kind of media an answer item is.
// `fields.kind`: a stated kind maps to a row shape; other kinds are counted.
// `media.containerProbe`: the kind from the url, else from 16 bytes.

const KIND_TEXT_MAX = 16;

/**
 * Splits answer items by their stated kind. `rule`: { path, as: { <kind>: 'master'|'file' } }.
 * Items without a url are left out (as today). Returns { items: [{ item, as }], unsupported: [{ url, kind }] }.
 */
function splitByKind(list, rule) {
    const path = (rule && rule.path) || 'kind';
    const as = (rule && rule.as) || {};
    const withUrl = (Array.isArray(list) ? list : []).filter((s) => s && s.url);
    const items = [];
    const unsupported = [];
    for (const s of withUrl) {
        const kind = s[path];
        if (Object.prototype.hasOwnProperty.call(as, kind)) items.push({ item: s, as: as[kind] });
        else unsupported.push({ url: s.url, kind: String(kind || '?').slice(0, KIND_TEXT_MAX) });
    }
    return { items, unsupported };
}

/** Unsupported items not counted before (`seen`: a Set of urls, kept by the caller for the title). */
function newUnsupported(seen, unsupported) {
    const out = [];
    for (const u of unsupported || []) {
        if (seen.has(u.url)) continue;
        seen.add(u.url);
        out.push(u);
    }
    return out;
}

/** The kind from the url extension alone, or null. A .mkv file plays as a file ('mp4' shape). */
function containerFromUrl(url) {
    if (/\.m3u8(\?|$)/i.test(url)) return 'hls';
    if (/\.(mp4|mkv)(\?|$)/i.test(url)) return 'mp4';
    return null;
}

/** The kind from the first bytes and the content type, or null. */
function containerFromHead(head, contentType) {
    const type = String(contentType || '').toLowerCase();
    const b = Buffer.from(head || []).subarray(0, 16);
    if (b.toString('latin1').startsWith('#EXTM3U') || /mpegurl/.test(type)) return 'hls';
    if (b.subarray(4, 8).toString('latin1') === 'ftyp' || /video\/mp4/.test(type)) return 'mp4';
    if (/matroska|x-mkv/.test(type)) return 'mkv';
    return null;
}

/**
 * `media.containerProbe { bytes: 16, timeoutMs, fallback }`: the url extension,
 * else one 16-byte read. No answer, an error or unknown bytes give `fallback`.
 * `fetchImpl` and `log` are given by the caller.
 */
async function probeContainer(url, headers, { fallback, timeoutMs, fetchImpl, log = () => {} }) {
    const byUrl = containerFromUrl(url);
    if (byUrl) return byUrl;
    try {
        const res = await fetchImpl(url, { headers: { ...headers, Range: 'bytes=0-15' }, signal: AbortSignal.timeout(timeoutMs) });
        const head = Buffer.from(await res.arrayBuffer()).subarray(0, 16);
        const kind = containerFromHead(head, res.headers && res.headers.get ? res.headers.get('content-type') : '');
        if (kind) return kind;
    } catch (e) {
        log(`container probe failed: ${e.message}; assuming ${fallback}`);
    }
    return fallback;
}

/** `rows.fileUrlSuffix`: a file row's url gets `#.<container>` so the proxy picks its file route. */
function fileUrlSuffix(url, container) {
    return container === 'mp4' || container === 'mkv' ? `${url}#.${container}` : url;
}

module.exports = { splitByKind, newUnsupported, containerFromUrl, containerFromHead, probeContainer, fileUrlSuffix };
