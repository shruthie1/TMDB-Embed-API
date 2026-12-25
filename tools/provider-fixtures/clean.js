'use strict';
// Turn one provider run into a cleaned fixture that is safe for a PUBLIC repo.
//
// Kept: every row field name, provider, label, group, languages, audio tracks
// (language, name, codec, channels, flags), languageSource/State, subtitles
// (language and count), quality, levels (height, codecs), codec, header
// NAMES, route, host pattern, response status and array props (notListed,
// upstreamError, ...).
// Dropped: URLs, query strings, header values, tokens, keys, cookies, ids
// that look like session values.

const SAFE_STRING_FIELDS = new Set([
    'provider', 'providerGroup', 'serverLabel', 'name', 'title', 'label', 'group', 'quality', 'container', 'type',
    'codec', 'videoCodec', 'audioCodec', 'languageSource', 'languageState', 'route', 'routeReason', 'source',
    'server', 'kind', 'format', 'resolution', 'hdr', 'dynamicRange', 'origin', 'mode', 'state', 'reason',
    'language', 'lang', 'languageCode', 'languageName', 'audioLanguage', 'upstreamError', 'error', 'failedProvider', 'throttleScope', 'dropReason', 'cause',
]);
const URL_FIELDS = /^(url|uri|directUrl|proxyUrl|originalUrl|src|file|link|master|playlist|manifest|mpd|hls|mp4|stream|streamUrl|videoUrl|audioUrl|poster|thumbnail|thumbs|image)$/i;
const HEADER_FIELDS = new Set(['headers', 'requestHeaders', 'proxyHeaders', 'httpHeaders', 'directHeaders', 'streamHeaders', 'playHeaders']);

