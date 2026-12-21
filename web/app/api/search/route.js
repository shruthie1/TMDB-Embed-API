import { searchRanked } from '../../../lib/catalog';
import { collectCatalog, createCatalogCache, catalogHeaders } from '../../../lib/catalogResult';
import { TTL_SEC } from '../../../lib/ttl';
import { parseLangs } from '../../../lib/prefs';

export const dynamic = 'force-dynamic';
const cache = createCatalogCache({ freshMs: TTL_SEC.SEARCH * 1000, staleMs: 24 * 3600e3, max: 200 });

export async function GET(req) {
  const params = new URL(req.url).searchParams;
  const q = (params.get('q') || '').trim().toLowerCase().slice(0, 200);
  const langs = parseLangs(params.get('langs'));
  if (!q) return Response.json({ q, langs, titles: [], people: [], status: 'empty' });
  const key = `${q}|${langs.join(',')}`;
  const hit = cache.get(key);
  if (hit && !hit.stale) return Response.json({ q, langs, ...hit.value,
    fetchedAt: hit.fetchedAt, expiresAt: hit.expiresAt, cached: true }, {
    headers: catalogHeaders(hit.value.status, TTL_SEC.SEARCH, hit.expiresAt),
  });
  const result = await collectCatalog(() => searchRanked(q, { langs }));
  // collectCatalog counts titles only; a people-only answer is still an answer.
  if (result.value?.people?.length) {
    if (result.status === 'empty') result.status = 'success';
    if (result.status === 'error') result.status = 'degraded';
  }
  const healthy = result.status === 'success' || result.status === 'empty';
  const now = Date.now();
  const fallback = !healthy && hit;
  // `people` is additive: older clients (APK <= 1.2.90) read `titles` only.
  const body = { titles: fallback ? hit.value.titles : result.value.titles,
    people: fallback ? hit.value.people || [] : result.value.people,
    status: fallback ? 'degraded' : result.status,
    source: healthy ? 'tmdb+local-index' : 'available-catalog', stale: Boolean(fallback),
    fetchedAt: fallback ? hit.fetchedAt : result.fetchedAt,
    expiresAt: fallback ? hit.expiresAt : (healthy ? Math.min(now + TTL_SEC.SEARCH * 1000, result.expiresAt) : now) };
  if (healthy) cache.set(key, body, body.fetchedAt, body.expiresAt);
  return Response.json({ q, langs, ...body }, { status: body.status === 'error' ? 503 : 200,
    headers: catalogHeaders(body.status, TTL_SEC.SEARCH, body.expiresAt) });
}
