// Canonical stream contract.
//
// Every provider returns objects of different shapes, and the UI compensated by
// parsing display strings: public/watch.js:40 pulls the language out of the
// `name` with /\[([^\]]+)\]/. That is why a provider had to spell its languages
// into a label to make the audio menu work at all, and why a stream with a real
// `language` field but no bracket in its name showed nothing.
//
// This module is the single definition of a stream. Providers emit whatever is
// natural to them; normaliseStream() converts it once, at the registry boundary,
// so the API and the UI see one shape.
//
// FIELD CONTRACT
//   url        string   required. Playable URL, pre-proxy.
//   provider   string   required. Stable id, e.g. "CastleTV". Grouping key.
//   title      string   human label for the card. Never parsed by code.
//   quality    string   one of QUALITIES. "Auto" when the manifest decides.
//   languages  string[] display names, e.g. ["Telugu","Hindi"]. [] = unknown.
//                       NOT a joined string: joining forced the UI to re-split.
//   audio      object[] {language, languageCode, name, uri, channels, codec, default}
//                       per known audio track. language = canonical display; languageCode,
//                       name, uri = null when unknown; default = false when unknown.
//   subtitles  object[] {url, lang, id}
//   size       string   human readable, e.g. "10.1 GB". null when unknown.
//   headers    object   request headers the URL needs.
//   container  string   "hls" | "mp4" | "mkv" | null
//   selectableAudio bool true = the URL exposes switchable audio renditions.
//   codecs     string   RFC 6381 CODECS of the HLS master, e.g.
//                       "hvc1.1.6.L150.90,mp4a.40.2". null when unknown.
//   videoCodec string   "hevc" | "avc" | "av1" | "vp9" | null (unknown).
//                       Lets a player skip a codec its browser cannot decode.
//
// `language` (joined string) and `name` are still emitted for backward
// compatibility with the current UI; they are DERIVED from languages, never
// the source of truth. Remove them once watch.js reads `languages` directly.

const QUALITIES = ['2160p', '1440p', '1080p', '720p', '480p', '360p', 'Auto'];
// Snapping a pixel height to a display tier is HLS knowledge, and it already
// lives in the manifest parser. Reuse it so 804p cannot mean 720p in one place
// and something else in another.
const { heightToTier, videoCodecFamily } = require('../lib/media/hlsManifest');

// ISO 639-2 and the loose spellings providers actually use.
const LANG_CANON = {
    hin: 'Hindi', hi: 'Hindi', hindi: 'Hindi',
    tel: 'Telugu', te: 'Telugu', telugu: 'Telugu',
    tam: 'Tamil', ta: 'Tamil', tamil: 'Tamil',
    mal: 'Malayalam', ml: 'Malayalam', malayalam: 'Malayalam',
    kan: 'Kannada', kn: 'Kannada', kannada: 'Kannada',
    eng: 'English', en: 'English', english: 'English',
    ben: 'Bengali', bn: 'Bengali', bengali: 'Bengali', mar: 'Marathi', mr: 'Marathi', marathi: 'Marathi',
    guj: 'Gujarati', gu: 'Gujarati', gujarati: 'Gujarati', pan: 'Punjabi', pa: 'Punjabi', punjabi: 'Punjabi',
    urd: 'Urdu', ur: 'Urdu', urdu: 'Urdu', ori: 'Odia', odia: 'Odia', oriya: 'Odia',
    asm: 'Assamese', assamese: 'Assamese', spa: 'Spanish', spanish: 'Spanish', fra: 'French', fre: 'French', french: 'French',
    deu: 'German', ger: 'German', german: 'German', jpn: 'Japanese', japanese: 'Japanese', kor: 'Korean', korean: 'Korean',
    zho: 'Chinese', chi: 'Chinese', chinese: 'Chinese', por: 'Portuguese', portuguese: 'Portuguese',
    rus: 'Russian', ru: 'Russian', russian: 'Russian',
    tur: 'Turkish', turkish: 'Turkish', ara: 'Arabic', arabic: 'Arabic', tha: 'Thai', thai: 'Thai',
    ind: 'Indonesian', indonesian: 'Indonesian', ita: 'Italian', italian: 'Italian',
    // Compat 2026-12-19 item 7 (web parity). 3-letter codes only: vi, nl, fa
    // would collide with words in all-caps labels.
    vie: 'Vietnamese', vietnamese: 'Vietnamese', nld: 'Dutch', dut: 'Dutch', dutch: 'Dutch',
    fas: 'Persian', per: 'Persian', persian: 'Persian',
    // insertunit 27205 (review 2026-12-20) tags Ukrainian audio "uk". `uk`
    // itself is TAG_ONLY_CODES: "[UK]" in a label is a region, not a language.
    ukr: 'Ukrainian', ukrainian: 'Ukrainian',
    // Every value above also needs its lower-case name as a key: a track
    // named "Russian" was unlabelled while only rus/ru were keys
    // (trackNameLanguage reads names through this map).
};

