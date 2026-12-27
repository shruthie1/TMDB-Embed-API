/**
 * Subtitles.
 *
 * Streams carry none — every provider manifest has zero SUBTITLES tags
 * (measured across mapple/videasy/vidking) — so captions come from an external
 * catalogue. Stremio's OpenSubtitles addon is the one source that needs no key
 * and no account: OpenSubtitles' own API returns 403 without one and caps free
 * accounts at 5-20 downloads a day, and both SubDL and Wyzie now demand keys.
 *
 * Measured coverage: 24-99 subtitle files per title, including Indian cinema
 * (RRR 95, Baahubali 99, Pushpa 41, Kantara 33) and per-episode for series.
 */
import { subProxyUrl } from './rowSubtitles.js';

const BASE = process.env.NEXT_PUBLIC_OPENSUBS_BASE || 'https://opensubtitles-v3.strem.io';

// ISO-639-2 as returned by the addon -> what a person calls it.
const NAMES = {
  eng: 'English', hin: 'Hindi', tel: 'Telugu', tam: 'Tamil', kan: 'Kannada',
  mal: 'Malayalam', ben: 'Bengali', mar: 'Marathi', guj: 'Gujarati',
  pan: 'Punjabi', urd: 'Urdu', spa: 'Spanish', fre: 'French', ger: 'German',
  ita: 'Italian', por: 'Portuguese', pob: 'Portuguese (BR)', rus: 'Russian',
  ara: 'Arabic', jpn: 'Japanese', kor: 'Korean', chi: 'Chinese', zht: 'Chinese (Trad)',
  tur: 'Turkish', ind: 'Indonesian', may: 'Malay', tha: 'Thai', vie: 'Vietnamese',
  dut: 'Dutch', swe: 'Swedish', dan: 'Danish', nor: 'Norwegian', fin: 'Finnish',
  pol: 'Polish', ces: 'Czech', cze: 'Czech', ell: 'Greek', heb: 'Hebrew',
  hun: 'Hungarian', ron: 'Romanian', rum: 'Romanian', ukr: 'Ukrainian',
  per: 'Persian', sin: 'Sinhala', hrv: 'Croatian', srp: 'Serbian', bul: 'Bulgarian',
  // ISO-639-2/T spellings and Odia, as the server reads them (compat 2026-12-19
  // item 7). ORI stays in CODE_STOPLIST, so a bare "ORI" label is not Odia.
  fra: 'French', deu: 'German', ori: 'Odia',
};

/**
 * HLS manifests use ISO-639-1 (`te`), OpenSubtitles uses ISO-639-2 (`tel`).
 * Both reach this function, so both must resolve - otherwise a real Telugu
 * audio rendition renders as "TE". Region tags (`pt-BR`) are matched on the
 * full code first, then on the bare language.
 */
const SHORT = {
  en: 'eng', hi: 'hin', te: 'tel', ta: 'tam', kn: 'kan', ml: 'mal',
  bn: 'ben', mr: 'mar', gu: 'guj', pa: 'pan', ur: 'urd', es: 'spa',
  fr: 'fre', de: 'ger', it: 'ita', pt: 'por', ru: 'rus', ar: 'ara',
  ja: 'jpn', ko: 'kor', zh: 'chi', tr: 'tur', id: 'ind', ms: 'may',
  th: 'tha', vi: 'vie', nl: 'dut', sv: 'swe', da: 'dan', nb: 'nor',
  no: 'nor', fi: 'fin', pl: 'pol', cs: 'ces', el: 'ell', he: 'heb',
  hu: 'hun', ro: 'ron', uk: 'ukr', fa: 'per', si: 'sin', hr: 'hrv',
  sr: 'srp', bg: 'bul',
};

// English name of any ISO 639 code the platform names, or null. HubCloud
// 656908 (2026-12-27) tagged a track `bho`: the web showed "BHO" while the app
// said Bhojpuri. Same rule as the app's Ranking.codeName (JVM Locale names) and
// the server's streamSchema isoLanguageName: ICU's name, except where the JVM
// names a code differently (test/fixtures/jvmLanguageNames.json).
const ISO_NAMES = typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function'
  ? new Intl.DisplayNames('en', { type: 'language', fallback: 'code' }) : null;
