'use strict';
// Part B helper (not a part): what a row says about its media. Pure.
// Codec from a master or a url pattern, subtitle lists, and the length taken
// from evidence already read (no extra request).

const hls = require('../../../lib/media/hlsManifest');

/** The url and, when it decodes, the url decoded once, joined by a space. */
function withDecoded(url) {
    let u = String(url || '');
    try { u += ' ' + decodeURIComponent(u); } catch { /* keep raw */ }
    return u;
}

/**
 * `fields.codecPattern { pattern, codec }`: the master's CODECS first; else the
 * url (and the url decoded once, for a wrapped url) matched to the pattern.
 * Never a drop: a row with no codec keeps playing.
 */
function codecFromMaster(masterText, masterUrl, rule) {
    const stated = hls.videoCodecFamily(hls.masterCodecs(masterText));
    if (stated) return stated;
    if (!rule || !rule.pattern) return null;
    return new RegExp(rule.pattern, 'i').test(withDecoded(masterUrl)) ? (rule.codec || 'hevc') : null;
}

/** An HLS playlist url, also inside a wrapped (encoded) url. */
function isPlaylistUrl(url) {
    return /\.m3u8?(?=$|[?#&\s])/i.test(withDecoded(url));
}

/**
 * `subtitles.fromMaster { filesOnly: true, idPrefix }`: the master's SUBTITLES
 * renditions that are vtt/srt files (a playlist there blocked start on old apps).
 */
function masterSubtitleFiles(masterText, masterUrl, { idPrefix = 'sub' } = {}) {
    return hls.parseMedia(masterText, masterUrl, 'SUBTITLES')
        .filter((s) => s.url && !isPlaylistUrl(s.url))
        .map((s, i) => ({ url: s.url, lang: s.languageCode || s.name || `Subtitle ${i + 1}`, id: `${idPrefix}-${i}` }));
}

const firstOf = (o, names) => { for (const n of names) if (o[n]) return o[n]; return null; };

/**
 * A subtitle list from an answer. `shape`: { url: [names], lang: [names],
 * langDefault: 'numbered' | text, id: [names] (else the index), idPrefix,
 * urlString: true (only a non-empty string url), spaces: true (spaces to %20) }.
 * The index counts kept entries only.
 */
function answerSubtitles(list, shape) {
    if (!Array.isArray(list)) return [];
    const s = shape || {};
    const urlNames = s.url || ['url'];
    const kept = list.filter((e) => {
        if (!e) return false;
        if (s.urlString) return typeof e[urlNames[0]] === 'string' && e[urlNames[0]].length > 0;
        return Boolean(firstOf(e, urlNames));
    });
    return kept.map((e, i) => {
        const raw = s.urlString ? e[urlNames[0]] : firstOf(e, urlNames);
        const lang = firstOf(e, s.lang || ['lang']) || (s.langDefault === 'numbered' || s.langDefault == null ? `Subtitle ${i + 1}` : s.langDefault);
        const idPart = (s.id && firstOf(e, s.id)) || i;
        return { url: s.spaces ? raw.replace(/ /g, '%20') : raw, lang, id: `${s.idPrefix || 'sub'}-${idPart}` };
    });
}

/**
 * `fields.durationFrom [mp4Head, mpd, mediaPlaylist]`: the first evidence that
 * states a length. `evidence`: { mp4Head: seconds, mpd: seconds, mediaPlaylist: text }.
 * Returns { durationSec, durationSource } or null. Sources as the rows say them.
 */
const DURATION_SOURCES = Object.freeze({ mp4Head: 'mp4-mvhd', mpd: 'mpd', mediaPlaylist: 'hls-playlist' });
function durationFrom(order, evidence) {
    const e = evidence || {};
    for (const name of order || []) {
        if (!DURATION_SOURCES[name]) throw new Error(`rows duration: unknown evidence ${name}`);
        if (e[name] == null) continue;
        const sec = name === 'mediaPlaylist' ? playlistLength(e[name]) : Number(e[name]);
        if (sec > 0) return { durationSec: sec, durationSource: DURATION_SOURCES[name] };
    }
    return null;
}

/** A finished one-level playlist (no variants, segments, ENDLIST): its length to 0.1 s, else 0. */
function playlistLength(text) {
    const t = String(text || '');
    const media = !hls.parseLevels(t, 'https://x.invalid/').length && /^#EXTINF/m.test(t);
    if (!media || !/^#EXT-X-ENDLIST\s*$/m.test(t) || !(hls.parseDuration(t) > 0)) return 0;
    return Math.round(hls.parseDuration(t) * 10) / 10;
}

/** Put a length on a row that has none (a row's own length wins). */
function withDuration(row, length) {
    if (!row || !length || row.durationSec > 0) return row;
    return { ...row, durationSec: length.durationSec, durationSource: length.durationSource };
}

module.exports = { codecFromMaster, isPlaylistUrl, masterSubtitleFiles, answerSubtitles, durationFrom, playlistLength, withDuration, DURATION_SOURCES };