// A run of 12+ word characters with both letters and digits reads as a token.
function tokenish(s) {
    const runs = String(s).match(/[A-Za-z0-9_-]{12,}/g) || [];
    return runs.some((r) => /[0-9]/.test(r) && /[A-Za-z]/.test(r));
}
function safeString(s) {
    s = String(s);
    if (/^[a-z][a-z0-9+.-]*:\/\/\S*$/i.test(s)) return '<url>';
    // A URL inside a message (an error text) keeps only its host pattern;
    // token-like runs and query strings are masked one by one.
    s = s.replace(/[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, (m) => `<${hostPattern(m) || 'url'}>`)
        .replace(/[A-Za-z0-9_-]{12,}/g, (r) => (/[0-9]/.test(r) && /[A-Za-z]/.test(r) ? '<token>' : r))
        .replace(/\?[^\s=]+=[^\s]*/g, '?<query>');
    return s.length > 160 ? `${s.slice(0, 160)}...` : s;
}

// Host pattern: digits become #, a long random label becomes *.
function hostPattern(u) {
    let h;
    try { h = new URL(u).hostname; } catch { return null; }
    if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) return '<ip>';
    return h.split('.').map((l) => (l.length >= 10 && tokenish(l + '0a') && /\d/.test(l) ? '*' : l.replace(/\d+/g, '#'))).join('.');
}
// The upstream behind our own proxy link, as the route sends it to a browser.
function upstreamOf(u) {
    try {
        const x = new URL(u);
        for (const k of ['url', 'u', 'src']) {
            const v = x.searchParams.get(k);
            if (v && /^https?:\/\//.test(v)) return { via: x.pathname.replace(/\d+/g, '#'), url: v, proxyHeaderNames: headerNamesFromQuery(x) };
        }
        return { via: null, url: u, proxyHeaderNames: null };
    } catch { return { via: null, url: u, proxyHeaderNames: null }; }
}
function headerNamesFromQuery(x) {
    const h = x.searchParams.get('headers');
    if (!h) return null;
    try { return Object.keys(JSON.parse(h)).sort(); } catch { return ['<unparsed>']; }
}
function headerNames(h) {
    if (!h || typeof h !== 'object') return null;
    if (Array.isArray(h)) return h.map((x) => (Array.isArray(x) ? x[0] : x && x.name)).filter(Boolean).map(String).sort();
    return Object.keys(h).sort();
}

function cleanAudio(a) {
    if (!a || typeof a !== 'object') return safeString(a);
    const out = { fields: Object.keys(a).sort() };
    for (const k of ['language', 'languageCode', 'lang', 'name', 'label', 'codec', 'channels', 'default', 'tagged', 'autoselect', 'groupId', 'source']) {
        if (a[k] !== undefined) out[k] = typeof a[k] === 'string' ? safeString(a[k]) : a[k];
    }
    if (a.uri || a.url) out.hostPattern = hostPattern(a.uri || a.url);
    return out;
}
function subLang(s) {
    if (!s || typeof s !== 'object') return String(s);
    return String(s.lang || s.language || s.label || s.srclang || '?');
}
function cleanSubtitles(list) {
    if (!Array.isArray(list)) return list === undefined ? undefined : `<${typeof list}>`;
    const byLang = {};
    const fields = new Set();
    for (const s of list) {
        const l = safeString(subLang(s));
        byLang[l] = (byLang[l] || 0) + 1;
        if (s && typeof s === 'object') Object.keys(s).forEach((k) => fields.add(k));
    }
    return { count: list.length, byLanguage: Object.fromEntries(Object.entries(byLang).sort()), fields: [...fields].sort() };
}
function cleanLevels(levels) {
    if (!Array.isArray(levels)) return undefined;
    return levels.map((l) => ({ height: l && l.height, width: l && l.width, quality: l && l.quality, codecs: l && l.codecs }));
}

function cleanValue(k, v, depth = 0) {
    if (v === null || v === undefined) return v;
    if (typeof v === 'boolean' || typeof v === 'number') return v;
    if (typeof v === 'string') {
        if (URL_FIELDS.test(k)) return '<url>';
        return SAFE_STRING_FIELDS.has(k) ? safeString(v) : (v.length <= 40 && !tokenish(v) && !/[/:?=]/.test(v) ? v : `<string>`);
    }
    if (Array.isArray(v)) {
        if (v.every((x) => typeof x === 'string')) return v.map(safeString);
        if (v.every((x) => typeof x === 'number' || typeof x === 'boolean')) return v;
        return { arrayOf: v.length, fields: [...new Set(v.flatMap((x) => (x && typeof x === 'object' ? Object.keys(x) : [])))].sort() };
    }
    if (typeof v === 'object') {
        // Small records such as route {web, apk} or byteCheck {ok}: keep the
        // cleaned values, they are enums and flags.
        const keys = Object.keys(v);
        if (depth < 2 && keys.length <= 12) {
            const o = { fields: keys.slice().sort() };
            for (const kk of keys) {
                const c = cleanValue(kk, v[kk], depth + 1);
                if (c !== undefined && kk !== 'fields') o[kk] = c;
            }
            return o;
        }
        return { fields: keys.sort() };
    }
    return `<${typeof v}>`;
}

function cleanRow(row) {
    if (!row || typeof row !== 'object') return { notAnObject: typeof row };
    // Order data worked out by the server, not by the provider; test/orderLift.test.js covers it.
    if ('rankFacts' in row) { row = { ...row }; delete row.rankFacts; }
    const out = { fields: Object.keys(row).sort() };
    const handled = new Set(['url', 'audio', 'audioTracks', 'subtitles', 'subs', 'levels', 'headers', 'behaviorHints', 'languages']);
    if (row.url) {
        const up = upstreamOf(row.url);
        out.hostPattern = hostPattern(up.url);
        if (up.via) out.proxiedVia = up.via;
        if (up.proxyHeaderNames) out.proxyHeaderNames = up.proxyHeaderNames;
        try { out.urlExt = (new URL(up.url).pathname.match(/\.([a-z0-9]{2,5})$/i) || [])[1] || null; } catch { out.urlExt = null; }
    }
    if (row.languages !== undefined) out.languages = Array.isArray(row.languages) ? row.languages.map(safeString) : cleanValue('languages', row.languages);
    for (const k of ['audio', 'audioTracks']) if (row[k] !== undefined) out[k] = Array.isArray(row[k]) ? row[k].map(cleanAudio) : cleanValue(k, row[k]);
    for (const k of ['subtitles', 'subs']) if (row[k] !== undefined) out[k] = cleanSubtitles(row[k]);
    if (row.levels !== undefined) out.levels = cleanLevels(row.levels);
    for (const k of HEADER_FIELDS) if (row[k] !== undefined) { out[`${k}Names`] = headerNames(row[k]); handled.add(k); }
    if (row.behaviorHints && typeof row.behaviorHints === 'object') {
        const bh = row.behaviorHints;
        out.behaviorHints = { fields: Object.keys(bh).sort() };
        if (bh.proxyHeaders) out.behaviorHints.proxyHeaderNames = { request: headerNames(bh.proxyHeaders.request), response: headerNames(bh.proxyHeaders.response) };
        if (bh.headers) out.behaviorHints.headerNames = headerNames(bh.headers);
    }
    for (const [k, v] of Object.entries(row)) {
        if (handled.has(k) || out[k] !== undefined) continue;
        out[k] = cleanValue(k, v);
    }
    return out;
}

// Non-index props hung on the provider's returned array, e.g.
// Object.assign([], { notListed: true }).
function arrayProps(arr) {
    if (!Array.isArray(arr)) return null;
    const out = {};
    for (const k of Object.keys(arr)) {
        if (/^\d+$/.test(k)) continue;
        out[k] = cleanValue(k, arr[k]);
    }
    return out;
}

// raw: { provider, title, provider_result: {rows, props, error}, api: {status, body} }
function cleanRun(raw) {
    const pr = raw.providerResult || {};
    const api = raw.api || {};
    const body = api.body || {};
    return {
        provider: raw.provider,
        title: raw.title,
        expect: raw.expect || null,
        source: raw.source || 'live',
        providerResult: {
            threw: pr.error ? safeString(pr.error) : null,
            isArray: Boolean(pr.isArray),
            count: Array.isArray(pr.rows) ? pr.rows.length : null,
            props: pr.props || {},
            rows: (pr.rows || []).map(cleanRow),
        },
        api: {
            status: api.status ?? null,
            success: body.success ?? null,
            count: body.count ?? null,
            error: body.error ? safeString(body.error) : null,
            providerError: body.providerError ? safeString(body.providerError) : null,
            fields: Object.keys(body).sort(),
            rows: (body.streams || []).map(cleanRow),
        },
    };
}

module.exports = { cleanRun, cleanRow, arrayProps, hostPattern, tokenish, safeString };
