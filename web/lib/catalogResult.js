import { AsyncLocalStorage } from 'node:async_hooks';
import { BROWSER_MAX_AGE_S } from './edgeCache.js';

// Request-local accounting: concurrent searches/rails must never inherit a
// sibling request's outage. Legacy array-returning catalog functions stay intact.
const requests = new AsyncLocalStorage();
export const catalogFetchOptions = () => requests.getStore()
  ? { cache: 'no-store' } : { next: { revalidate: 21600 } };

export function noteCatalogRequest(ok, timing) {
  const state = requests.getStore();
  if (state) {
    state[ok ? 'succeeded' : 'failed']++;
    if (ok && timing) {
      state.fetchedAt = Math.min(state.fetchedAt, timing.fetchedAt);
      state.expiresAt = Math.min(state.expiresAt, timing.expiresAt);
    }
  }
}

// Keep healthy upstream JSON independently of assembled rails. Concurrent
// language/combined rails share detail lookups; failures never occupy the cache.
const upstream = new Map();
const pending = new Map();
const UPSTREAM_TTL = 6 * 3600e3;
// TMDB trending/day (the home hero) moves through the day, so it lives 10 min,
// the hero row's own life. Search 1 h; everything else 6 h.
const HERO_TRENDING_TTL = 600e3;
export function upstreamTtlMs(url) {
  const path = new URL(url).pathname;
  if (path.endsWith('/trending/all/day')) return HERO_TRENDING_TTL;
  return path.startsWith('/3/search/') ? 3600e3 : UPSTREAM_TTL;
}
export async function catalogJson(url, load) {
  if (!requests.getStore()) return load();
  const hit = upstream.get(url);
  if (hit && Date.now() < hit.expiresAt) {
    upstream.delete(url); upstream.set(url, hit);
    noteCatalogRequest(true, hit); return hit.data;
  }
  if (hit) upstream.delete(url);
  let task = pending.get(url);
  if (!task) {
    task = Promise.resolve().then(load).then(data => {
      if (data !== null) {
        const fetchedAt = Date.now();
        const ttl = upstreamTtlMs(url);
        upstream.set(url, { data, fetchedAt, expiresAt: fetchedAt + ttl });
        while (upstream.size > 600) upstream.delete(upstream.keys().next().value);
      }
      return data;
    }).finally(() => pending.delete(url));
    pending.set(url, task);
  }
  const data = await task;
  noteCatalogRequest(data !== null, upstream.get(url));
  return data;
}

// Limit each series detail fan-out while keeping output order deterministic.
export async function mapCatalogDetails(items, load, concurrency = 6) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      out[index] = await load(items[index]);
    }
  }));
  return out;
}

export async function collectCatalog(load) {
  return requests.run({ succeeded: 0, failed: 0, fetchedAt: Infinity, expiresAt: Infinity }, async () => {
    const value = await load();
    const { succeeded, failed, fetchedAt, expiresAt } = requests.getStore();
    const titles = Array.isArray(value) ? value : value?.titles || [];
    const status = failed ? (titles.length ? 'degraded' : 'error')
      : (titles.length ? 'success' : 'empty');
    return { value, status, fetchedAt: Number.isFinite(fetchedAt) ? fetchedAt : Date.now(),
      expiresAt: Number.isFinite(expiresAt) ? expiresAt : Date.now(), sources: { succeeded, failed } };
  });
}

// Independent age and size bounds. Failure never overwrites last-good data or
// renews its timestamp. This is a process cache, not durable cloud storage.
export function createCatalogCache({ freshMs, staleMs = 48 * 3600e3, max = 200 }) {
  const entries = new Map();
  return {
    get(key, now = Date.now()) {
      const entry = entries.get(key);
      if (!entry) return null;
      if (now >= entry.fetchedAt + staleMs) { entries.delete(key); return null; }
      entries.delete(key); entries.set(key, entry);
      return { ...entry, stale: now >= entry.expiresAt };
    },
    set(key, value, now = Date.now(), expiresAt = now + freshMs) {
      for (const [k, entry] of entries) {
        if (now >= entry.fetchedAt + staleMs) entries.delete(k);
      }
      entries.delete(key);
      entries.set(key, { value, fetchedAt: now, expiresAt });
      while (entries.size > max) entries.delete(entries.keys().next().value);
    },
  };
}

// max-age: Vercel strips s-maxage, so the browser needs its own (edgeCache.js BROWSER_MAX_AGE_S).
// `swr`: how long the edge may serve an expired answer while it refetches.
// One hour for the rows; the hero passes 60 s so it is never an hour behind.
// browserMaxAge 0 (home rows): Home dates a row from its HTTP Age, and a copy
// from the browser's own cache keeps its old Age, so it looked up to 5 min
// fresher than it was (Chrome 2026-12-25: planned 581 s, true 478 s). Home
// keeps its own copy (lib/homeCache), so the browser one adds nothing.
export const catalogHeaders = (status, maxAge, expiresAt, swr = 3600, browserMaxAge = BROWSER_MAX_AGE_S) => {
  if (status !== 'success' && status !== 'empty') return { 'Cache-Control': 'no-store' };
  const sMaxAge = Number.isFinite(expiresAt) ? Math.max(0, Math.min(maxAge, Math.floor((expiresAt - Date.now()) / 1000))) : maxAge;
  return { 'Cache-Control': `public, max-age=${Math.min(sMaxAge, browserMaxAge)}, s-maxage=${sMaxAge}, stale-while-revalidate=${swr}` };
};
