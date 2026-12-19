import { discover } from '../../../lib/catalog';
import { buildHomeRow } from '../../../lib/catalogRows';
import { collectCatalog, createCatalogCache, catalogHeaders } from '../../../lib/catalogResult';
import { parseLangs } from '../../../lib/prefs';

export const dynamic = 'force-dynamic';
const cache = createCatalogCache({ freshMs: 6 * 3600e3, max: 300 });

const nums = (v) => (v || '').split(',').filter(Boolean).map(Number).filter(n => !Number.isNaN(n));
const strs = (v) => (v || '').split(',').filter(Boolean);

export async function GET(req) {
  const q = new URL(req.url).searchParams;
  const page = Math.max(1, Math.min(500, Number(q.get('page')) || 1));
  const row = q.get('row');
  // See All uses the same candidate pool and filters as its source rail.
  // This deliberately exposes a bounded pool, not a different generic list.
  const keyParams = new URLSearchParams(q);
  if (row) keyParams.delete('page');
  keyParams.sort();
  const key = keyParams.toString();
  const hit = cache.get(key);
  let value, status, fetchedAt, expiresAt, stale = false;
  if (hit && !hit.stale) {
    ({ value, fetchedAt, expiresAt } = hit);
    status = value.status;
  } else {
    // A row may shorten its own life: top10 is 600 s ranked, 60 s without the
    // signal, like /api/rows (review M2). The cache entry and CDN follow expiresAt.
    const info = {};
    const result = await collectCatalog(() => row
      ? buildHomeRow(row, parseLangs(q.get('langs') || q.get('lang')), { limit: 60, info })
      : discover({
      type: q.get('type') === 'tv' ? 'tv' : 'movie',
      langs: strs(q.get('lang')),
      genres: nums(q.get('genre')),
      yearFrom: q.get('from') ? Number(q.get('from')) : undefined,
      yearTo: q.get('to') ? Number(q.get('to')) : undefined,
      minRating: q.get('min') ? Number(q.get('min')) : undefined,
      sort: q.get('sort') || 'popularity.desc',
      page,
    }));
    if (row && result.value === null) return Response.json({ error: 'unknown row' }, { status: 404 });
    status = result.status;
    const healthy = status === 'success' || status === 'empty';
    fetchedAt = result.fetchedAt;
    const ttlMs = (info.ttlSec || 6 * 3600) * 1000;
    expiresAt = healthy ? Math.min(Date.now() + ttlMs, result.expiresAt) : Date.now();
    value = { data: result.value, status };
    if (healthy) cache.set(key, value, fetchedAt, expiresAt);
    else if (hit) {
      ({ value, fetchedAt, expiresAt } = hit);
      status = 'degraded'; stale = true;
    }
  }
  const out = row ? { titles: value.data.slice((page - 1) * 20, page * 20), page,
    totalPages: Math.max(1, Math.ceil(value.data.length / 20)), totalResults: value.data.length,
    row, langs: parseLangs(q.get('langs') || q.get('lang')) } : value.data;
  return Response.json({ ...out, status, fetchedAt, expiresAt, stale }, {
    status: status === 'error' ? 503 : 200,
    headers: catalogHeaders(status, 21600, expiresAt),
  });
}