// `und` and `unknown` are deliberately absent: an untagged track is NOT a
// language, and mapping it to a name invents information we do not have.
// `mul` (several) and `zxx` (no speech) say nothing about which language is
// spoken; the APK's languageLabel already hides them (Ranking.kt:93).
const NOT_A_LANGUAGE = new Set(['und', 'unknown', 'original', 'mul', 'zxx']);

// ISO 639-1 codes that are also English words. Read ONLY as a structured
// language tag (knownLanguage: TMDB original_language, LANGUAGE="or"), never
// from label brackets or ALL-CAPS track words, where "[as]" or "OR" is far
// more often English than Odia/Assamese. Kept out of LANG_CANON for that.
const TAG_ONLY_CODES = { or: 'Odia', as: 'Assamese', uk: 'Ukrainian' };

// The known language a value names, or null. No title-case fallback.
function knownLanguage(value) {
    if (!value) return null;
    const key = String(value).trim().toLowerCase();
    if (!key || NOT_A_LANGUAGE.has(key)) return null;
    if (LANG_CANON[key]) return LANG_CANON[key];
    if (TAG_ONLY_CODES[key]) return TAG_ONLY_CODES[key];
    // Region or script subtag (tel-IN, en_US, zh-Hant, es-419): look up the
    // base code. Only a BCP-47 region/script suffix strips, so a compound tag
    // like Telugu-Hindi or eng-sub keeps both parts.
    const sep = key.search(/[-_]/);
    if (sep > 0) {
        const base = key.slice(0, sep);
        const suffix = key.slice(sep + 1);
        if (/^(?:[a-z]{2}|[a-z]{4}|\d{3})$/i.test(suffix) && LANG_CANON[base]) return LANG_CANON[base];
    }
    return null;
}

