/**
 * The Plays page model: GET /api/admin/plays (lib/plays/report.js,
 * docs/api/admin.md "Plays") made safe to render, plus the page's filters and
 * wording. Pure; test/adminPlaysModel.test.jsx.
 *
 * Never invent a number: a field that is missing or not a number becomes
 * null, and the page shows "No data" for it.
 */
import { searchRows } from '../../../lib/adminTable';
import { FAIL_BAD, failTone } from '../../../lib/adminStatus';

export const RANGES = ['24h', '7d', '30d'];
export const LIST_MAX = 50;          // lib/plays/report.js LIST_MAX
export const TELUGU = 'Telugu';
export const UNKNOWN = 'unknown';    // the filter value for "no known audio language"

const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const arr = (v) => (Array.isArray(v) ? v : []);

/** A finite number, or null. Numeric strings count; '' and junk do not. */
export function num(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return null;
}
const count = (v) => { const n = num(v); return n == null || n < 0 ? null : n; };
const rate = (v) => { const n = num(v); return n == null || n < 0 || n > 1 ? null : n; };
const text = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const strings = (v) => arr(v).map(text).filter(Boolean);

/** Epoch ms from ms, seconds or an ISO string. */
export function ms(v) {
  const n = num(v);
  if (n != null) return n < 1e12 ? n * 1000 : n;
  if (typeof v === 'string') { const d = Date.parse(v); return Number.isFinite(d) ? d : null; }
  return null;
}

function breakRow(r, withRate) {
  if (!isObj(r)) return null;
  const plays = count(r.plays);
  const ok = count(r.ok);
  const fails = count(r.fails);
  const row = { key: text(r.key) || '-', plays, ok, fails };
  if (withRate) row.failRate = rate(r.failRate) ?? (plays && fails != null ? fails / plays : null);
  return row;
}

/** One title entry; null when it has no TMDB id (it cannot be named or opened). */
export function titleRow(t) {
  if (!isObj(t)) return null;
  const tmdbId = count(t.tmdbId);
  if (tmdbId == null) return null;
  const type = t.type === 'tv' ? 'tv' : 'movie';
  const poster = text(t.posterPath);
  return {
    key: `${type}:${tmdbId}`,
    type,
    tmdbId,
    title: text(t.title),
    posterPath: poster && (poster.startsWith('/') || poster.startsWith('https://')) ? poster : null,
    year: count(t.year),
    plays: count(t.plays),
    ok: count(t.ok),
    fails: count(t.fails),
    lastAt: ms(t.lastAt) || null,
    languages: strings(t.languages),
    clients: strings(t.clients),
    episodes: type === 'tv' ? count(t.episodes) : null,
  };
}

/**
 * The server answer, made safe. Returns null when the body is not an object.
 * `dropped` counts list entries left out because they had no TMDB id.
 */
export function normalizePlays(raw) {
  if (!isObj(raw)) return null;
  const t = isObj(raw.totals) ? raw.totals : {};
  const list = (v) => arr(v).map(titleRow);
  const top = list(raw.top);
  const recent = list(raw.recent);
  const breaks = (v, withRate = false) => arr(v).map((r) => breakRow(r, withRate)).filter(Boolean);
  return {
    range: text(raw.range),
    since: ms(raw.since),
    totals: {
      plays: count(t.plays),
      ok: count(t.ok),
      fails: count(t.fails),
      failRate: rate(t.failRate),
      teluguPlays: count(t.teluguPlays),
      knownLangPlays: count(t.knownLangPlays),
      teluguShare: rate(t.teluguShare),
    },
    byLanguage: breaks(raw.byLanguage),
    byClient: breaks(raw.byClient),
    byAppVersion: breaks(raw.byAppVersion),
    byResolvePath: breaks(raw.byResolvePath),
    byProvider: breaks(raw.byProvider, true),
    top: top.filter(Boolean),
    recent: recent.filter(Boolean),
    listsKnown: Array.isArray(raw.top) && Array.isArray(raw.recent),
    // Breakdowns the server sent as lists: a missing one is "No data", not "no plays".
    sent: Object.fromEntries(['byLanguage', 'byClient', 'byAppVersion', 'byResolvePath', 'byProvider'].map((k) => [k, Array.isArray(raw[k])])),
    dropped: top.filter((x) => !x).length + recent.filter((x) => !x).length,
    titlesPending: count(raw.titlesPending) || 0,
    capped: count(raw.capped) || 0,
    // Missing means an older server: no warning, since nothing says the store is off.
    persistent: raw.persistent !== false,
    retentionDays: count(raw.retentionDays),
    notes: strings(raw.notes),
  };
}

// ---- words -----------------------------------------------------------------

/** The server writes `-` for an unknown key (web rows, old APKs). */
export const keyLabel = (k) => (k == null || k === '' || k === '-' ? 'Unknown' : String(k));
const CLIENTS = { web: 'Web', apk: 'APK' };
export const clientLabel = (k) => (k === '-' || !k ? 'Unknown' : CLIENTS[k] || k);
export const typeLabel = (type) => (type === 'tv' ? 'TV show' : 'Movie');
export const titleName = (t) => t.title || `${t.type === 'tv' ? 'TV' : 'Movie'} ${t.tmdbId}`;
export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** 0..1 to a percent number, one decimal. */
export const toPct = (r) => (r == null ? null : Math.round(r * 1000) / 10);

/** Fail-rate tone and word: the shared rule in lib/adminStatus (over 5% Raised, over 20% High). */
export { failTone };

