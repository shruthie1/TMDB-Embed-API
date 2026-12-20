import contract from './contracts/discovery.v1.json';
export const DISCOVERY_CONTRACT_VERSION = contract.version;

// Stable row kinds are shared with the native app and API. Labels describe
// observed metadata: popularity is not a country chart and theatrical release
// dates are not OTT arrival dates. See All keeps the exact rail scope.
// Languages drive every row's ranking; there are no per-language rows
// (user, 2026-12-20: the home page had too many sections).

export const GENRE_ROWS = contract.genreRows;
/** The one personalized row ("Because you watched X") follows this row. */
export const PERSONALIZED_AFTER = contract.personalizedAfter;

export function homeRows(langs) {
  const href = (kind, extra = {}) => `/browse?${new URLSearchParams({ row: kind, lang: langs.join(','), ...extra })}`;
  const makeRow = descriptor => {
    const { type, sort, seeAll, ...row } = descriptor;
    if (row.kind === 'continue') return row;
    if (row.kind === 'list') return { ...row, href: '/list' };
    // Top 10 has no See all: any longer list would no longer be a top 10.
    if (seeAll === false) return row;
    return { ...row, href: href(row.kind, { ...(type ? { type } : {}), ...(sort ? { sort } : {}) }) };
  };
  const rows = contract.leadingRows.map(makeRow);
  for (const g of GENRE_ROWS) {
    rows.push({ kind: `genre-${g.id}`, label: g.label, thin: 6,
      href: href(`genre-${g.id}`, { genre: String(g.id) }) });
  }
  rows.push(...contract.tailRows.map(makeRow));
  return rows;
}

/**
 * Each title appears once, in the first row in PLAN order (display order)
 * that has it, as Netflix does when it assembles a page. Load order does not
 * matter: the result is recomputed from every loaded row on each call, so a
 * row that answers late takes its titles back from rows below it.
 * Personal rows (Continue watching, My list) and ranked rows are never
 * trimmed, but their titles are not repeated below them. A row with a
 * `limit` (Top 10) shows only its first `limit` titles and claims only those,
 * so the rest of its pool can still fill the rows below. A row left under its
 * `thin` limit is hidden and claims nothing.
 * A row still loading (undefined) is left as is and claims nothing.
 */
const PERSONAL = new Set(['continue', 'list']);

export function dedupeRows(rows, data) {
  const key = t => `${t.mediaType}-${t.tmdbId}`;
  const seen = new Set();
  const out = {};
  for (const { kind, ranked, limit, thin = 0 } of rows) {
    const titles = limit && data[kind] ? data[kind].slice(0, limit) : data[kind];
    if (!titles) { out[kind] = titles; continue; }
    out[kind] = PERSONAL.has(kind) || ranked ? titles : titles.filter(t => !seen.has(key(t)));
    if (out[kind].length >= thin) for (const t of out[kind]) seen.add(key(t));
  }
  return out;
}
