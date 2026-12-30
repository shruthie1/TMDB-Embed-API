// Viewer preferences: which languages to rank first, in order. Local-first,
// like progress and the list.
//
// Shared by the browser (localStorage) and the route handlers (query-param
// parsing), so this file must not touch `window` at import time.
const KEY = 'chitram:prefs:v1';
// Fired on window after a save, so open pages refresh without a reload.
export const PREFS_EVENT = 'chitram:prefs';

export const PREF_LANGS = [
  { code: 'te', label: 'Telugu' },
  { code: 'ta', label: 'Tamil' },
  { code: 'hi', label: 'Hindi' },
  { code: 'ml', label: 'Malayalam' },
  { code: 'kn', label: 'Kannada' },
  // 2026-12-25: English, last. Rows give it at most one slot in six and never
  // a Telugu slot (lib/catalogRows.js mixEnglish); in its default last place
  // it stays out of the audio order (lib/player/useHls.js audioLanguageOrder).
  { code: 'en', label: 'English' },
];

// The list before English. A saved list of exactly these (any order) meant
// "all languages", so it gains English once (upgradeLangs). Lists saved by this
// build carry PREFS_VERSION and are taken as they are.
export const OLD_ALL_LANGS = ['te', 'ta', 'hi', 'ml', 'kn'];
export const PREFS_VERSION = 2;

// Every major streaming app in India (TMDB watch-provider ids, watch_region=IN,
// checked against /watch/providers on 2026-11-15). Fixed for everyone: the
// OTT rows mean "streaming somewhere in India", not "on apps you picked".
export const INDIA_PROVIDERS = [
  8,     // Netflix
  119,   // Prime Video
  2336,  // JioHotstar
  232,   // Zee5
  237,   // SonyLIV
  309,   // Sun NXT
  532,   // aha
  350,   // Apple TV
  482,   // ManoramaMAX
  515,   // MX Player
];

export const DEFAULT_PREFS = Object.freeze({
  langs: PREF_LANGS.map(l => l.code),
});

const LANG_CODES = new Set(PREF_LANGS.map(l => l.code));

/** Keep known codes, in the given order, without repeats. */
export function cleanLangs(list) {
  const out = [];
  for (const c of list || []) {
    const code = String(c).trim().toLowerCase();
    if (LANG_CODES.has(code) && !out.includes(code)) out.push(code);
  }
  return out;
}

/**
 * Known codes in the fixed order (te, ta, hi, ml, kn, en), not tap order, so
 * Telugu stays first in rows and audio. APK twin: LanguagePrefs.saveChosen.
 */
export function langsInOrder(list) {
  const picked = new Set(cleanLangs(list));
  return PREF_LANGS.map(l => l.code).filter(c => picked.has(c));
}

/** Parse `te,ta,hi` from a query string. Empty or junk gives the default. */
export function parseLangs(str) {
  const out = cleanLangs(String(str || '').split(','));
  return out.length ? out : [...DEFAULT_PREFS.langs];
}

/**
 * A stored record from before English: exactly the old five means all, so
 * English joins last. Anything else, or a record saved by this build, stays.
 * Read in the fixed order (langsInOrder), whatever order it was saved in.
 * Mirrored in lib/earlyRows.js EARLY_ROWS_SCRIPT; the APK twin is
 * LanguagePrefs.langs().
 */
export function upgradeLangs(stored) {
  const langs = langsInOrder(stored?.langs);
  if ((stored?.v || 0) >= PREFS_VERSION) return langs;
  const old = langs.length === OLD_ALL_LANGS.length && OLD_ALL_LANGS.every(c => langs.includes(c));
  return old ? [...langs, 'en'] : langs;
}

export function hasPrefs() {
  try { return Boolean(localStorage.getItem(KEY)); } catch { return false; }
}

/**
 * Stored prefs; an old `providers` field is ignored. `langs: []` is a real
 * choice (Skip): no preference, so every language counts. Nothing stored
 * also means no preference.
 */
export function getPrefs() {
  try {
    const stored = JSON.parse(localStorage.getItem(KEY) || 'null');
    const langs = upgradeLangs(stored);
    // Written back once, so a later choice without English stays without it.
    if (stored && (stored.v || 0) < PREFS_VERSION && langs.length !== cleanLangs(stored.langs).length) {
      try { localStorage.setItem(KEY, JSON.stringify({ langs, v: PREFS_VERSION })); } catch { /* private mode */ }
    }
    return { langs };
  } catch {
    return { langs: [] };
  }
}

/** The languages rows and search should use: the choice, or all of them. */
export function effectiveLangs(prefs) {
  return prefs?.langs?.length ? prefs.langs : [...DEFAULT_PREFS.langs];
}

export function savePrefs({ langs }) {
  const next = { langs: langsInOrder(langs) };
  try { localStorage.setItem(KEY, JSON.stringify({ ...next, v: PREFS_VERSION })); } catch { /* private mode */ }
  try { window.dispatchEvent(new CustomEvent(PREFS_EVENT, { detail: next })); } catch { /* server */ }
  return next;
}

/** Query string for the API: `langs=te,ta`. */
export function prefsQuery({ langs } = {}) {
  return langs?.length ? new URLSearchParams({ langs: langs.join(',') }).toString() : '';
}
