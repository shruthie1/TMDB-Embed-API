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

/** Hero slides (contract hero.count), the hero row kind and its refresh floor. */
export const HERO_COUNT = contract.hero.count;
export const HERO_KIND = contract.hero.kind;

const titleKey = t => `${t.mediaType}:${t.tmdbId}`;

/**
 * The hero list: trending only (user, 2026-12-25: "must be always point in
 * time trending content"). Continue watching is the first row, never a hero
 * slide. `fallback` (Top 10, New, Series) fills it only when the hero row
 * failed or came back short, so the hero is never empty while any row has a
 * title. Mirrored by the APK's HomeRows.heroPool.
 */
export function heroPool({ hero = [], fallback = [] }) {
  const seen = new Set();
  const out = [];
  for (const t of [...hero, ...fallback]) {
    if (!t?.backdrop || seen.has(titleKey(t))) continue;
    seen.add(titleKey(t));
    out.push(t);
    if (out.length === HERO_COUNT) break;
  }
  return out;
}

/**
 * A refreshed hero list must not swap the slide under the viewer: the title
 * at `at` keeps that place (or the nearest one), the new list fills the rest.
 * An empty refresh keeps what is shown. Returns the list and the index of the
 * viewed slide. Mirrored by the APK's HomeRows.stableHero.
 */
export function stableHero(shown, incoming, at, keep = () => true) {
  if (!incoming.length) return { pool: shown, at };
  const current = shown.length ? shown[at % shown.length] : null;
  // A slide the viewer has finished is never pinned (APK HomeRows.stableHero).
  if (!current || !keep(current)) return { pool: incoming.slice(0, HERO_COUNT), at: 0 };
  const fresh = incoming.find(t => titleKey(t) === titleKey(current)) || current;
  const rest = incoming.filter(t => titleKey(t) !== titleKey(current));
  const pos = Math.min(at % shown.length, rest.length);
  const pool = [...rest.slice(0, pos), fresh, ...rest.slice(pos)].slice(0, HERO_COUNT);
  return { pool, at: pos };
}