// English name of any ISO 639 code the platform names, or null. HubCloud
// 656908 (2026-12-27) tagged a track `bho`: the row said "Bho" while the app
// said Bhojpuri. Same rule as the app's Ranking.codeName (JVM Locale names)
// and web subtitles.js isoLanguageName: ICU's name, except where the JVM names
// a code differently (pinned below, test/fixtures/jvmLanguageNames.json).
// Structured tags only: knownLanguage stays narrow, because label words such
// as NEW or SUN are also ISO codes.
const ISO_NAMES = typeof Intl.DisplayNames === 'function' ? new Intl.DisplayNames('en', { type: 'language', fallback: 'code' }) : null;
// Codes that are not one spoken language get no name (76c71ec behaviour):
// ISO 639-2 collective codes (a language family, Bihari included) and the
// special codes und, mul, zxx, mis; qaa-qtz (local use) by range. bh is
// Bihari's 2-letter code. One list per side: web subtitles.js NOT_ONE_LANGUAGE.
// hybridStream's asked-language identity (bih -> bhojpuri) is separate.
const NOT_ONE_LANGUAGE = new Set([
    'afa', 'alg', 'apa', 'art', 'ath', 'aus', 'bad', 'bai', 'bat', 'ber', 'bih', 'bnt', 'btk', 'cai', 'cau', 'cel',
    'cmc', 'cpe', 'cpf', 'cpp', 'crp', 'cus', 'day', 'dra', 'fiu', 'gem', 'him', 'ijo', 'inc', 'ine', 'ira', 'iro', 'kar', 'khi', 'kro',
    'map', 'mkh', 'mno', 'mun', 'myn', 'nah', 'nai', 'nic', 'nub', 'oto', 'paa', 'phi', 'pra', 'roa', 'sai', 'sal', 'sem', 'sgn', 'sio',
    'sit', 'sla', 'smi', 'son', 'ssa', 'tai', 'tup', 'tut', 'wak', 'wen', 'ypk', 'znd',
    'mis', 'mul', 'und', 'zxx',
]);
const NOT_ONE_LANGUAGE_2 = { bh: 'bih' };
const LOCAL_USE = /^q[a-t][a-z]$/;
const JVM_NAMES = {
    ff: 'Fulah', ful: 'Fulah', mi: 'Maori', mri: 'Maori', mo: 'Moldavian', mol: 'Moldavian',
    tl: 'Tagalog', tgl: 'Tagalog', tw: 'Twi', twi: 'Twi', bn: 'Bengali', ben: 'Bengali',
};
const ISO_CODE_TAG = /^([a-z]{2,3})(?:-(?:[a-z]{2}|[a-z]{4}|\d{3}))?$/;
function isoLanguageName(value) {
    const m = ISO_CODE_TAG.exec(String(value || '').trim().toLowerCase().replace(/_/g, '-'));
    if (!m) return null;
    const base = m[1];
    if (NOT_A_LANGUAGE.has(base) || NOT_ONE_LANGUAGE.has(base) || NOT_ONE_LANGUAGE_2[base] || LOCAL_USE.test(base)) return null;
    if (JVM_NAMES[base]) return JVM_NAMES[base];
    let name;
    try { name = ISO_NAMES && ISO_NAMES.of(base); } catch { return null; }
    return name && name.toLowerCase() !== base ? name : null;
}

function canonicalLanguage(value) {
    if (!value) return null;
    const key = String(value).trim().toLowerCase();
    if (!key || NOT_A_LANGUAGE.has(key)) return null;
    const known = knownLanguage(key);
    if (known) return known;
    const iso = isoLanguageName(key);
    if (iso) return iso;
    // Unrecognised but non-empty: title-case it rather than drop it.
    return key.charAt(0).toUpperCase() + key.slice(1);
}

// canonicalLanguage for FREE TEXT (a rendition NAME, a subtitle label): the
// schema's own languages only, else the title-cased text, as before 2026-12-27.
// "No", "It", "So" or "My" in a label are words, not Norwegian, Italian,
// Somali or Burmese (test/isoLanguageFreeText.test.js).
function textLanguage(value) {
    if (!value) return null;
    const key = String(value).trim().toLowerCase();
    if (!key || NOT_A_LANGUAGE.has(key)) return null;
    return knownLanguage(key) || key.charAt(0).toUpperCase() + key.slice(1);
}

// Full language names (Telugu, hindi) as opposed to codes, for track labels.
const LANG_NAMES = new Set(Object.values(LANG_CANON).map((n) => n.toLowerCase()));
// Codec, channel and caption words that collide with ISO codes. Same 24 words
// as web languageSources.js CODE_STOPLIST and APK Ranking.kt CODEC_WORDS.
const CODE_STOPLIST = new Set(['HE', 'LC', 'AAC', 'AC', 'EAC', 'DD', 'DDP', 'DTS', 'ATMOS', 'CH', 'SD', 'HD', 'SDH',
    'DV', 'PCM', 'HI', 'AD', 'VO', 'ORI', 'LAT', 'ALT', 'BR', 'IN', 'MA']);

