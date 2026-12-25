'use client';

/**
 * Title logo per title, kept on the device (APK twin: data/LogoBook.kt).
 *
 * Rows and the fast title record carry no logo; only /full has it. Without a
 * note on the device every open showed the title text until /full answered,
 * then swapped to the logo (user 2026-12-25: "initially showing some English
 * text and then moving to title icon"). Each /full answer is noted here, so a
 * title opened before draws its logo in the first painted hero.
 *
 * Entry: [path or '' (title has no logo), width/height ratio or 0, last use ms].
 * Bounded: MAX entries, least recently used dropped first (about 70 bytes
 * each, so under 40 KB of localStorage). A note older than STALE_MS is still
 * used, and the caller refreshes it from /full.
 *
 * Client only. The server never reads it, so nothing here can differ between
 * the server HTML and the first client render: callers read it only for data
 * the client fetched (rows, a record, a seed from a click).
 */
export const KEY = 'chitram.logos.v1'; // storage slot name, not a secret. gitleaks:allow
export const MAX = 500;
export const STALE_MS = 7 * 24 * 60 * 60 * 1000;
/** First open: the logo box stays quiet this long before the text shows. */
export const HOLD_MS = 800;

let book = null;
let saveTimer = null;
const holds = new Map();

const k = (type, id) => `${type}/${Number(id)}`;

function load() {
  if (book) return book;
  book = new Map();
  try {
    const raw = JSON.parse(window.localStorage.getItem(KEY) || '{}');
    for (const [key, v] of Object.entries(raw)) {
      if (Array.isArray(v) && typeof v[0] === 'string') book.set(key, [v[0], Number(v[1]) || 0, Number(v[2]) || 0]);
    }
  } catch { /* private mode or bad JSON: start empty */ }
  return book;
}

function trim() {
  if (book.size <= MAX) return;
  const old = [...book.entries()].sort((a, b) => a[1][2] - b[1][2]);
  for (let i = 0; i < old.length - MAX; i++) book.delete(old[i][0]);
}

function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try { window.localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(book))); } catch { /* quota: memory copy still works */ }
  }, 250);
}

function ok(type, id) {
  return typeof window !== 'undefined' && (type === 'movie' || type === 'tv') && Number(id) > 0;
}

/**
 * What the device knows: undefined (never seen), null (no logo), or
 * { path, ratio, stale }.
 */
export function knownLogo(type, id) {
  if (!ok(type, id)) return undefined;
  const e = load().get(k(type, id));
  if (!e) return undefined;
  if (!e[0]) return null;
  return { path: e[0], ratio: e[1], stale: Date.now() - e[2] > STALE_MS };
}

/** The path alone: undefined, null or the path. */
export function knownLogoPath(type, id) {
  const e = knownLogo(type, id);
  return e ? e.path : e;
}

/** Note a /full answer. `logo` null or '' means the title has none. */
export function rememberLogo(type, id, logo) {
  if (!ok(type, id) || logo === undefined) return;
  const m = load();
  const key = k(type, id);
  const prev = m.get(key);
  const path = typeof logo === 'string' ? logo : '';
  m.delete(key);
  m.set(key, [path, prev && prev[0] === path ? prev[1] : 0, Date.now()]);
  trim();
  save();
}

/** Note the decoded logo's shape (natural width / height). */
export function rememberLogoSize(type, id, path, w, h) {
  if (!ok(type, id) || !path || !(w > 0) || !(h > 0)) return;
  const m = load();
  const key = k(type, id);
  const prev = m.get(key);
  if (prev && prev[0] !== path) return;
  const ratio = Math.round((w / h) * 1000) / 1000;
  if (prev && prev[1] === ratio) return;
  m.set(key, [path, ratio, prev ? prev[2] : Date.now()]);
  save();
}

/**
 * Ms left in the quiet hold for a title whose logo is not known yet. The clock
 * starts at the first ask and is shared by the route skeleton and the page, so
 * the swap between them does not restart it.
 */
export function holdLeft(type, id, now = Date.now()) {
  if (!ok(type, id)) return 0;
  const key = k(type, id);
  if (!holds.has(key)) {
    holds.set(key, now);
    if (holds.size > 50) holds.delete(holds.keys().next().value);
  }
  return Math.max(0, HOLD_MS - (now - holds.get(key)));
}

/** Tests only. */
export function resetLogoBook() {
  book = null;
  holds.clear();
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
}

/** Tests only: write now. */
export function flushLogoBook() {
  if (!book) return;
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  try { window.localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(book))); } catch { /* none */ }
}