// Codes that are not one spoken language get no name (76c71ec behaviour):
// ISO 639-2 collective codes (a language family, Bihari included) and the
// special codes und, mul, zxx, mis; qaa-qtz (local use) by range. bh is
// Bihari's 2-letter code. One list per side: server utils/streamSchema.js.
export const NOT_ONE_LANGUAGE = new Set([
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
export const isoLanguageName = (value) => {
  const m = ISO_CODE_TAG.exec(String(value || '').trim().toLowerCase().replace(/_/g, '-'));
  if (!m) return null;
  const base = m[1];
  if (NOT_ONE_LANGUAGE.has(base) || NOT_ONE_LANGUAGE_2[base] || LOCAL_USE.test(base)) return null;
  if (JVM_NAMES[base]) return JVM_NAMES[base];
  let name;
  try { name = ISO_NAMES && ISO_NAMES.of(base); } catch { return null; }
  return name && name.toLowerCase() !== base ? name : null;
};

/**
 * The subtitle table's name for a code, or null. Label readers use only this:
 * a word split from a track label ("SO", "IS", "MY") is an ISO code too and
 * must not become a language (test/isoLanguageFreeText.test.js).
 */
export const tableLanguageName = (code) => {
  if (!code) return null;
  const raw = String(code);
  if (NAMES[raw]) return NAMES[raw];
  const lower = raw.toLowerCase();
  if (NAMES[lower]) return NAMES[lower];
  if (lower === 'pt-br') return NAMES.pob;
  const base = lower.split('-')[0];
  return NAMES[SHORT[base]] || NAMES[base] || null;
};

/** A language TAG's name: the table, else any ISO 639 name, else the code in capitals. */
export const languageName = (code) => {
  if (!code) return '';
  const raw = String(code);
  return tableLanguageName(raw) || isoLanguageName(raw) || raw.toUpperCase();
};

/** Comparison key for a language: its display name, trimmed and lower case. */
export const languageKey = (l) => String(languageName(l) || '').trim().toLowerCase();

// A subtitle split across discs covers HALF a film, and one timed to a
// camcorder or telecine recording follows a different edit. Both are only
// detectable after downloading - by which point the viewer has already clicked
// and waited - but the LISTING names them.
//
// Measured on tt0330373 (Goblet of Fire), 7 English tracks: this hides 5 of
// the 6 mistimed ones and NONE of the usable ones, taking the menu from 7
// entries to 2. The remaining miss is a DVDSCR whose name says nothing, which
// the post-download span check still catches.
const SPLIT_PART = /\bCD\s?\d\b|\bpart\s?\d\b|\bdisc\s?\d\b/i;
const CAM_SOURCE = /\b(TS|TELESYNC|CAM|HDCAM|TC|TELECINE)\b/i;

/**
 * True when the listing itself says this file cannot match the feature.
 *
 * Conservative on purpose: it reads only unambiguous markers, because hiding a
 * WORKING subtitle is worse than showing one that fails - the viewer can retry
 * a failure, but cannot retry something absent from the menu.
 */
export function isWrongCut(sub = {}) {
  const blob = [sub.subtitleFileName, sub.movieReleaseName, sub.releaseFormat]
    .filter(Boolean).join(' ');
  return SPLIT_PART.test(blob) || CAM_SOURCE.test(blob);
}

/**
 * Describe a variant in words a viewer can choose between: "English (Blu-ray)",
 * "Telugu · alternate 1". Same labels as the APK (OpenSubs.kt variantLabel).
 *
 * The release name is the only metadata the catalogue gives, and it is exactly
 * what determines whether the timing lines up: a file cut for a 25fps Hindi
 * WEB-DL drifts against a 24fps Blu-ray of the same film.
 */
function variantLabel(s, language, index) {
  const name = `${s.subtitleFileName || ''} ${s.movieReleaseName || ''}`;
  const src = /blu-?ray|bdrip|brrip/i.test(name) ? 'Blu-ray'
            : /web-?dl|webrip|amzn|nf\b|zee5|hotstar/i.test(name) ? 'WEB-DL'
            : /hdrip|dvdrip|dvd/i.test(name) ? 'DVD/HD'
            : /hdtv/i.test(name) ? 'HDTV'
            : null;
  const cut = /extended/i.test(name) ? 'Extended'
            : /theatrical/i.test(name) ? 'Theatrical'
            : /director/i.test(name) ? "Director's cut"
            : null;
  const hi  = /\bsdh\b|hearing.?impaired|\bhi\b(?![a-z])/i.test(name) ? 'SDH' : null;
  // Resolution is the next most useful distinguisher when the source type is
  // unknown - a bare "English 3" tells a viewer nothing about which to try.
  const res = /2160p|\b4k\b|uhd/i.test(name) ? '2160p'
            : /1080p/i.test(name) ? '1080p'
            : /720p/i.test(name) ? '720p' : null;
  const bits = [cut, src || res, hi].filter(Boolean);
  return bits.length
    ? `${language} (${bits.join(' · ')})`
    : (index === 0 ? language : `${language} · alternate ${index}`);
}

/**
 * How likely a file is to stay in sync, from the metadata alone.
 *
 * The catalogue exposes `fpsMilli` and a release name but no timing. What it
 * does give indirectly is the runtime the file was cut for — measured on RRR,
 * whose English variants span 172 to 180 minutes against TMDB's 187. The
 * 172-minute file is a 25fps Hindi cut and drifts badly; the 24fps ones do
 * not. So framerate and release type are the signal we have before download.
 */
function reliability(s, runtimeMin) {
  const name = `${s.subtitleFileName || ''} ${s.movieReleaseName || ''}`.toLowerCase();
  let score = 0;

  // Song-only and trailer files are the main trap - Baahubali's first Telugu
  // entry was "Dhivara Full Video Song" at 60 cues against the real 829.
  if (/\b(song|lyric|trailer|teaser|sample|preview)\b/.test(name)) score -= 100;

  // 24fps is what modern digital masters use. A 25fps file is a PAL-era cut
  // and runs ~4% fast against a 24fps source: minutes of drift by the end.
  if (s.fpsMilli === 24000 || s.fpsMilli === 23976) score += 30;
  else if (s.fpsMilli === 25000) score -= 20;

  // A named release usually means a real rip rather than a fragment, and
  // Blu-ray/WEB-DL timings match the streams these providers serve.
  if (/blu-?ray|web-?dl|bdrip/.test(name)) score += 12;
  else if (/webrip|hdrip|amzn|nf\b/.test(name)) score += 8;
  if (s.movieReleaseName) score += 2;

  // A "3h05m12s" style runtime in the name can be checked against TMDB.
  const stamp = name.match(/(\d)h(\d{2})m/);
  if (stamp && runtimeMin) {
    const mins = Number(stamp[1]) * 60 + Number(stamp[2]);
    const drift = Math.abs(mins - runtimeMin);
    if (drift <= 3) score += 25;
    else if (drift > 10) score -= 15;
  }
  return score;
}

/**
 * Languages the catalogue list offers, in menu order, with their caps: the
 * APK's rule (OpenSubs.kt TELUGU/ENGLISH, MAX_TELUGU/MAX_ENGLISH), guarded by
 * web/test/subtitleLanguages.test.js. Up to 2026-12-23 the web listed English
 * only ("the household reads English", 2026-09-24); the APK has put Telugu
 * first since 1.2.1 (owner rule), and the row's own files already did here.
 */
export const SUB_LANGUAGES = [
  { name: 'Telugu', codes: ['tel', 'te'], max: 3 },
  { name: 'English', codes: ['eng', 'en', 'eng-us', 'eng-gb'], max: 6 },
];
/** Files read per language beyond its cap, so a rejected file leaves room for the next. */
export const SUB_SPARE = 6;
const READ_TIMEOUT_MS = 4000;
const CUE_START = /(\d{2,}):(\d{2}):(\d{2})[.,]\d{3}\s*-->/g;

/**
 * Whether a downloaded file is this film (OpenSubs.fitsFilm): under 20 cues is
 * a song or trailer, and a LATEST cue short of 88% of the runtime was cut for
 * another film or release. Baahubali 2 (167 min): a file tagged Telugu holds
 * Power Rangers text and ends at 112 min.
 */
export function fitsFilm(text, runtimeMin) {
  let cues = 0;
  let span = 0;
  for (const m of String(text || '').matchAll(CUE_START)) {
    cues += 1;
    const mins = Number(m[1]) * 60 + Number(m[2]);
    if (mins > span) span = mins;
  }
  if (cues < 20) return false;
  return !runtimeMin || runtimeMin <= 0 || span === 0 || span >= runtimeMin * 0.88;
}

// One language's files, best first. A song or trailer file is not the film
// (RRR's only Telugu file is a song): a score of -100 or less is dropped.
function ranked(all, codes, runtimeMin) {
  return all
    // Drop what the listing already condemns, so the menu offers only files
    // that can plausibly play. Anything subtler is caught after download.
    .filter((s) => s?.url && codes.includes(String(s.lang || '').toLowerCase()) && !isWrongCut(s))
    .map((s) => ({ raw: s, score: reliability(s, runtimeMin) }))
    .filter((x) => x.score > -100)
    .sort((a, b) => b.score - a.score)
    .map((x) => x.raw);
}

// De-duplicate on the label so the menu never shows the same description
// twice; the loser stays as a fallback for that entry.
function labelled(files, language, max) {
  const out = [];
  for (const raw of files) {
    const label = variantLabel(raw, language, out.length);
    const existing = out.find((o) => o.name === label);
    if (existing) { existing.alternates.push(raw.url); continue; }
    if (out.length >= max) break;
    out.push({
      // `id` identifies the VARIANT, not the language: keying on the code
      // alone made every entry collide (duplicate React keys).
      id: `${raw.lang}:${out.length}`,
      lang: raw.lang, name: label, url: raw.url,
      release: raw.movieReleaseName || raw.subtitleFileName || null,
      alternates: [],
    });
  }
  return out;
}

// The file's text, or null when it cannot be read in time: unknown is not wrong.
async function readFile(url, signal) {
  const ac = new AbortController();
  const stop = () => ac.abort();
  signal?.addEventListener?.('abort', stop, { once: true });
  const timer = setTimeout(stop, READ_TIMEOUT_MS);
  try {
    const r = await fetch(url, { signal: ac.signal });
    return r.ok ? await r.text() : null;
  } catch { return null; } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.('abort', stop);
  }
}

/**
 * Caption tracks for a title: Telugu first (up to 3), then English (up to 6),
 * best first inside each. Other languages are not offered: the catalogue
 * returns up to 30, and a long list nobody selects is noise.
 *
 * Each candidate is read first and dropped when fitsFilm says it is not this
 * film, as the APK does (OpenSubs.pickVerified). A file that cannot be read
 * keeps its place; loadTrack checks it again when it is picked.
 *
 * @param {number} [runtimeMin] the film's runtime, used to sanity-check timing
 */
export async function listSubtitles({ imdbId, season = 0, episode = 0,
                                      runtimeMin = 0, signal } = {}) {
  // An IMDb id is the ONLY thing tying these files to this film. A missing or
  // malformed one must never reach the catalogue: `/subtitles/movie/undefined`
  // is exactly how a viewer ends up reading another film's dialogue.
  if (!/^tt\d{6,}$/.test(String(imdbId || ''))) return [];
  const path = season && episode
    ? `series/${imdbId}:${season}:${episode}`
    : `movie/${imdbId}`;
  let data;
  try {
    const r = await fetch(`${BASE}/subtitles/${path}.json`, { signal });
    if (!r.ok) return [];
    data = await r.json();
  } catch { return []; }

  const all = Array.isArray(data?.subtitles) ? data.subtitles : [];
  const lists = SUB_LANGUAGES.map((l) => ranked(all, l.codes, runtimeMin).slice(0, l.max + SUB_SPARE));
  const urls = [...new Set(lists.flat().map((s) => s.url))];
  const texts = new Map(await Promise.all(urls.map(async (u) => [u, await readFile(u, signal)])));
  if (signal?.aborted) return [];
  const fits = (s) => { const t = texts.get(s.url); return t == null || fitsFilm(t, runtimeMin); };
  const dropped = urls.filter((u) => texts.get(u) != null && !fitsFilm(texts.get(u), runtimeMin)).length;
  if (dropped) {
    try { console.debug(`[subs] ${dropped} file(s) not this film (cues or span vs ${runtimeMin}m)`); } catch { /* no console */ }
  }
  return SUB_LANGUAGES.flatMap((l, i) => labelled(lists[i].filter(fits), l.name, l.max));
}

/**
 * SRT -> WebVTT.
 *
 * `<track>` accepts only WebVTT, and the catalogue serves SRT. The differences
 * that matter: a WEBVTT header, and `,` millisecond separators become `.`.
 */
/**
 * Cues that advertise rather than translate.
 *
 * Some uploads open with an OpenSubtitles promo (measured on Baahubali's
 * Malayalam track), which would be the first thing on screen.
 */
const PROMO = /(opensubtitles|subscene|addic7ed|podnapisi|api\.opensubtitles|www\.osdb|advertise your product|subtitles? by|encoded by|resync(ed)? by|please rate this subtitle)/i;

export function stripPromoCues(vtt) {
  const [header, ...blocks] = vtt.split(/\n\n+/);
  const kept = blocks.filter(b => {
    // Only the text lines matter - a timestamp never contains a promo.
    const text = b.split('\n').filter(l => !/-->/.test(l) && !/^\d+$/.test(l)).join(' ');
    return !PROMO.test(text);
  });
  return [header, ...kept].join('\n\n');
}

/**
 * Undo one round of UTF-8-decoded-as-Windows-1252.
 *
 * The corruption is in the FILE, not in our fetch: measured across 40
 * OpenSubtitles tracks, 0 were invalid UTF-8 but 10 already contained mojibake
 * that whoever uploaded them baked in (including two English tracks - Jawan
 * eng showed `Whoâ€¦` where the line is `Who…`). Re-decoding the response
 * differently cannot help, because the bytes we receive are valid UTF-8 for
 * the wrong characters.
 *
 * `â€¦` is what `…` (E2 80 A6) looks like when those three bytes are read as
 * cp1252 and re-encoded. Mapping the string back through cp1252 and reading it
 * as UTF-8 reverses exactly that.
 *
 * Deliberately conservative:
 *  - Only runs when the signature sequence is present, so a clean file is
 *    never touched.
 *  - Any character outside cp1252 - a real accent, Telugu, an emoji - makes
 *    the round-trip throw, and we keep the original. A track that is already
 *    correct therefore cannot be corrupted by this.
 */
// Any char that cp1252 maps to a HIGH byte (0x80-0xFF). Mojibake is a run of
// these where the original text had one non-ascii character: `\u2026` (E2 80 A6)
// becomes U+00E2 U+20AC U+00A6, so the first char is E2 - NOT the U+00C2/U+00C3
// pair that only appears for two-byte sequences. Requiring C2/C3 missed the
// reported case entirely.
const MOJIBAKE = /[\u00c0-\u00ff\u0152\u0153\u0160\u0161\u0178\u017d\u017e\u0192\u02c6\u02dc\u2013\u2014\u2018-\u201e\u2020-\u2022\u2026\u2030\u2039\u203a\u20ac\u2122][\u0080-\u00ff\u0152\u0153\u0160\u0161\u0178\u017d\u017e\u0192\u02c6\u02dc\u2013\u2014\u2018-\u201e\u2020-\u2022\u2026\u2030\u2039\u203a\u20ac\u2122]/;

// The eight cp1252 positions that do not match their unicode code point.
// Without these, a repaired line loses its curly quotes and dashes.
const CP1252_TO_BYTE = new Map([
  ['\u20ac', 0x80], ['\u201a', 0x82], ['\u0192', 0x83], ['\u201e', 0x84],
  ['\u2026', 0x85], ['\u2020', 0x86], ['\u2021', 0x87], ['\u02c6', 0x88],
  ['\u2030', 0x89], ['\u0160', 0x8a], ['\u2039', 0x8b], ['\u0152', 0x8c],
  ['\u017d', 0x8e], ['\u2018', 0x91], ['\u2019', 0x92], ['\u201c', 0x93],
  ['\u201d', 0x94], ['\u2022', 0x95], ['\u2013', 0x96], ['\u2014', 0x97],
  ['\u02dc', 0x98], ['\u2122', 0x99], ['\u0161', 0x9a], ['\u203a', 0x9b],
  ['\u0153', 0x9c], ['\u017e', 0x9e], ['\u0178', 0x9f],
]);

export function fixMojibake(text) {
  if (!text || !looksMangled(text)) return text;
  // Per LINE, not per file. Strict decoding is what makes this safe - it
  // rejects text that was not produced by this mis-decode - but one stray byte
  // anywhere then vetoed the whole track: measured on a 176KB Jawan track,
  // a single invalid byte left all 91 corrupted lines untouched. Scoping the
  // round-trip to a line keeps the strictness and contains the damage.
  return text.split('\n').map(repairLine).join('\n');
}

// OpenSubtitles' utf8 re-encoder sometimes guesses Windows-1250 instead:
// the music note E2 99 AA comes back as U+00E2 U+2122 U+015E, and U+015E is
// not in cp1252. Reverse map built once; bytes 1250 leaves undefined are skipped.
const CP1250_TO_BYTE = (() => {
  const map = new Map();
  try {
    const dec = new TextDecoder('windows-1250', { fatal: true });
    for (let b = 0x80; b <= 0xff; b++) {
      try { map.set(dec.decode(new Uint8Array([b])), b); } catch { /* undefined in 1250 */ }
    }
  } catch { /* no windows-1250 decoder: cp1252 only */ }
  return map;
})();

function roundTrip(line, table) {
  const bytes = new Uint8Array([...line].map((ch) => {
    const code = table.get(ch) ?? ch.codePointAt(0);
    // Not representable in this code page, so the line was not produced by
    // the mis-decode we are undoing.
    if (code > 0xff) throw new Error('not in code page');
    // Latin-1 code points the code page maps elsewhere would round-trip wrong.
    if (code >= 0x80 && code <= 0xff && !table.has(ch) && table === CP1250_TO_BYTE) throw new Error('not cp1250');
    return code;
  }));
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

// The cp1250 shape of the same bug: a UTF-8 lead byte (C2-F4) followed by a
// continuation byte (80-BF), both read as cp1250. `\u015b` (C5 9B) becomes
// U+0139 U+203A, and U+0139 is outside MOJIBAKE's first class.
const MOJIBAKE_1250 = (() => {
  if (!CP1250_TO_BYTE.size) return null;
  const esc = ch => '\\u' + ch.codePointAt(0).toString(16).padStart(4, '0');
  const lead = [], cont = [];
  for (const [ch, b] of CP1250_TO_BYTE) {
    if (b >= 0xc2 && b <= 0xf4) lead.push(esc(ch));
    if (b >= 0x80 && b <= 0xbf) cont.push(esc(ch));
  }
  return new RegExp(`[${lead.join('')}][${cont.join('')}]`);
})();

function looksMangled(s) {
  return MOJIBAKE.test(s) || (MOJIBAKE_1250 != null && MOJIBAKE_1250.test(s));
}

function repairLine(line) {
  if (!looksMangled(line)) return line;
  try { return roundTrip(line, CP1252_TO_BYTE); } catch { /* try cp1250 */ }
  if (!CP1250_TO_BYTE.size) return line;
  try { return roundTrip(line, CP1250_TO_BYTE); } catch {
    return line;                       // already correct, or not this bug
  }
}


export function srtToVtt(srt) {
  const body = String(srt)
    .replace(/^﻿/, '')                       // strip BOM
    .replace(/\r\n|\r/g, '\n')
    // 00:00:01,500 --> 00:00:03,000
    .replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2')
    // Cue numbers are optional in VTT and harmless, so they stay.
    .trim();
  return `WEBVTT\n\n${body}\n`;
}

/** Fetch a track and hand back a blob: url a <track> element can use. */
/**
 * The last cue's timestamp, in minutes — the runtime this file was cut for.
 *
 * This is the only certain reliability signal, and it is only available after
 * download. Measured on RRR: English variants end between 172 and 180 minutes
 * against TMDB's 187, and the 172-minute file drifts badly.
 */
export function trackSpanMin(vtt) {
  // The LATEST cue, not the last one written. Subtitle files are not reliably
  // ordered: measured on tt0330373 (Goblet of Fire), file 191411 ends with a
  // cue at 01:11 while its true final line is at 01:51, cue 274 of 412. Reading
  // the last entry measured 71 minutes instead of 111 and rejected a track that
  // was 40 minutes longer than we thought.
  let max = 0;
  for (const m of String(vtt).matchAll(/(\d{2,}):(\d{2}):(\d{2})[.,]\d{3}\s*-->/g)) {
    const mins = Number(m[1]) * 60 + Number(m[2]);
    if (mins > max) max = mins;
  }
  return max;
}

/**
 * Fetch a track and hand back a blob url a `<track>` can use.
 *
 * `runtimeMin` enables a post-download sanity check: a file whose cues stop
 * far short of the film was cut for a different release and will drift, so the
 * caller can try the next variant rather than showing captions that slide out
 * of sync halfway through.
 */
export async function loadTrack(url, { signal, offsetMs = 0, runtimeMin = 0, proxy = false } = {}) {
  let r;
  try {
    r = await fetch(url, { signal });
  } catch (err) {
    // `proxy`: a provider's own subtitle host, which may send no CORS header.
    // The browser reports that as a network TypeError (no status), so only
    // then is the same file read again through /sub-proxy. Direct first.
    if (!proxy || err?.name === 'AbortError' || signal?.aborted) throw err;
    r = await fetch(subProxyUrl(url), { signal });
  }
  if (!r.ok) throw new Error(`subtitle fetch failed: ${r.status}`);
  // Repair before parsing, so cue text and any WEBVTT header are both fixed.
  const text = fixMojibake(await r.text());
  let vtt = /^WEBVTT/.test(text.trim()) ? text : srtToVtt(text);
  vtt = stripPromoCues(vtt);

  const cues = (vtt.match(/-->/g) || []).length;
  // Not a subtitle at all: some provider hosts answer a dead file with 200
  // and a 2-byte "OK". Said apart from a song file, which does have cues.
  if (!cues) throw new Error(`subtitle file has no cues (${text.length} bytes)`);
  // A handful of cues is a song or trailer file, not a subtitle track.
  if (cues < 20) throw new Error(`subtitle has only ${cues} cues`);

  if (runtimeMin) {
    const span = trackSpanMin(vtt);
    // Credits and a trailing logo mean a track legitimately ends a few minutes
    // early; 12% short means it was timed for a different cut.
    if (span && span < runtimeMin * 0.88) {
      throw new Error(`subtitle spans ${span}min against a ${runtimeMin}min film`);
    }
  }

  if (offsetMs) vtt = shiftVtt(vtt, offsetMs);
  return URL.createObjectURL(new Blob([vtt], { type: 'text/vtt' }));
}

/* ── Viewer preferences ────────────────────────────────────────────────────
   Caption size and timing offset are per-person and per-screen, so they are
   remembered rather than re-set every session. */
const PREF_KEY = 'chitram:subs:v1';

// Medium. Was 1 when the ladder was 0.62/1/1.3/1.6; after the ladder moved
// (2026-11-20) a default of 1 matched no preset, so no size button showed as
// chosen and the default sat between Medium and Large.
const DEFAULTS = { scale: 0.82, offsetMs: 0 };

// A choice saved on the old ladder keeps its NAME: Medium stays Medium.
const LEGACY_SCALE = { 0.62: 0.5, 1: 0.82, 1.3: 1.05, 1.6: 1.3 };

export function getSubPrefs() {
  try {
    const p = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(PREF_KEY) || '{}') };
    if (LEGACY_SCALE[p.scale] != null) p.scale = LEGACY_SCALE[p.scale];
    return p;
  }
  catch { return { ...DEFAULTS }; }
}

