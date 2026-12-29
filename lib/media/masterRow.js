'use strict';
// Shared engine part (was lib/media/taggedHlsRow.js until 2026-12-26): any
// server, code or engine, builds a row from an HLS master here.
// One HLS row from a master whose ONLY language source is its own
// #EXT-X-MEDIA:TYPE=AUDIO LANGUAGE tags. Used by insertunit and vidout
// (MultiMovies servers, 2026-11-24). Never a page label, never the TMDB
// original language: an untagged rendition stays unknown (CLAUDE.md #1).
//
// Also the runtime gate both use: the row's first variant against the TMDB
// runtime with the client's rule (canary runtimeVerdict, android
// PlayPolicy RUNTIME_MIN_RATIO 0.82). A wrong cut is dropped; an unreadable
// duration or unknown runtime keeps the row.

const http = require('http');
const https = require('https');
const nodeFetch = require('node-fetch');
const hls = require('./hlsManifest');
const { canonicalLanguage, trackNameLanguage } = require('../../utils/streamSchema');
const { lookupWithFallback } = require('../../utils/dnsFallback');

const agents = {
    http: new http.Agent({ keepAlive: true, lookup: lookupWithFallback }),
    https: new https.Agent({ keepAlive: true, lookup: lookupWithFallback }),
};

/** GET -> { status, text }. Uses the DNS-fallback agents (VM1 DNAME hosts). */
async function fetchText(url, headers, timeoutMs) {
    const r = await nodeFetch(url, {
        headers,
        agent: (u) => (u.protocol === 'http:' ? agents.http : agents.https),
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'follow',
    });
    return { status: r.status, text: await r.text() };
}

/**
 * GET with the same DNS-fallback agents and the process address guard, for a
 * caller that needs Retry-After, a size cap or raw bytes (an mp4 head read).
 * -> { status, text | bytes, retryAfter }. Used by atlantic and silverline.
 */
async function fetchRead(url, { signal, headers = {}, maxBytes = 1024 * 1024, bytes = false, timeoutMs = 10000 } = {}) {
    const timeout = AbortSignal.timeout(timeoutMs);
    const r = await nodeFetch(url, {
        headers,
        agent: (u) => (u.protocol === 'http:' ? agents.http : agents.https),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        redirect: 'follow',
        size: bytes ? 0 : maxBytes,
    });
    const retryAfter = r.headers.get('retry-after');
    if (!bytes) return { status: r.status, text: await r.text(), retryAfter };
    // A host that ignores Range sends the whole file: keep the first maxBytes, drop the rest.
    const parts = []; let got = 0;
    for await (const chunk of r.body) {
        parts.push(chunk); got += chunk.length;
        if (got >= maxBytes) { r.body.destroy(); break; }
    }
    return { status: r.status, bytes: Buffer.concat(parts).subarray(0, maxBytes), retryAfter };
}

// Tier from height; width lifts a letterboxed encode, never above 1080p
// (the rule the old Vidrift finder's tierOf used).
function tierOf(level) {
    const w = Number(level && level.width) || 0;
    const h = Number(level && level.height) || 0;
    const byH = h >= 2000 ? 2160 : h >= 1400 ? 1440 : h >= 1000 ? 1080 : h >= 700 ? 720 : h >= 460 ? 480 : h > 0 ? 360 : 0;
    const byW = w >= 1800 ? 1080 : w >= 1200 ? 720 : w >= 800 ? 480 : w > 0 ? 360 : 0;
    const t = Math.max(byH, byW);
    return t ? `${t}p` : null;
}

/**
 * Pure. { provider, display } name the row; headers go on every request.
 * `subtitles`: the caller's subtitle files ({url, lang, label, id}), kept
 * as given (insertunit's page `cc` list). Returns null when the master has
 * no variants.
 */
// Wave 2 W23 qualityRule 'widthOrHeight': the top-bandwidth variant, width or height decides.
function tierWidthOrHeight(levels) {
    const top = levels.slice().sort((a, b) => (b.bandwidth || 0) - (a.bandwidth || 0))[0] || {};
    const w = Number(top.width) || 0; const h = Number(top.height) || 0;
    if (w >= 3200 || h >= 2000) return '2160p';
    if (w >= 2400 || h >= 1400) return '1440p';
    if (w >= 1800 || h >= 1000) return '1080p';
    if (w >= 1200 || h >= 700) return '720p';
    if (w >= 800 || h >= 460) return '480p';
    if (w >= 600 || h >= 340) return '360p';
    return null;
}

/**
 * Wave 2 options (opt-in per record, moves/wave2/keys.md): qualityRule (W23), mediaPlaylistRow (W18:
 * a media playlist is one Auto row), trackName (W22: 'languageOnly' or 'raw' names an untagged
 * rendition), masterSubtitles (W27: { idPrefix }, SUBTITLES renditions go first).
 */
