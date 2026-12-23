/**
 * The playing row's own subtitles (row.subtitles), cut to what the menu shows.
 *
 * Same language rule as the OpenSubtitles list on the APK (OpenSubs.kt, owner
 * rule since APK 1.2.1): Telugu first, then English; other languages are not
 * offered. Providers list up to 215 files (ShowsSt), so the cap is applied per
 * language AFTER this choice: taking the first N in upstream order cut Telugu
 * whenever it sat late in an alphabetic list (Vidrift RRR: 69 files).
 *
 * Mirrored in android .../player/RowSubs.kt; web/test/rowSubtitles.test.js
 * guards that both keep the same languages, cap and labels.
 */

/** Files kept per language from one row. */
export const ROW_PER_LANGUAGE = 3;

// Order is the menu order. `words` are matched on the first word of the
// provider's lang or label, lowercased, trailing digits removed
// ("English2", "English Hi4", "en-US", "tel").
export const ROW_LANGUAGES = [
  { iso: 'te', name: 'Telugu', words: ['te', 'tel', 'telugu'] },
  { iso: 'en', name: 'English', words: ['en', 'eng', 'english'] },
];

// "English - English (forced)": forced files carry only the foreign-language
// lines, not the dialogue (vidrock v2 RRR, 2026-12-23).
const FORCED = /\bforced\b/i;

// An HLS subtitle playlist is not a caption file (APK PlayPolicy.sideloadable).
function isPlaylist(url) {
  let u = url;
  try {
    const p = new URL(url);
    if (/-proxy$/.test(p.pathname)) u = p.searchParams.get('url') || url;
    return /\.m3u8$/i.test(new URL(u).pathname);
  } catch { return /\.m3u8(\?|$)/i.test(u); }
}

function wordOf(v) {
  const m = /^[a-z]+/.exec(String(v || '').trim().toLowerCase());
  return m ? m[0] : '';
}

/** 'te' | 'en' | null for one row subtitle entry ({ url, lang, label }). */
export function rowSubLanguage(sub) {
  if (!sub) return null;
  for (const v of [sub.lang, sub.label]) {
    const w = wordOf(v);
    const hit = ROW_LANGUAGES.find((l) => l.words.includes(w));
    if (hit) return hit.iso;
  }
  return null;
}

/** "Telugu · server", "Telugu · server 2": told apart from the catalogue's "Telugu". */
export function rowSubLabel(name, index) {
  return index === 0 ? `${name} · server` : `${name} · server ${index + 1}`;
}

/**
 * Row subtitles -> menu tracks, Telugu then English, at most
 * ROW_PER_LANGUAGE each, no url twice. Ids are `row:<iso>:<n>`, so a pick
 * names the same slot on the next row and survives a source switch.
 */
export function pickRowSubtitles(list) {
  const seen = new Set();
  const out = [];
  for (const l of ROW_LANGUAGES) {
    let n = 0;
    for (const s of Array.isArray(list) ? list : []) {
      if (n >= ROW_PER_LANGUAGE) break;
      const url = s && typeof s.url === 'string' ? s.url.trim() : '';
      if (!/^https?:\/\//i.test(url) || seen.has(url) || isPlaylist(url)) continue;
      if (FORCED.test(`${s.label || ''} ${s.lang || ''}`)) continue;
      if (rowSubLanguage(s) !== l.iso) continue;
      seen.add(url);
      out.push({ id: `row:${l.iso}:${n}`, lang: l.iso, name: rowSubLabel(l.name, n), url,
                 alternates: [], release: null, fromRow: true });
      n++;
    }
  }
  return out;
}

const isTelugu = (t) => /^(te|tel)$/i.test(String(t?.lang || ''));

/**
 * The menu: Telugu tracks first (catalogue, then row), then the rest
 * (catalogue English, then row English). Keeps the catalogue's own order.
 */
export function mergeSubtitleTracks(catalogue = [], row = []) {
  const cat = Array.isArray(catalogue) ? catalogue : [];
  const own = Array.isArray(row) ? row : [];
  return [
    ...cat.filter(isTelugu), ...own.filter(isTelugu),
    ...cat.filter((t) => !isTelugu(t)), ...own.filter((t) => !isTelugu(t)),
  ];
}

/** /sub-proxy for a subtitle host that sends no CORS header (proxy/proxyServer.js). */
export function subProxyUrl(url, base = process.env.NEXT_PUBLIC_API_BASE || '') {
  return `${base}/sub-proxy?url=${encodeURIComponent(url)}`;
}
