import contract from './contracts/discovery.v1.json';
// Per-rail last-good snapshots. Local rows never renew remote freshness.
export const HOME_TTL_MS = 6 * 60 * 60 * 1000;
export const HOME_MAX_STALE_MS = 48 * 60 * 60 * 1000;
const KEY = 'chitram:home:v2';
let store = null;
const MAX_BYTES = 2 * 1024 * 1024;
function load() {
  if (store) return;
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw || raw.length > MAX_BYTES) return;
    const saved = JSON.parse(raw);
    if (saved?.version !== 2 || typeof saved.query !== 'string' || saved.query.length > 400) return;
    const data = {}, rowMeta = {};
    const now = Date.now();
    for (const [kind, meta] of Object.entries(saved.rowMeta || {}).slice(0, 64)) {
      if (!meta || !Number.isFinite(meta.fetchedAt) || !Number.isFinite(meta.expiresAt) ||
          meta.fetchedAt > now || now - meta.fetchedAt > HOME_MAX_STALE_MS || !Array.isArray(saved.data?.[kind])) continue;
      data[kind] = saved.data[kind].filter(t => t && typeof t.title === 'string' &&
        Number.isFinite(t.tmdbId) && (t.mediaType === 'movie' || t.mediaType === 'tv')).slice(0, 60);
      rowMeta[kind] = { fetchedAt: meta.fetchedAt, expiresAt: Math.min(meta.expiresAt, meta.fetchedAt + HOME_TTL_MS) };
    }
    store = { version: 2, query: saved.query, data, rowMeta, recs: [], rowErrors: {} };
  } catch { /* malformed or unavailable storage: fetch normally */ }
}
function persist() {
  try {
    const remote = Object.fromEntries(Object.entries(store.data).filter(([k]) => store.rowMeta[k]));
    const raw = JSON.stringify({ ...store, data: remote, recs: [], rowErrors: {} });
    if (raw.length <= MAX_BYTES) localStorage.setItem(KEY, raw);
    else localStorage.removeItem(KEY);
  } catch { /* memory cache still works */ }
}
export function readHome(query) {
  load();
  if (!store || store.query !== query) return null;
  const now = Date.now();
  const data = { ...store.data };
  const fresh = {};
  for (const [kind, meta] of Object.entries(store.rowMeta || {})) {
    if (now - meta.fetchedAt > HOME_MAX_STALE_MS) delete data[kind];
    else fresh[kind] = now < meta.expiresAt;
  }
  return { ...store, data, fresh };
}
export function writeHome(query, payload) {
  store = { version: 2, query, data: {}, recs: [], rowErrors: {}, rowMeta: {} };
  patchHome(query, payload);
}
export function patchHome(query, patch) {
  load();
  if (!store || store.query !== query) store = { version: 2, query, data: {}, recs: [], rowErrors: {}, rowMeta: {} };
  // Only an explicit successful remote response can set a row timestamp.
  if (patch.data) store.data = { ...store.data, ...patch.data };
  if (patch.rowErrors) store.rowErrors = { ...store.rowErrors, ...patch.rowErrors };
  if (patch.rowMeta) store.rowMeta = { ...store.rowMeta, ...patch.rowMeta };
  if (patch.recs) store.recs = patch.recs;
  persist();
}
const monoNow = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
// When each row is due again on this page's monotonic clock. Memory only:
// performance.now() restarts with every page.
const dueAt = new Map();
/**
 * Server times moved onto this device's clock. This user's TV once ran 17
 * days behind: clamping server times to the device clock made the hero
 * refresh every 6 h (behind), or dropped every row as 48 h old (ahead).
 * The row's age and remaining life come from the server alone (fetchedAt and
 * expiresAt against servedAt, its clock at send time), less the HTTP Age of
 * an edge copy, counted back from arrival. No device-to-server clock
 * comparison, so a wrong clock and an edge copy are never confused (Android
 * CatalogSnapshotStore.put). Bodies without servedAt (older servers) keep
 * the old clamp.
 */
export function deviceTimes(body = {}, now = Date.now(), ageMs = 0) {
  let fetchedAt, expiresAt;
  if (Number.isFinite(body.servedAt)) {
    const sent = now - Math.max(ageMs || 0, 0);
    fetchedAt = Math.min(sent - Math.max(Number.isFinite(body.fetchedAt) ? body.servedAt - body.fetchedAt : 0, 0), now);
    expiresAt = Number.isFinite(body.expiresAt) ? sent + (body.expiresAt - body.servedAt) : fetchedAt + HOME_TTL_MS;
  } else {
    fetchedAt = Number.isFinite(body.fetchedAt) ? Math.min(body.fetchedAt, now) : now;
    expiresAt = Number.isFinite(body.expiresAt) ? body.expiresAt : fetchedAt + HOME_TTL_MS;
  }
  return { fetchedAt, expiresAt: Math.min(expiresAt, fetchedAt + HOME_TTL_MS) };
}
/** ageMs: the answer's HTTP Age (fetchRow `age`, seconds, times 1000). */
export function cacheHomeRow(query, kind, titles, body = {}, { ageMs = 0, mono = monoNow() } = {}) {
  const now = Date.now();
  const { fetchedAt, expiresAt } = deviceTimes(body, now, ageMs);
  dueAt.set(`${query}|${kind}`, mono + (expiresAt - now));
  patchHome(query, { data: { [kind]: titles.slice(0, 60) }, rowMeta: { [kind]: { fetchedAt, expiresAt } } });
}
/** Monotonic due time of a row this page fetched, else undefined. */
export function homeRowDue(query, kind) { return dueAt.get(`${query}|${kind}`); }
export function clearHome() {
  store = null;
  dueAt.clear();
  try { localStorage.removeItem(KEY); } catch { /* unavailable storage */ }
}

/** The hero row's refresh floor (contract hero.minRefreshSec). */
export const HERO_MIN_REFRESH_MS = contract.hero.minRefreshSec * 1000;

/**
 * How long an open Home waits before it asks for the hero again: until the
 * stored hero expires, never sooner than the floor (an edge copy can arrive
 * already expired; asking again at once would loop), the floor when unknown.
 * A hero this page fetched counts from the fetch on the monotonic clock
 * (due), so a clock corrected while the page is open does not move it.
 */
export function heroRefreshDelay(meta, now = Date.now(), due = undefined, mono = monoNow()) {
  const left = Number.isFinite(due) ? due - mono
    : meta && Number.isFinite(meta.expiresAt) ? meta.expiresAt - now : 0;
  return Math.max(left, HERO_MIN_REFRESH_MS);
}