function rowFromMaster(masterText, masterUrl, { provider, display, headers, subtitles = [], qualityRule, mediaPlaylistRow, trackName, masterSubtitles }) {
    const levels = hls.parseLevels(masterText, masterUrl);
    const single = !levels.length && mediaPlaylistRow === true && hls.isMedia(masterText);
    if (!levels.length && !single) return null;
    const raw = trackName === 'raw';
    // The best variant's audio group only: insertunit repeats every rendition
    // in a failover group, which would double the Audio menu. 'raw' keeps every rendition as written.
    const group = single || raw ? null : levels[0].audioGroup;
    const renditions = hls.parseMedia(masterText, masterUrl, 'AUDIO')
        .filter((m) => !group || !m.groupId || m.groupId === group);
    const named = (m) => (trackName === 'languageOnly' ? trackNameLanguage(m.name) : raw ? (m.name || null) : null);
    const audio = renditions.map((m) => ({
        tagged: true,
        language: canonicalLanguage(m.languageCode) || named(m) || null,
        languageCode: m.languageCode || null,
        name: m.name || null,
        uri: m.url || null,
        channels: m.channels || null,
        codec: null,
        default: m.isDefault,
    }));
    const languages = [...new Set(audio.map((a) => a.language).filter(Boolean))];
    const quality = (single ? null : qualityRule === 'widthOrHeight' ? tierWidthOrHeight(levels) : tierOf(levels[0])) || 'Auto';
    const fromMaster = [];
    if (masterSubtitles) {
        for (const m of hls.parseMedia(masterText, masterUrl, 'SUBTITLES')) {
            if (!m.url || /\.m3u8?(?=$|[?#])/i.test(m.url) || fromMaster.some((x) => x.url === m.url)) continue;
            const lang = canonicalLanguage(m.languageCode) || m.name || `Subtitle ${fromMaster.length + 1}`;
            fromMaster.push({ url: m.url, lang, id: `${masterSubtitles.idPrefix || 'sub'}-m${fromMaster.length}` });
        }
    }
    const given = (Array.isArray(subtitles) ? subtitles : []).filter((x) => x && x.url && !fromMaster.some((m) => m.url === x.url)).map((x) => ({ ...x }));
    // No language word in name/title when untagged: normaliseStream would
    // read one back from the label.
    const label = languages.length ? languages.join('/') : 'Unknown';
    return {
        name: `${display} | ${quality}`,
        title: `${display} · ${label}`,
        url: masterUrl,
        provider,
        quality,
        container: 'hls',
        // 'raw' and single rows keep languages that are not on an audio entry (stated, file tags).
        ...(raw || single ? {} : { audioTagsOnly: true }),
        languages,
        audio,
        selectableAudio: raw ? audio.length > 0 : audio.some((a) => a.language),
        levels: levels.map((l) => ({ height: l.height, ...(l.width > 0 ? { width: l.width } : {}), quality: tierOf(l), bandwidth: l.bandwidth, codecs: l.codecs })),
        codecs: hls.masterCodecs(masterText),
        videoCodec: hls.videoCodecFamily(hls.masterCodecs(masterText)) || null,
        subtitles: [...fromMaster, ...given],
        headers: { ...headers },
    };
}

/**
 * The length rule (one function, a setting per record). `oneLevel`: below 0.82
 * of the TMDB runtime is a wrong film (canary.runtimeVerdict). `twoLevel`: 0.6
 * to 0.82 is a shorter copy, kept (canary.filmLengthVerdict). The rule comes
 * from the record (lengthRuleOf), never stored: every server keeps today's rule.
 * Returns 'ok' | 'shorter' | 'mismatch' | 'unknown' ('shorter' only with twoLevel).
 */
const LENGTH_RULES = Object.freeze(['oneLevel', 'twoLevel']);
function lengthVerdict(rule, seconds, runtimeMin) {
    const canary = require('../selfheal/canary');
    if (!LENGTH_RULES.includes(rule)) throw new Error(`unknown length rule ${rule}`);
    return rule === 'twoLevel' ? canary.filmLengthVerdict(seconds, runtimeMin) : canary.runtimeVerdict(seconds, runtimeMin);
}
/**
 * The record's length rule: source.lengthProof.rule when the record sets it
 * (engine 3, wave 1 K2); else json-source with source.engine 2 or more is
 * twoLevel; engine 1, catalogue-hls, linked and embed-hls are oneLevel.
 */
function lengthRuleOf(record) {
    const r = record || {};
    const set = r.source && r.source.lengthProof && r.source.lengthProof.rule;
    if (r.type === 'json-source' && Number.isInteger(r.source.engine) && r.source.engine >= 3 && LENGTH_RULES.includes(set)) return set;
    const engine = r.source && Number.isInteger(r.source.engine) ? r.source.engine : 1;
    return r.type === 'json-source' && engine >= 2 ? 'twoLevel' : 'oneLevel';
}

/**
 * 'ok' | 'mismatch' | 'unknown' for a fetched master, reading its smallest
 * variant (1 GET). `get(url)` -> { status, text }. `rule` (default oneLevel):
 * the length rule; twoLevel can also give 'shorter'.
 */
async function runtimeCheck(masterText, masterUrl, runtimeMin, get, rule = 'oneLevel') {
    if (!(Number(runtimeMin) > 0)) return { verdict: 'unknown', seconds: null };
    const levels = hls.parseLevels(masterText, masterUrl);
    const smallest = levels[levels.length - 1];
    if (!smallest || !smallest.url) return { verdict: 'unknown', seconds: null };
    try {
        const r = await get(smallest.url);
        if (!(r.status >= 200 && r.status < 300)) return { verdict: 'unknown', seconds: null };
        // A playlist cut at the read limit (read.cut) has no whole length: unknown, never a wrong film.
        if (r.cut === true) return { verdict: 'unknown', seconds: null };
        const seconds = hls.parseDuration(r.text);
        return { verdict: lengthVerdict(rule, seconds, runtimeMin), seconds };
    } catch {
        return { verdict: 'unknown', seconds: null };
    }
}

module.exports = { rowFromMaster, runtimeCheck, lengthVerdict, lengthRuleOf, LENGTH_RULES, fetchText, fetchRead, tierOf, _agents: agents };