// Words a label may carry beside its language and still name only that
// language: codec, channel and track words. Not BR, LAT or IN: those qualify
// the language (Portuguese BR, Spanish LAT), so such a label is left as given.
// Same list as web languageSources.js TRACK_WORDS and APK Ranking.kt TRACK_WORDS.
const TRACK_WORDS = new Set(['he', 'lc', 'aac', 'ac', 'eac', 'dd', 'ddp', 'dts', 'atmos', 'ch', 'sd', 'hd', 'sdh',
    'dv', 'pcm', 'hi', 'ad', 'vo', 'ori', 'alt', 'ma', 'e', 'stereo', 'mono', 'surround', 'audio', 'track',
    'dolby', 'digital', 'plus', 'original', 'main', 'default', 'kbps']);

/**
 * The ONE language a track label names ('Telugu 5.1', 'Hindi AAC 2.0', 'TEL'),
 * or null. Server mirror of web/APK trackNameLanguage. A word is a language when
 * it is a full name in any case, or an ALL-CAPS 2-3 letter code not in the
 * stoplist. Null when the label names two languages ('Telugu-Hindi') or carries
 * any other word ('Portuguese (Brazil)', 'Telugu Commentary'), so nothing is lost.
 */
function trackNameLanguage(text) {
    const cleaned = String(text || '').replace(/^\[\d+\]\s*/, '').trim();
    const found = new Set();
    for (const token of cleaned.match(/[A-Za-z]+/g) || []) {
        const lower = token.toLowerCase();
        const lang = (LANG_NAMES.has(lower) && LANG_CANON[lower])
            || (token.length <= 3 && token.length >= 2 && token === token.toUpperCase() && !CODE_STOPLIST.has(token) && LANG_CANON[lower]);
        if (lang) found.add(lang);
        else if (!TRACK_WORDS.has(lower)) return null;
    }
    return found.size === 1 ? [...found][0] : null;
}

/**
 * A provider `language` value: a known language as is; else the one language
 * its text names (a rendition NAME copied into language, I1 2026-11-21); else
 * the title-cased raw value, as before.
 */
function resolveLanguage(value) {
    const canon = canonicalLanguage(value);
    if (!canon) return null;
    return knownLanguage(value) || trackNameLanguage(value) || canon;
}

/** One audio[] entry's language and name: tag, then tag text, then name. */
function audioLanguageAndName(t) {
    const tag = t && (t.language || t.lang);
    const name = (t && t.name) || null;
    const known = knownLanguage(tag);
    // Tag only, never the name. An unknown tag is kept title-cased, as a
    // structured `languages` value is: dropping it hid insertunit's "uk"
    // track (27205, review 2026-12-20). und/mul/zxx stay null.
    if (t?.tagged) return { language: knownLanguage(t.languageCode || tag) || canonicalLanguage(t.languageCode || tag), name };
    if (known) return { language: known, name };
    const canon = canonicalLanguage(tag);
    const parsed = (canon && trackNameLanguage(tag)) || trackNameLanguage(name);
    // The raw tag text moves to `name` when name was empty, so nothing is lost.
    if (parsed) return { language: parsed, name: name || (canon ? String(tag) : null) };
    return { language: canon, name };
}

function canonicalQuality(value, fallbackText) {
    const probe = `${value || ''} ${fallbackText || ''}`;
    const m = probe.match(/\b(2160p|1440p|1080p|720p|480p|360p)\b/i);
    if (m) return m[1].toLowerCase().replace('P', 'p');
    if (/\b(4k|uhd)\b/i.test(probe)) return '2160p';
    return 'Auto';
}

// Providers that spell languages into the label - "CastleTV [Hindi/Telugu]" -
// are the reason watch.js parses names. Read it here ONCE so the rest of the
// pipeline never has to.
function languagesFromLabel(label) {
    const m = String(label || '').match(/\[([^\]]+)\]/);
    if (!m) return [];
    // Only RECOGNISED languages. canonicalLanguage title-cases anything it does
    // not know, which turned a release-group tag into a language: measured
    // 2026-09-21, "...AAC5 1-[YTS MX]" came out as languages:["Yts mx"] and the
    // UI offered "Yts mx" in the audio list. A bracket in a scene name is far
    // more often a group tag than a language, so an unknown token is dropped
    // here rather than invented. A provider that really means an unusual
    // language should send the structured `languages` field, which still
    // accepts anything.
    return m[1].split(/[\/,|]/)
        .map((tok) => String(tok).trim().toLowerCase())
        .filter((tok) => Object.prototype.hasOwnProperty.call(LANG_CANON, tok))
        .map(canonicalLanguage)
        .filter(Boolean);
}

