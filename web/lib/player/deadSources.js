import { languageName } from '../subtitles';
import { displayLanguage, isResolvedLanguage, sourceAudioLanguages } from './languageSources';
import { liftContext, rowLift } from './weightedOrder';

/**
 * Which sources died this session, by SOURCE ID.
 *
 * Keyed by provider name until 2026-11-16, and a name no longer identifies a
 * row: Devara (movie/811941) comes back as five CastleTV rows. One CastleTV
 * failure therefore marked all five dead, recovery found "no alternative"
 * while four untouched rows were still in hand, and with every row "dead" the
 * VaPlayer embed took over the stage. The id is the row's identity everywhere
 * else in the player, so it is the identity here too.
 *
 * A row with no id (older shapes) falls back to its provider name.
 */
export const deadKey = (s) => (s?.id != null ? s.id : s?.provider);

/** Record the row that just failed, by its id (or name when it has none). */
export function markDead(dead, { id = null, provider = null } = {}) {
  const key = id != null ? id : provider;
  if (key != null) dead.add(key);
  return dead;
}

const langKey = (l) => String(languageName(l) || '').trim().toLowerCase();

/** Pixel height from a quality claim: "1080p" -> 1080, "4K" -> 2160, "Auto" -> null. */
export function qualityHeight(q) {
  const t = String(q || '').toLowerCase();
  if (/\b(4k|uhd|2160)/.test(t)) return 2160;
  const m = t.match(/(\d{3,4})p?/);
  return m ? Number(m[1]) : null;
}

/**
 * The file behind a row plus what it claims to be, or null when unknown: host
 * and path of the innermost url (the query holds signatures), languages and
 * quality. Two servers of one provider can list the same file (1737773,
 * 2026-12-22: 4 MultiMovies rows, 2 files). A demux url names its file in the
 * query, so it has no key. Same rule as the APK's PlayPolicy.fileKey.
 */
export function fileKey(s) {
  let url = s?.masterUrl;
  for (let i = 0; i < 3 && url; i += 1) {
    let u;
    try { u = new URL(url, 'http://local.invalid'); } catch { return null; }
    const inner = u.searchParams.get('url');
    if (inner && /^https?:/i.test(inner)) { url = inner; continue; }
    if (u.hostname === 'local.invalid' || /demux/i.test(u.pathname)
      || !/\.(m3u8|mp4|mkv|mpd|txt)$/i.test(u.pathname)) return null;
    const langs = (Array.isArray(s.languages) ? s.languages : []).filter(Boolean).map(langKey).sort();
    return [u.hostname.toLowerCase() + u.pathname, langs.join(','), s.quality || ''].join('|');
  }
  return null;
}

/**
 * The playable row to fail over to, or null. Never a dead row. A row with the
 * same file as a dead row comes after the others, but before any row that
 * declares only another language.
 *
 * A failover must not change the spoken language. Providers differ in audio
 * for one title (RRR, movie/579974), so the first alive row in list order can
 * swap Telugu for Hindi with nobody asking for it. Only the viewer's own
 * language pick may cross languages; that path calls switchSource with `lang`
 * and never comes through here.
 *
 * `opts.lang`   the language PLAYING now (name or code). Ranks rows:
 *               carries it (a hybrid row lists its paired audio languages, so
 *               it counts), then rows that declare no languages (may carry it;
 *               a server switch never pairs, owner rule 2026-11-21), then
 *               rows that declare only other languages.
 * `opts.height` the height playing now; nearer heights first within a rank.
 * List order breaks ties. With no opts this is the first alive row, as before.
 */
export function nextAlive(sources = [], dead = new Set(), { lang = null, height = null } = {}) {
  const want = lang ? langKey(lang) : '';
  const h = Number(height) > 0 ? Number(height) : null;
  const langRank = (s) => {
    if (!want) return 0;
    const langs = (Array.isArray(s.languages) ? s.languages : []).filter(Boolean);
    // A Telugu guess that failed twice on this title (server langRank) is
    // not counted as carrying it: it ranks with the untagged rows.
    if (langs.some((l) => langKey(l) === want)) return s.langRank === 'guess-failed' ? 1 : 0;
    return langs.length ? 2 : 1;
  };
  // Inside rank 1: untagged-ok, then the failed guess, then plain untagged
  // (server lib/media/guessDemotion.js, APK PlayPolicy.ordered).
  const labelOrder = (r) => (r.l !== 1 ? 0 : r.s.langRank === 'untagged-ok' ? 0 : r.s.langRank === 'guess-failed' ? 1 : 2);
  const dist = (s) => {
    if (h == null) return 0;
    const sh = qualityHeight(s.quality);
    return sh == null ? Infinity : Math.abs(sh - h);
  };
  // Start hedge (startRace.js raceMark), this play only: inside one language
  // rank a proven row goes first and a refused row last; the rest keep order.
  // A row the server's byte check refused (toSource bytesRefused) is last too.
  const raceRank = (r) => (r.s.race === 'proven' ? 0 : (r.s.race === 'refused' || r.s.bytesRefused) ? 2 : 1);
  const deadFiles = new Set((sources || []).filter((s) => dead.has(deadKey(s))).map(fileKey).filter(Boolean));
  const alive = (sources || [])
    .map((s, i) => ({ s, i }))
    .filter(({ s }) => s?.masterUrl && !dead.has(deadKey(s)))
    .map((r) => ({ ...r, l: langRank(r.s), d: dist(r.s), f: deadFiles.size && deadFiles.has(fileKey(r.s)) ? 1 : 0 }));
  // The nearest height breaks ties only when no row has more lift than another
  // (favourite, direct here: lib/player/weightedOrder.js). With lift in play
  // the ranked order stands, so a favourite or direct row the weighted order
  // put first is tried first, and a failed one falls through to the next row.
  const ctx = liftContext();
  const lifts = new Set(alive.map((r) => rowLift(r.s, ctx)));
  if (lifts.size > 1) alive.forEach((r) => { r.d = 0; });
  const ranked = alive
    // A lengthSuspect row (server) comes after every other row, any language.
    .sort((a, b) => (a.s.lengthSuspect ? 1 : 0) - (b.s.lengthSuspect ? 1 : 0)
      || (a.l === 2) - (b.l === 2) || a.f - b.f || a.l - b.l || labelOrder(a) - labelOrder(b) || raceRank(a) - raceRank(b) || (a.d === b.d ? 0 : a.d < b.d ? -1 : 1) || a.i - b.i);
  return ranked.length ? ranked[0].s : null;
}

/**
 * The language failover ranks by. The viewer's pick first, then the playing
 * track's name or lang when it is a real language. multimovies and vidrift
 * masters name their one rendition "Audio", so those fall back to the
 * current row's own languages (APK snapshotCtx does the same).
 */
export function failoverLanguage({ wantLang = null, track = null, row = null } = {}) {
  if (wantLang) return wantLang;
  const fromTrack = [track?.name, track?.lang].find(isResolvedLanguage);
  if (fromTrack) return String(displayLanguage(fromTrack));
  return sourceAudioLanguages(row)[0] || (row?.languages || []).find(Boolean) || null;
}
