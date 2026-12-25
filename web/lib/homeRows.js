import contract from './contracts/discovery.v1.json';
export const DISCOVERY_CONTRACT_VERSION = contract.version;

// Stable row kinds are shared with the native app and API. Labels describe
// observed metadata: popularity is not a country chart and theatrical release
// dates are not OTT arrival dates. Only My list has See all, to /list
// (2026-12-25: Browse is gone; the APK keeps the same link).
// Languages drive every row's ranking; there are no per-language rows
// (user, 2026-12-20: the home page had too many sections).

export const GENRE_ROWS = contract.genreRows;
/** The one personalized row ("Because you watched X") follows this row. */
export const PERSONALIZED_AFTER = contract.personalizedAfter;

export function homeRows(langs) {
  // type, sort and seeAll describe the server query and the APK contract;
  // the web row needs only kind, label and its limits.
  const makeRow = descriptor => {
    const { type: _type, sort: _sort, seeAll: _seeAll, ...row } = descriptor;
    return row.kind === 'list' ? { ...row, href: '/list' } : row;
  };
  const rows = contract.leadingRows.map(makeRow);
  for (const g of GENRE_ROWS) {
    rows.push({ kind: `genre-${g.id}`, label: g.label, thin: 6 });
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
