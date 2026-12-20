import { audioLanguageKey, languageSourceIndex, sourceAudioLanguages, trackAudioLanguage } from './languageSources';

/**
 * Which audio language is playing, for the bar label and the panel check.
 *
 * Bug 2026-12-21 (O.M 1384528, HubCloud): the master carries every language
 * twice (5.1 and stereo). The language menu kept the LAST track id per
 * language, pickLanguage plays the FIRST, and the bar read "Default" after a
 * Hindi pick. Rule 1: the language is known, so it must be shown.
 *
 * Order: the playing track's own language, then the language the viewer
 * picked (when the row carries it or lists nothing), then the row's one
 * language. null only when nothing at all is known.
 */
export function playingAudioLanguage({ audioTracks = [], currentAudio, wantLang = null, row = null } = {}) {
  const track = Array.isArray(audioTracks) ? audioTracks.find((t) => t.id === currentAudio) : null;
  const own = track ? trackAudioLanguage(track) : null;
  if (own) return own;
  const listed = [...sourceAudioLanguages(row), ...(Array.isArray(row?.languages) ? row.languages : [])].filter(Boolean);
  if (wantLang && (!listed.length || listed.some((l) => audioLanguageKey(l) === audioLanguageKey(wantLang)))) return String(wantLang);
  const keys = new Set(listed.map(audioLanguageKey));
  return keys.size === 1 ? String(listed[0]) : null;
}

/**
 * One row per language. When a language has several tracks, the row keeps
 * the playing track's id, so the check and the label follow what plays.
 *
 * @param {{options: object[], current: any}} base   audioOptions() result
 * @param {object[]} audioSources                     every source, for the language index
 * @param {string|null} playing                       playingAudioLanguage()
 * @param {(entry) => object} [extra]                 extra fields for index-only rows
 * @returns {{options: object[], current: any, label: string|null}}
 */
export function languageAudioMenu({ base, audioSources = [], playing = null, extra = () => ({}) }) {
  const options = new Map();
  for (const o of base.options) {
    const key = audioLanguageKey(o.name);
    const seen = options.get(key);
    if (!seen || o.id === base.current) options.set(key, o);
  }
  for (const [key, entry] of languageSourceIndex(audioSources).byLanguage) {
    const existing = options.get(key);
    options.set(key, { ...existing, id: existing?.id ?? `language:${entry.language}`, name: entry.language, ...extra(entry, existing) });
  }
  const list = [...options.values()];
  let current = list.some((o) => o.id === base.current) ? base.current : null;
  const currentRow = list.find((o) => o.id === current);
  // A generic track name ("Audio") says nothing: name the known language instead.
  if (playing && (!currentRow || audioLanguageKey(currentRow.name) !== audioLanguageKey(playing))) {
    const byLanguage = options.get(audioLanguageKey(playing));
    if (byLanguage) current = byLanguage.id;
  }
  const label = list.find((o) => o.id === current)?.name || playing || null;
  return { options: list, current, label };
}
