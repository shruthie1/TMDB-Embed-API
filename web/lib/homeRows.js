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
  for (const code of langs) {
    for (const descriptor of contract.languageRows) {
      const kind = descriptor.kind.replace('{code}', code);
      rows.push({ kind, label: descriptor.label.replace('{language}', label(code)),
        thin: descriptor.thin, ...(descriptor.type === 'movie' ? { lang: code } : {}),
        href: href(kind, { lang: code, ...(descriptor.type === 'tv' ? { type: 'tv' } : {}) }) });
    }
  }
  for (const g of GENRE_ROWS) {
    rows.push({ kind: `genre-${g.id}`, label: g.label, thin: 6,
      href: href(`genre-${g.id}`, { genre: String(g.id) }) });
  }
  rows.push(...contract.tailRows.map(makeRow));
  return rows;
}

/**
 * Each title appears once, in the first row (in display order) that has it,
 * as Netflix does when it assembles a page. Personal rows (Continue watching,
 * My list) are never trimmed, but their titles are not
 * repeated below them.
 * A row still loading (undefined) is left as is and claims nothing.
 */
const PERSONAL = new Set(['continue', 'list']);

export function dedupeRows(rows, data, owners = new Map()) {
  const key = t => `${t.mediaType}-${t.tmdbId}`;
  const sources = new Map(rows.map(r => [r.kind, data[r.kind]]));
  // Eviction/preferences/refresh may remove either the owner row or its title.
  for (const [id, owner] of owners) {
    if (!sources.get(owner)?.some(t => key(t) === id) || PERSONAL.has(owner)) owners.delete(id);
  }
  let out;
  // Releasing a hidden row can make a title available to an earlier row.
  // Settle those releases before assigning new owners (bounded by row count).
  for (let pass = 0; pass <= rows.length; pass++) {
    const seen = new Set();
    let released = false;
    out = {};
    for (const { kind, ranked, thin = 0 } of rows) {
      const titles = data[kind];
      if (!titles) { out[kind] = titles; continue; }
      const personal = PERSONAL.has(kind);
      out[kind] = personal || ranked ? titles : titles.filter(t => {
        const id = key(t), owner = owners.get(id);
        return !seen.has(id) && (!owner || owner === kind);
      });
      if (out[kind].length < thin) {
        for (const [id, owner] of owners) {
          if (owner === kind) { owners.delete(id); released = true; }
        }
      } else {
        for (const t of out[kind]) seen.add(key(t));
      }
    }
    if (!released) break;
  }
  for (const { kind, thin = 0 } of rows) {
    if (!PERSONAL.has(kind) && out[kind]?.length >= thin) {
      for (const t of out[kind]) owners.set(key(t), kind);
    }
  }
  return out;
}