// Scene release names state the language as a bare token rather than in a
// bracket: "Ala Vaikunthapurramuloo 2020 1080p HINDI 10bit DDP 5 1 x265".
// Measured 2026-09-21 on 628241, a TELUGU original - VaPlayer returned that
// file with languages:[] so the UI could not warn that it is a Hindi dub, and
// the Audio menu had to leave it out entirely.
//
// Deliberately conservative, because a title is a guess and the cost of a
// wrong language is a viewer hearing the wrong dub:
//   - whole words only, so "Tamilrockers" or "HINDIzone" never match;
//   - "dual"/"multi" audio is NOT resolved to a language list, since we do not
//     know WHICH languages, and claiming one would be worse than claiming none;
//   - read only when nothing structured and no bracket was given.
const RELEASE_LANG = new RegExp(
    '(?:^|[^a-z])(hindi|telugu|tamil|malayalam|kannada|bengali|marathi|punjabi'
    + '|gujarati|urdu|english)(?:[^a-z]|$)', 'gi');

function languagesFromReleaseName(label) {
    const text = String(label || '');
    const out = [];
    let m;
    RELEASE_LANG.lastIndex = 0;
    while ((m = RELEASE_LANG.exec(text)) !== null) {
        const lang = canonicalLanguage(m[1]);
        if (lang && !out.includes(lang)) out.push(lang);
        // Overlapping separators ("HINDI-TAMIL") would otherwise skip a token.
        RELEASE_LANG.lastIndex = m.index + m[0].length - 1;
    }
    return out;
}

// Remove a trailing "[...]" language bracket so it can be re-stamped from the
// canonical languages array instead of being trusted as-is.
function stripLangBracket(label) {
    return String(label || '').replace(/\s*\[[^\]]*\]\s*/g, ' ').replace(/\s+/g, ' ').trim();
}

function inferContainer(url) {
    const u = String(url || '').toLowerCase();
    if (/\.m3u8(\?|$)/.test(u) || u.includes('m3u8-proxy')) return 'hls';
    if (/\.mkv(\?|$)/.test(u)) return 'mkv';
    if (/\.mp4(\?|$)/.test(u)) return 'mp4';
    return null;
}

