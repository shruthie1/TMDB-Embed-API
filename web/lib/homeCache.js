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
export function cacheHomeRow(query, kind, titles, body = {}) {
  const fetchedAt = Number.isFinite(body.fetchedAt) ? Math.min(body.fetchedAt, Date.now()) : Date.now();
  const expiresAt = Math.min(Number.isFinite(body.expiresAt) ? body.expiresAt : fetchedAt + HOME_TTL_MS, fetchedAt + HOME_TTL_MS);
  patchHome(query, { data: { [kind]: titles.slice(0, 60) }, rowMeta: { [kind]: { fetchedAt, expiresAt } } });
}
export function clearHome() {
  store = null;
  try { localStorage.removeItem(KEY); } catch { /* unavailable storage */ }
}
