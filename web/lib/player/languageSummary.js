import { audioLanguageKey, isKnownAudioLanguage } from './languageSources';

/** Languages a server row names. APK LanguageSummary.MAX. */
export const SUMMARY_MAX = 3;
/** Named right after the picked and the preferred language. APK LanguageSummary.FIXED. */
export const SUMMARY_FIXED = ['Hindi', 'English'];

/**
 * The language line on a Servers row: at most three names, no "+N".
 *
 * Asked for on 2026-12-24: a MultiMovies row for Leo listed 27 languages and
 * grew the row to six lines on a phone. Order: the language playing or picked
 * (`lead`), then the preferred language (Telugu), then Hindi, then English
 * (user: "Telugu, Hindi, English must be fine"), then the viewer's language
 * order (useHls audioLanguageOrder), then the row's own order. So a 27-language
 * row with nothing picked reads "Telugu, Hindi, English", with no "+N". Display
 * only: `all` keeps every language, `label` names all of them in the row's
 * accessible name, and the Audio menu still offers every one (CLAUDE.md rule 1).
 * Mirrored by android player/LanguageSummary.kt; both run
 * test/fixtures/language-summary-cases.json.
 */
export function languageSummary(languages = [], { lead = null, preferred = 'Telugu', order = [], max = SUMMARY_MAX } = {}) {
  const seen = new Set();
  const unique = [];
  for (const value of languages) {
    const key = audioLanguageKey(value);
    if (!key || !isKnownAudioLanguage(value) || seen.has(key)) continue;
    seen.add(key);
    unique.push(String(value));
  }
  const rank = [];
  for (const value of [lead, preferred, ...SUMMARY_FIXED, ...order]) {
    const key = value ? audioLanguageKey(value) : '';
    if (key && !rank.includes(key)) rank.push(key);
  }
  const position = (value) => { const i = rank.indexOf(audioLanguageKey(value)); return i < 0 ? rank.length : i; };
  const all = unique.map((value, i) => ({ value, i, p: position(value) }))
    .sort((a, b) => a.p - b.p || a.i - b.i).map((x) => x.value);
  const shown = all.slice(0, Math.max(0, max));
  const more = all.length - shown.length;
  const shownText = shown.join(', ');
  return {
    all, shown, more, shownText,
    // What the card draws. No "+N" (2026-12-24, user: "we don't have to show
    // external, keep it compact slim"): its room goes to the names.
    text: shownText,
    // The row's accessible name adds this: every language, never only the hidden ones.
    label: more > 0 ? `${all.length} audio languages: ${all.join(', ')}` : '',
  };
}
