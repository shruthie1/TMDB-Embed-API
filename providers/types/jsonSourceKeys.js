'use strict';
/**
 * Engine 3 wave 2 steps (moves/wave2/keys.md W1-W27). Each step is general and
 * opt-in per record: no server name belongs here. The flow (jsonSourceFlow.js)
 * calls these; the checks live in jsonSourceKeysCheck.js.
 */
const { canonicalLanguage, knownLanguage } = require('../../utils/streamSchema');

const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const blank = (v) => v == null || (typeof v === 'string' && !v.trim());

/** W1 fields.entries: an object's own keys whose values are objects, in key order; the key is copied in as `keyAs`. null = not an object. */
function entriesOf(value, keyAs = 'key') {
    if (!isObj(value)) return null;
    return Object.keys(value).filter((k) => isObj(value[k])).map((k) => ({ ...value[k], [keyAs]: k }));
}

/** W15 languages.statedText and aliases: the stated language of a link value, or null. */
function statedName(raw, L = {}) {
    if (raw == null) return null;
    let t = String(raw).trim();
    const st = L.statedText;
    if (!st) return knownLanguage(t) || null;
    if (st.after && t.includes(st.after)) t = t.slice(t.lastIndexOf(st.after) + st.after.length).trim();
    if (st.dropParenthesis) t = t.replace(/\s*\([^()]*\)\s*$/, '').trim();
    if (!t) return null;
    const low = t.toLowerCase();
    if ((st.none || []).some((w) => String(w).toLowerCase() === low) || /^(und|unk|mul|zxx)$/.test(low)) return null;
    if (st.noSubtitleWords && /(sub|subs|subbed|subtitles?)$/i.test(t)) return null;
    if (L.aliases && L.aliases[low]) return knownLanguage(L.aliases[low]) || L.aliases[low];
    return knownLanguage(t) || (st.keepUnknown ? t : null);
}

/** W14 languages.oneClaimWins: two or more links stating `language`: only the last keeps it. */
function oneClaimWins(links, language, log) {
    const want = knownLanguage(language);
    const at = links.map((l, i) => (l.language && knownLanguage(l.language) === want ? i : -1)).filter((i) => i >= 0);
    if (at.length < 2) return links;
    const w = at[at.length - 1];
    for (const i of at.slice(0, -1)) {
        log(`claim dropped: link ${i} listed ${want}, kept link ${w}`);
        links[i] = { ...links[i], language: null };
    }
    return links;
}

/** W16 fields.codec: hevc or avc from the url, else the link value; null when neither says. */
function codecOf(url, value) {
    const HEVC = /h265|hevc|x265|hvc1|hev1/i;
    if (HEVC.test(String(url || ''))) return 'hevc';
    const v = String(value || '');
    if (HEVC.test(v)) return 'hevc';
    if (/h264|avc|avc1|x264/i.test(v)) return 'avc';
    return null;
}

/** W9 subtitles.filesOnly: a playlist url is not a subtitle file. */
function isPlaylistUrl(url) {
    const re = /\.m3u8?(?=$|[?#& ])/i;
    if (re.test(url)) return true;
    try { return re.test(decodeURIComponent(url)); } catch { return false; }
}

/** W9 subtitles.bareLabel: the language a label names, without its tail, copy number or hearing-impaired word. */
function bareLanguage(code, label) {
    const known = (code && knownLanguage(code)) || null;
    if (known) return known;
    const bare = String(label || '').split('·')[0].trim().replace(/\s*\d+$/, '').replace(/\s+(hi|sdh|cc)$/i, '').trim();
    return knownLanguage(bare) || bare || (label ? String(label).trim() : null) || null;
}

/** W6 verify.firstSegment: the verdict kind of a byte check, or null. */
function segmentKind(v, provenDead) {
    if (!v || v.ok !== false) return null;
    const reason = String(v.reason || '');
    if (/^(middle )?segment short\b/.test(reason)) return 'short';
    if (/^(middle )?segment (html|text)\b/.test(reason)) return 'page';
    if (/^segment http \d{3}\b/.test(reason) && provenDead(v)) return 'dead';
    return null;
}

/** W4 languages.stated 'hint': the link's language goes on the row only when a rendition names it. */
function statedHint(row, stated) {
    const s = String(stated || '').trim();
    const confirmed = Boolean(s) && row.audio.some((a) => [a.language, a.name].some((v) => v && canonicalLanguage(v) === canonicalLanguage(s)));
    row.languages = [...new Set([...(confirmed ? [s] : []), ...row.languages])];
    row.statedLanguage = s || null;
    // The title names the language only when confirmed (no word for an unconfirmed hint).
    row.title = row.title.replace(/ · [^·]*$/, '') + (confirmed ? ` · ${s}` : '');
    return row;
}

/** W4 languages.stated 'oneRendition': stated only when the master has one untagged rendition or none. */
function statedOneRendition(row, lang, log) {
    if (!lang) return row;
    const tagged = row.audio.filter((a) => a.language);
    if (tagged.length) {
        if (!tagged.some((a) => a.language === lang)) log(`master wins: tagged ${tagged.map((a) => a.language).join('/')} over stated ${lang}`);
        return row;
    }
    if (row.audio.length > 1) return row;
    if (row.audio.length === 1) row.audio[0] = { ...row.audio[0], language: lang };
    row.languages = [lang];
    row.languageSource = 'record';
    row.selectableAudio = row.audio.some((a) => a.language);
    row.title = row.title.replace(/ · Unknown$/, ` · ${lang}`);
    return row;
}

/** W13 pick.notHereWhen: the answer says the title is not here. */
function saysNotHere(root, spec, at) {
    if (!spec) return false;
    if (at(root, spec.path) !== null) return false;
    return !(spec.unlessAny || []).some((p) => !blank(at(root, p)));
}

/** W13 pick.answerHasOne: at least one path holds a value. */
function hasOne(root, paths, at) {
    return !paths || paths.some((p) => at(root, p) != null);
}

/** W12 hosts.walk order: the pinned host alone, else the stored base then the list, no repeats. */
function walkOrder(pinned, base, list) {
    if (pinned) return [String(pinned).replace(/\/+$/, '')];
    return [...new Set([base, ...list].filter(Boolean).map((h) => String(h).replace(/\/+$/, '')))];
}

/** W26 perHostHeaders: the header set with one origin swapped for another. */
function headersFor(headers, fromOrigin, toOrigin) {
    if (!fromOrigin || fromOrigin === toOrigin) return { ...headers };
    return Object.fromEntries(Object.entries(headers || {}).map(([k, v]) => [k, typeof v === 'string' ? v.split(fromOrigin).join(toOrigin) : v]));
}

/** W21 sources.partialOn 'transient': a 5xx, timeout or network error; a 4xx is not. */
function isTransient(e) {
    if (!e) return false;
    if (Number.isInteger(e.status)) return e.status >= 500;
    if (e.notPlayable) return false;
    return true;
}

module.exports = { entriesOf, statedName, oneClaimWins, codecOf, isPlaylistUrl, bareLanguage, segmentKind, statedHint,
    statedOneRendition, saysNotHere, hasOne, walkOrder, headersFor, isTransient, isObj, blank };
