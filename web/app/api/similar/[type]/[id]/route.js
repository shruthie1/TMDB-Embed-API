import { similarTitles } from '../../../../../lib/catalog';
import { collectCatalog, createCatalogCache, catalogHeaders } from '../../../../../lib/catalogResult';

export const dynamic = 'force-dynamic';
const FRESH_MS = 6 * 3600e3;
const cache = createCatalogCache({ freshMs: FRESH_MS, max: 300 });

export async function GET(_req, { params }) {
  const { type, id } = params;
  if ((type !== 'movie' && type !== 'tv') || !/^\d+$/.test(id) || Number(id) <= 0) {
    return Response.json({ error: 'bad title identity' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  }
  const key = `${type}:${Number(id)}`;
  const hit = cache.get(key);
  if (hit && !hit.stale) return Response.json({ ...hit.value,
    fetchedAt: hit.fetchedAt, expiresAt: hit.expiresAt, cached: true }, {
    headers: catalogHeaders(hit.value.status, FRESH_MS / 1000, hit.expiresAt),
  });
  const result = await collectCatalog(() => similarTitles(type, id));
  const healthy = result.status === 'success' || result.status === 'empty';
  const now = Date.now();
  const fallback = !healthy && hit;
  const body = { titles: fallback ? hit.value.titles : result.value,
    status: fallback ? 'degraded' : result.status, stale: Boolean(fallback),
    fetchedAt: fallback ? hit.fetchedAt : result.fetchedAt,
    expiresAt: fallback ? hit.expiresAt : (healthy ? Math.min(now + FRESH_MS, result.expiresAt) : now) };
  if (healthy) cache.set(key, body, body.fetchedAt, body.expiresAt);
  return Response.json(body, { status: body.status === 'error' ? 503 : 200,
    headers: catalogHeaders(body.status, FRESH_MS / 1000, body.expiresAt) });
}