export function setSubPrefs(next) {
  const merged = { ...getSubPrefs(), ...next };
  try { localStorage.setItem(PREF_KEY, JSON.stringify(merged)); } catch { /* private mode */ }
  return merged;
}

// Multipliers on the picture-relative base size (see .cue-text in globals.css).
//
// The low end is deliberately wider than the high end. Small was 0.8, which on
// a 390px phone picture put it 13.1px against Medium's 16.4px - a 3.3px step
// that read as "slightly medium" rather than small, which is what the viewer
// reported. 0.62 gives a step you can actually see (2026-11-21: still too big,
// now 0.5; a saved 0.62 maps to it), and the steps grow towards
// the top so each preset stays distinguishable from its neighbour.
export const SIZES = [
  { key: 0.5, label: 'Small' },
  { key: 0.82, label: 'Medium' },
  { key: 1.05, label: 'Large' },
  { key: 1.3, label: 'Extra large' },
];

/**
 * Shift every cue by `ms`.
 *
 * Subtitle files are timed against a particular release, and providers serve
 * a different cut often enough that a fixed track drifts. Re-timing the cues
 * is the only reliable fix: `<track>` exposes no offset, and adjusting
 * `startTime` on live cues is not honoured consistently across browsers.
 */
export function shiftVtt(vtt, ms) {
  if (!ms) return vtt;
  const shift = (t) => {
    const [h, m, rest] = t.split(':');
    const [sec, msec] = rest.split('.');
    let total = (+h * 3600 + +m * 60 + +sec) * 1000 + +msec + ms;
    if (total < 0) total = 0;
    const hh = Math.floor(total / 3600000);
    const mm = Math.floor((total % 3600000) / 60000);
    const ss = Math.floor((total % 60000) / 1000);
    const mss = total % 1000;
    return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:` +
           `${String(ss).padStart(2, '0')}.${String(mss).padStart(3, '0')}`;
  };
  return vtt.replace(/(\d{2}:\d{2}:\d{2}\.\d{3})/g, (m0) => shift(m0));
}
