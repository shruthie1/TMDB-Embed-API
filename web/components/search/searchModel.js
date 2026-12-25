// Search page state model (2026-12-25 spec, "keep it simple"). Pure
// functions, no React, so the page, the tests and the APK twin
// (android ui/common/SearchModel.kt) share one set of rules and strings.
//
// Idle: the field, one line of recent chips, the Trending now grid.
// Results: one line of people, then one poster grid in the API's order.
// Ranking belongs to /api/search (lib/searchRank.js); nothing here reorders titles.

export const MAX_RECENT = 6;
export const MAX_PEOPLE = 3;
/** Trending posters on the idle and no-results screens. */
export const MAX_TRENDING = 12;

/**
 * The Search tab or "/" pressed while already on /search: the page empties
 * the field and focuses it, with no new history entry (Nav.jsx, Shortcuts.jsx).
 */
export const SEARCH_HOME_EVENT = 'chitram:search-home';

export const COPY = {
  placeholder: 'Search movies, shows and people',
  recent: 'Recent',
  clear: 'Clear',
  trending: 'Trending now',
  noResults: (q) => `No results for “${q}”`,
  noResultsHint: 'Check the spelling or try fewer words.',
};

/** The people line: ranked people by server rank, then unranked ones in server order, at most three. */
export function peopleLine(people = []) {
  const ps = Array.isArray(people) ? people.filter(Boolean) : [];
  const ranked = ps.filter(p => Number.isInteger(p.rank)).sort((a, b) => a.rank - b.rank);
  return [...ranked, ...ps.filter(p => !Number.isInteger(p.rank))].slice(0, MAX_PEOPLE)
    .map(p => ({ ...p, title: p.title || p.name || '' }));
}

/** Recent chips, newest first (lib/recent.js stores newest first). */
export const recentChips = (recent = []) => (Array.isArray(recent) ? recent.slice(0, MAX_RECENT) : []);

/**
 * One ranked list from the /api/search body. The page no longer shows a
 * merged list; test/searchFixture.test.js uses this to check the server order. `titles` holds titles in rank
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
