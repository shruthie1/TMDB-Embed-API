// Search page state model. Pure functions, no React, so the page, the tests
// and the APK twin (android ui/common/SearchModel.kt) share one set of rules.
//
// The ranking itself belongs to /api/search (lib/searchRank.js). This file
// only arranges the ranked list: the first title becomes the top result, the
// rest are grouped by kind in the order the ranking first reached each kind.

import { PREF_LANGS } from '../../lib/prefs';

export const GROUPS = [
  { key: 'movie', label: 'Movies' },
  { key: 'tv', label: 'Shows' },
  { key: 'person', label: 'People' },
];

/**
 * One ranked list from the /api/search body. `titles` holds titles in rank
 * order; each person in `people` carries `rank`, its place in the merged
 * order. A person without a rank goes after the titles.
 */
export function mergeRanked(titles = [], people = []) {
  const ts = Array.isArray(titles) ? titles.filter(Boolean) : [];
  const ps = (Array.isArray(people) ? people.filter(Boolean) : [])
    .map(p => ({ ...p, mediaType: 'person', title: p.title || p.name || '' }));
  const ranked = ps.filter(p => Number.isInteger(p.rank)).sort((a, b) => a.rank - b.rank);
  const out = [];
  let ti = 0;
  while (ti < ts.length || ranked.length) {
    if (ranked.length && (ranked[0].rank <= out.length || ti >= ts.length)) out.push(ranked.shift());
    else out.push(ts[ti++]);
  }
  return [...out, ...ps.filter(p => !Number.isInteger(p.rank))];
}

/** "Acting. Known for Baahubali, Salaar": the line under a person's name. */
export function personLine(p) {
  const known = (p?.knownForTitles || []).map(t => t.title).filter(Boolean).slice(0, 2);
  return [p?.knownFor, known.length ? `Known for ${known.join(', ')}` : null].filter(Boolean).join('. ');
}

/**
 * What the results area shows.
 * - idle: nothing typed (recent and trending show instead)
 * - loading: a query is typed and its answer is not in yet (includes debounce)
 * - error: the answer failed; with titles it is a partial answer
 * - empty: the answer is in and has no titles
 * - results: the answer is in and has titles
 */
export function searchPhase({ query, resultsFor, loading, done, count, error }) {
  const q = (query || '').trim();
  if (!q) return 'idle';
  if (resultsFor !== q || loading || !done) return 'loading';
  if (error) return 'error';
  return count > 0 ? 'results' : 'empty';
}

/**
 * Top result plus groups. The top result is removed from its group so no
 * title shows twice. Groups follow the rank of their best member: when the
 * best match is a series, Shows comes before Movies.
 */
export function groupResults(titles = []) {
  const list = Array.isArray(titles) ? titles.filter(Boolean) : [];
  if (!list.length) return { top: null, groups: [] };
  const [top, ...rest] = list;
  const order = [];
  const byKey = new Map();
  for (const t of rest) {
    const key = GROUPS.some(g => g.key === t.mediaType) ? t.mediaType : 'movie';
    if (!byKey.has(key)) { byKey.set(key, []); order.push(key); }
    byKey.get(key).push(t);
  }
  const groups = order.map(key => ({ ...GROUPS.find(g => g.key === key), items: byKey.get(key) }));
  return { top, groups };
}

/** Plain names for the trending chips: unique, short enough for a chip. */
export function trendingTerms(titles = [], max = 8) {
  const seen = new Set();
  const out = [];
  for (const t of titles || []) {
    const name = (t?.title || '').trim();
    const k = name.toLowerCase();
    if (!name || name.length > 32 || seen.has(k)) continue;
    seen.add(k);
    out.push(name);
    if (out.length >= max) break;
  }
  return out;
}

/** Label of the language search ranks first. Telugu when none is chosen. */
export function firstLanguage(langs) {
  const code = langs?.[0] || 'te';
  return PREF_LANGS.find(l => l.code === code) || PREF_LANGS[0];
}

/**
 * What Back does on the search page.
 * - 'clear': text is typed; empty the field and put focus in it.
 * - 'exit':  the field is empty; leave the page.
 * - null:    not a Back press, or the field needs the key (Backspace deletes).
 *
 * Back is Escape on a keyboard and Backspace on a TV remote (lib/tvKeys.js).
 * In the field, Escape clears; Backspace deletes text and only leaves the page
 * once the field is already empty, so the remote never gets stuck in it.
 */
export function searchBack({ key, keyCode, tv, inField, query }) {
  const typed = !!(query || '').length;
  const escape = key === 'Escape';
  const backspace = key === 'Backspace' || keyCode === 8;
  const goBack = key === 'GoBack' || key === 'BrowserBack';
  if (!escape && !backspace && !goBack) return null;
  if (backspace && !tv) return null;
  if (inField) {
    if (backspace) return typed ? null : 'exit';
    if (escape) return typed ? 'clear' : null;
    return typed ? 'clear' : 'exit';
  }
  if (typed) return 'clear';
  // An empty page with focus outside the field: Escape stays a no-op on a
  // desktop, the remote Back leaves (lib/dpad.js would do the same).
  return escape && !tv ? null : 'exit';
}