/** "Movie · 2020" or "TV show · 2019 · 3 episodes". */
export function titleMeta(t) {
  const parts = [typeLabel(t.type)];
  if (t.year) parts.push(String(t.year));
  if (t.type === 'tv' && t.episodes != null) parts.push(plural(t.episodes, 'episode'));
  return parts.join(' · ');
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** `since` is the start of a UTC day: "23 Dec 2026 (UTC)". */
export function utcDay(since) {
  if (since == null) return null;
  const d = new Date(since);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

// ---- sections --------------------------------------------------------------

/**
 * Problems, worst first: the store is off, providers that fail more than one
 * play in five, sessions not counted.
 */
export function problemsOf(d) {
  if (!d) return [];
  const out = [];
  if (d.sent && !d.sent.byProvider) {
    out.push({ id: 'noprov', tone: 'warn', title: 'No provider numbers', text: 'The server answer has no byProvider list, so failing providers cannot be checked.' });
  }
  if (d.persistent === false) {
    out.push({ id: 'store', tone: 'bad', title: 'Play counts are off', text: 'The store runs on the JSON fallback, so no plays are kept.' });
  }
  const bad = d.byProvider.filter((p) => p.failRate != null && p.failRate > FAIL_BAD)
    .sort((a, b) => b.failRate - a.failRate || (b.plays || 0) - (a.plays || 0));
  for (const p of bad) {
    const known = p.key !== '-';
    out.push({
      id: `p:${p.key}`, tone: 'bad', title: known ? p.key : 'Unknown provider',
      href: known ? `/admin/providers/${encodeURIComponent(p.key)}` : null,
      badge: `${toPct(p.failRate)}% failed`,
      text: p.fails != null && p.plays != null ? `${p.fails} of ${p.plays} plays failed on this provider.` : null,
    });
  }
  if (d.capped > 0) {
    out.push({ id: 'capped', tone: 'warn', title: 'Sessions not counted',
      text: `${plural(d.capped, 'session')} since the last restart: one IP went over its daily budget.` });
  }
  return out;
}

/** Breakdown rows as BarChart data: plays per key, with the fails as a note. */
export function bars(rows, { label = keyLabel, accent = null } = {}) {
  return rows.filter((r) => r.plays != null).map((r) => ({
    key: r.key,
    label: label(r.key),
    value: r.plays,
    tone: accent && r.key === accent ? 'accent' : 'muted',
    note: r.fails ? `${r.fails} failed` : undefined,
  }));
}

// ---- titles: filters, search, detail ----------------------------------------

export const LISTS = [
  { value: 'recent', label: 'Recent' },
  { value: 'top', label: 'Most played' },
];

export const CLIENT_FILTER = { key: 'client', label: 'Client', options: [{ value: 'apk', label: 'APK' }, { value: 'web', label: 'Web' }] };
export const OUTCOME_FILTER = { key: 'outcome', label: 'Outcome', options: [{ value: 'failed', label: 'Some failed' }, { value: 'clean', label: 'All played' }] };
export const TYPE_FILTER = { key: 'type', label: 'Type', options: [{ value: 'movie', label: 'Movies' }, { value: 'tv', label: 'TV shows' }] };

/**
 * Language filter options from the data: Telugu first (the standing
 * requirement, always offered), then by plays, then "Unknown".
 */
export function languageOptions(d) {
  const plays = new Map();
  for (const r of d ? d.byLanguage : []) if (r.key !== '-') plays.set(r.key, r.plays || 0);
  for (const t of d ? [...d.top, ...d.recent] : []) for (const l of t.languages) if (!plays.has(l)) plays.set(l, 0);
  plays.delete(TELUGU);
  const rest = [...plays.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k]) => k);
  return [TELUGU, ...rest].map((v) => ({ value: v, label: v })).concat({ value: UNKNOWN, label: 'Unknown' });
}

/** Search (title, year, TMDB id) and filters (each an array, empty = all). */
export function filterTitles(rows, { q = '', lang = [], client = [], outcome = [], type = [] } = {}) {
  let out = searchRows(rows, q, [(t) => titleName(t), 'year', 'tmdbId']);
  if (lang.length) out = out.filter((t) => lang.some((l) => (l === UNKNOWN ? t.languages.length === 0 : t.languages.includes(l))));
  if (client.length) out = out.filter((t) => client.some((c) => t.clients.includes(c)));
  if (outcome.length) out = out.filter((t) => outcome.some((o) => (o === 'failed' ? (t.fails || 0) > 0 : o === 'clean' ? t.fails === 0 : false)));
  if (type.length) out = out.filter((t) => type.includes(t.type));
  return out;
}

/** The title behind ?open=, from either list. */
export function findTitle(d, key) {
  if (!d || !key) return null;
  return d.top.find((t) => t.key === key) || d.recent.find((t) => t.key === key) || null;
}

/**
 * Facts for the drawer, each a [label, value] pair; null values read "No data".
 * Rank comes from the server's Most played list; a title outside it has none.
 */
export function titleFacts(t, d) {
  const total = d?.totals?.plays;
  const rank = d ? d.top.findIndex((x) => x.key === t.key) : -1;
  const fr = t.plays ? (t.fails != null ? t.fails / t.plays : null) : null;
  return {
    plays: t.plays,
    ok: t.ok,
    fails: t.fails,
    failRate: fr,
    share: t.plays != null && total ? t.plays / total : null,
    rank: rank >= 0 ? rank + 1 : null,
    rankOf: d ? d.top.length : 0,
  };
}
