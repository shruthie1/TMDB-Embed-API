import { PREF_LANGS } from './prefs';
import contract from './contracts/discovery.v1.json';
export const DISCOVERY_CONTRACT_VERSION = contract.version;

// Stable row kinds are shared with the native app and API. Labels describe
// observed metadata: popularity is not a country chart and theatrical release
// dates are not OTT arrival dates. See All keeps the exact rail scope.
const label = (code) => PREF_LANGS.find(l => l.code === code)?.label || code;

export const GENRE_ROWS = contract.genreRows;

export function homeRows(langs) {
  const href = (kind, extra = {}) => `/browse?${new URLSearchParams({ row: kind, lang: langs.join(','), ...extra })}`;
  const makeRow = descriptor => {
    const { type, sort, ...row } = descriptor;
    if (row.kind === 'continue') return row;
    if (row.kind === 'list') return { ...row, href: '/list' };
    return { ...row, href: href(row.kind, { ...(type ? { type } : {}), ...(sort ? { sort } : {}) }) };
  };
  const rows = contract.leadingRows.map(makeRow);
  for (const g of GENRE_ROWS) {
    rows.push({ kind: `genre-${g.id}`, label: g.label, thin: 6,
      href: href(`genre-${g.id}`, { genre: String(g.id) }) });
  }
  rows.push(...contract.tailRows.map(makeRow));
  for (const code of langs) {
    for (const descriptor of contract.languageRows) {
      const kind = descriptor.kind.replace('{code}', code);
      rows.push({ kind, label: descriptor.label.replace('{language}', label(code)),
        thin: descriptor.thin, ...(descriptor.type === 'movie' ? { lang: code } : {}),
        href: href(kind, { lang: code, ...(descriptor.type === 'tv' ? { type: 'tv' } : {}) }) });
    }
  }
  return rows;
}

/**
 * Each title appears once, in the first row in PLAN order (display order)
 * that has it, as Netflix does when it assembles a page. Load order does not
 * matter: the result is recomputed from every loaded row on each call, so a
 * row that answers late takes its titles back from rows below it.
 * Personal rows (Continue watching, My list) and ranked rows are never
 * trimmed, but their titles are not repeated below them. A row left under its
 * `thin` limit is hidden and claims nothing.
 * A row still loading (undefined) is left as is and claims nothing.
 */
const PERSONAL = new Set(['continue', 'list']);

export function dedupeRows(rows, data) {
  const key = t => `${t.mediaType}-${t.tmdbId}`;
  const seen = new Set();
  const out = {};
  for (const { kind, ranked, thin = 0 } of rows) {
    const titles = data[kind];
    if (!titles) { out[kind] = titles; continue; }
    out[kind] = PERSONAL.has(kind) || ranked ? titles : titles.filter(t => !seen.has(key(t)));
    if (out[kind].length >= thin) for (const t of out[kind]) seen.add(key(t));
  }
  return out;
}
