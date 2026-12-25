import { buildHomeRow, TOP10_TTL_SEC, HERO_TTL_SEC } from '../../../../lib/catalogRows';
import { collectCatalog, createCatalogCache, catalogHeaders } from '../../../../lib/catalogResult';
import { TTL_SEC } from '../../../../lib/ttl';
import { parseLangs } from '../../../../lib/prefs';

export const dynamic = 'force-dynamic';
const cache = createCatalogCache({ freshMs: TTL_SEC.DISCOVERY * 1000, max: 300 });
// top10 is re-ranked by the API's play signal, rebuilt every 10 minutes; 60 s
// when built without the signal (buildHomeRow info.ttlSec). The TMDB pages
// stay cached 6 h upstream, so a rebuild costs no TMDB call.
// hero (TMDB trending today) lives 10 min too, and the edge may serve it only
// 60 s past that while it refetches (rows: 1 h), so it is never long behind.
const ttlOf = (kind) => (kind === 'top10' ? TOP10_TTL_SEC : kind === 'hero' ? HERO_TTL_SEC : TTL_SEC.DISCOVERY);
const swrOf = (kind) => (kind === 'hero' ? 60 : 3600);

export async function GET(req, { params }) {
  const { kind } = params;
  let ttl = ttlOf(kind);
  const sp = new URL(req.url).searchParams;
  const langs = parseLangs(sp.get('langs'));
  const key = `${kind}|${langs.join(',')}`;
  const hit = cache.get(key);
  if (hit && !hit.stale) return Response.json({ kind, ...hit.value,
    fetchedAt: hit.fetchedAt, expiresAt: hit.expiresAt, servedAt: Date.now(), cached: true }, {
    headers: catalogHeaders(hit.value.status, ttl, hit.expiresAt, swrOf(kind), 0),
  });
  const info = {};
  const result = await collectCatalog(() => buildHomeRow(kind, langs, { info }));
  if (info.ttlSec) ttl = Math.min(ttl, info.ttlSec);
  if (result.value === null) return Response.json({ error: 'unknown row' }, { status: 404 });
  const healthy = result.status === 'success' || result.status === 'empty';
  const now = Date.now();
  // Prefer the complete last-good pool over a partial/empty outage response.
  const fallback = !healthy && hit;
  const titles = fallback ? hit.value.titles : result.value;
  const status = fallback ? 'degraded' : result.status;
  const body = { titles, status, source: 'tmdb', region: 'IN', stale: Boolean(fallback),
    fetchedAt: fallback ? hit.fetchedAt : result.fetchedAt,
    expiresAt: fallback ? hit.expiresAt : (healthy ? Math.min(now + ttl * 1000, result.expiresAt) : now) };
  if (healthy) cache.set(key, body, body.fetchedAt, body.expiresAt);
  // servedAt: this server's clock now, so a client with a wrong clock can
  // move fetchedAt/expiresAt onto its own (lib/homeCache deviceTimes).
  return Response.json({ kind, ...body, servedAt: now }, {
    status: status === 'error' ? 503 : 200,
    headers: catalogHeaders(status, ttl, body.expiresAt, swrOf(kind), 0),
  });
}
