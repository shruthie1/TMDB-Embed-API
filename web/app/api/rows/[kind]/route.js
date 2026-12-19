import { buildHomeRow } from '../../../../lib/catalogRows';
import { collectCatalog, createCatalogCache, catalogHeaders } from '../../../../lib/catalogResult';
import { TTL_SEC } from '../../../../lib/ttl';
import { parseLangs } from '../../../../lib/prefs';

export const dynamic = 'force-dynamic';
const cache = createCatalogCache({ freshMs: TTL_SEC.DISCOVERY * 1000, max: 300 });

export async function GET(req, { params }) {
  const { kind } = params;
  const sp = new URL(req.url).searchParams;
  const langs = parseLangs(sp.get('langs'));
  const key = `${kind}|${langs.join(',')}`;
  const hit = cache.get(key);
  if (hit && !hit.stale) return Response.json({ kind, ...hit.value,
    fetchedAt: hit.fetchedAt, expiresAt: hit.expiresAt, cached: true }, {
    headers: catalogHeaders(hit.value.status, TTL_SEC.DISCOVERY, hit.expiresAt),
  });
  const result = await collectCatalog(() => buildHomeRow(kind, langs));
  if (result.value === null) return Response.json({ error: 'unknown row' }, { status: 404 });
  const healthy = result.status === 'success' || result.status === 'empty';
  const now = Date.now();
  // Prefer the complete last-good pool over a partial/empty outage response.
  const fallback = !healthy && hit;
  const titles = fallback ? hit.value.titles : result.value;
  const status = fallback ? 'degraded' : result.status;
  const body = { titles, status, source: 'tmdb', region: 'IN', stale: Boolean(fallback),
    fetchedAt: fallback ? hit.fetchedAt : result.fetchedAt,
    expiresAt: fallback ? hit.expiresAt : (healthy ? Math.min(now + TTL_SEC.DISCOVERY * 1000, result.expiresAt) : now) };
  if (healthy) cache.set(key, body, body.fetchedAt, body.expiresAt);
  return Response.json({ kind, ...body }, {
    status: status === 'error' ? 503 : 200,
    headers: catalogHeaders(status, TTL_SEC.DISCOVERY, body.expiresAt),
  });
}