function normaliseStream(raw) {
    if (!raw || typeof raw !== 'object' || !raw.url) return null;

    const label = raw.name || raw.title || '';

    // Precedence: an explicit structured field beats anything parsed from a
    // display string, because a label is a guess and a field is a statement.
    let languages = [];
    if (Array.isArray(raw.languages)) languages = raw.languages.map(resolveLanguage).filter(Boolean);
    else if (raw.language) languages = String(raw.language).split(/[\/,|]/).map(resolveLanguage).filter(Boolean);
    if (!languages.length) languages = languagesFromLabel(label);
    // Last resort: a bare language token in a scene release name.
    //
    // Read `name` AND `title`, not just `label`. `label` is `name || title`,
    // and VaPlayer sets name:'VaPlayer' with the release string in `title` -
    // so looking at `label` alone examined the literal word "VaPlayer" and
    // found nothing. Measured on 628241, where the file is marked HINDI.
    if (!languages.length) {
        languages = languagesFromReleaseName(`${raw.name || ''} ${raw.title || ''}`);
    }
    languages = [...new Set(languages)];

    const audio = Array.isArray(raw.audio)
        ? raw.audio.map((t) => ({
            ...audioLanguageAndName(t),
            ...(t && t.tagged ? { tagged: true } : {}),
            languageCode: (t && (t.languageCode || t.lang || t.language)) || null,
            uri: (t && (t.uri || t.url)) || null,
            channels: (t && Number(t.channels)) || null,
            codec: (t && t.codec) || null,
            default: Boolean(t && (t.default ?? t.isDefault)),
        }))
        : [];

    if (raw.audioTagsOnly) languages = [...new Set(audio.map(entry => entry.language).filter(Boolean))];

    const subtitles = Array.isArray(raw.subtitles)
        ? raw.subtitles.filter((s) => s && s.url).map((s, i) => ({
            url: s.url,
            lang: ((s.lang || s.language) ? canonicalLanguage(s.lang || s.language) : textLanguage(s.label)) || s.lang || `Subtitle ${i + 1}`,
            id: s.id || `sub-${i}`,
            // Names what `lang` cannot ("English - English (forced)").
            ...(typeof s.label === 'string' && s.label ? { label: s.label } : {}),
        }))
        : [];
    // Telugu, English, then the rest in upstream order: APKs up to 1.2.93 take
    // the first 12, and a list of 215 can hold Telugu far below that.
    const subRank = (s) => (s.lang === 'Telugu' ? 0 : s.lang === 'English' ? 1 : 2);
    subtitles.sort((a, b) => subRank(a) - subRank(b));

    let quality = canonicalQuality(raw.quality, `${label} ${raw.title || ''}`);

    // The selectable video ladder, when the provider knows it (normally read
    // from an HLS master). A UI quality menu needs the individual heights, not
    // just the single best one in `quality`. Normalised to {height, quality}
    // and sorted best-first; [] means "not known", never "only one level".
    const levels = Array.isArray(raw.levels)
        ? raw.levels
            .map((l) => {
                const height = Number(l && l.height);
                if (!Number.isFinite(height) || height <= 0) return null;
                return {
                    height,
                    ...(Number.isFinite(Number(l.width)) && Number(l.width) > 0 ? { width: Number(l.width) } : {}),
                    quality: (l && l.quality) || heightToTier(height) || 'Auto',
                    bandwidth: Number(l && l.bandwidth) || null,
                    codecs: (l && l.codecs) || null,
                };
            })
            .filter(Boolean)
            .sort((a, b) => b.height - a.height)
        : [];

    // A provider that reports a ladder has already STATED its best height, so
    // "Auto" there is a worse answer than the number it just gave us. Measured
    // 2026-09-22: mapple returned levels [2160,1080,720,360] and the card still
    // read "Auto", because canonicalQuality only ever looked at display text
    // and mapple puts nothing about resolution in its label. Only fills a gap -
    // an explicit quality from the provider still wins.
    if (quality === 'Auto' && levels.length) {
        quality = heightToTier(levels[0].height) || 'Auto';
    }

    return {
        url: raw.url,
        provider: raw.provider || raw.name || 'Unknown',
        ...require('../lib/mmhub/identity').metadata(raw.provider),
        ...(raw.providerGroup ? {providerGroup:raw.providerGroup} : {}),
        ...(raw.serverLabel ? {serverLabel:raw.serverLabel} : {}),
        title: raw.title || label || raw.provider || 'Stream',
        quality,
        ...(raw.netmirrorCatalog ? { netmirrorCatalog: String(raw.netmirrorCatalog) } : {}),
        levels,
        languages,
        ...(Array.isArray(raw.catalogLanguages) ? { catalogLanguages: [...new Set(raw.catalogLanguages.map(canonicalLanguage).filter(Boolean))] } : {}),
        audio,
        ...(raw.audioTagsOnly ? { audioTagsOnly: true } : {}),
        // Where `languages` came from when a file said so: "ts-pmt" (segment
        // PMT tags; APK 1.2.64 TsAudio lists every tagged track and picks
        // Telugu inside the stream) or "mp4-tag". Dropped with no languages.
        ...(raw.languageSource && languages.length ? { languageSource: String(raw.languageSource) } : {}),
        subtitles,
        size: raw.size || null,
        container: raw.container || inferContainer(raw.url),
        // An explicit false must survive: a provider that KNOWS it has no
        // switcher should not be overridden by audio.length. Only infer when
        // the provider said nothing.
        selectableAudio: raw.selectableAudio !== undefined
            ? Boolean(raw.selectableAudio)
            : audio.length > 1,
        headers: raw.headers || {},
        codecs: raw.codecs || null,
        videoCodec: raw.videoCodec || videoCodecFamily(raw.codecs) || null,

        // Derived, for the current UI. watch.js reads `name` for the [lang]
        // bracket and `language` for the details line; keep both consistent
        // with `languages` so the two can never disagree.
        //
        // The bracket is REWRITTEN, not merely appended when absent. Skipping a
        // label that already had one let a stale bracket outrank the canonical
        // field: {name:"X [Hindi]", languages:["tel"]} normalised to languages
        // ["Telugu"] while name kept "[Hindi]", and watch.js:40 reads the name -
        // so the UI showed Hindi for a Telugu stream. No live provider hits this
        // today (0/33 streams on 2026-09-21), but the whole point of this module
        // is that the structured field wins, and `name` is derived from it.
        name: languages.length
            ? `${stripLangBracket(label) || raw.provider || raw.name || 'Stream'} [${languages.join('/')}]`
            : label || raw.provider || 'Stream',
        language: languages.join('/') || undefined,

        ...(raw.__noProxy ? { __noProxy: true } : {}),
        // Internal: an in-call tag read ended unknown where the VM would use
        // ffprobe (lib/media/tagHost.js markUnread). Read and stripped by the web
        // host (lib/web/ownStreams.js); every HTTP answer drops it
        // (lib/pipeline/streamsRoutes.js forHttp).
        ...(typeof raw.__tagsUnread === 'string' && raw.__tagsUnread ? { __tagsUnread: raw.__tagsUnread.slice(0, 120) } : {}),
        // A provider's own byte verdict (multimovies firstSegmentRefused):
        // sortStreamsCanonically sinks ok:false inside the language group.
        ...(raw.byteCheck && typeof raw.byteCheck === 'object' ? { byteCheck: raw.byteCheck } : {}),
        // Survives normalisation so the player can pick its buffering profile.
        ...(raw.hybrid ? { hybrid: true } : {}),
        // The file's length in seconds when the server already read it (mp4
        // mvhd, MPD, finished playlist, Castle catalogue). docs/api/streams.md.
        // durationSource is internal: lib/media/rowLength.js stores it and
        // strips it before the answer goes out.
        ...(Number(raw.durationSec) > 0 && Number(raw.durationSec) < 86400 ? { durationSec: Math.round(Number(raw.durationSec) * 10) / 10 } : {}),
        ...(Number(raw.durationSec) > 0 && typeof raw.durationSource === 'string' ? { durationSource: raw.durationSource.slice(0, 32) } : {}),
        // The upstream server or source the row came from (VidBolt atlas,
        // ShowsSt s4): the canary checks media bytes per variant
        // (lib/selfheal/canary.js, lib/selfheal/variants.js).
        ...(typeof raw.variant === 'string' && /^[a-z0-9_-]{1,32}$/i.test(raw.variant) ? { variant: raw.variant } : {}),
        // Seek-bar thumbnails (docs/api/thumbnails.md): { vtt, sprite?, headers }.
        ...((t) => (t ? { thumbnails: t } : {}))(require('../lib/media/seekThumbs').sanitize(raw.thumbnails)),
    };
}

function normaliseStreams(list) {
    if (!Array.isArray(list)) return [];
    return list.map(normaliseStream).filter(Boolean);
}

module.exports = {
    QUALITIES, LANG_CANON,
    canonicalLanguage, knownLanguage, isoLanguageName, textLanguage, NOT_ONE_LANGUAGE, trackNameLanguage, canonicalQuality, languagesFromLabel, languagesFromReleaseName,
    inferContainer, stripLangBracket, normaliseStream, normaliseStreams,
};
