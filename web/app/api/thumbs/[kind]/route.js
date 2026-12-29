// /api/thumbs/vtt and /api/thumbs/sprite on the web's own host (switch
// WEB_OWN_STREAMS, next.config.mjs; recheck N7). With the switch off this route
// never runs: the rewrite to the VM answers first. With it on, a url a row of
// this host's answer named is served here (lib/web/ownHost.js createOwnThumbs);
// every other url goes to the VM, which serves the rows it answered with.
import path from 'node:path';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

/* global __non_webpack_require__ */
const nodeRequire = typeof __non_webpack_require__ === 'function' ? __non_webpack_require__ : null;
const KINDS = new Set(['vtt', 'sprite']);

function backend() {
  if (!nodeRequire) throw new Error('own thumbs need the Node.js runtime');
  return nodeRequire(path.join(process.cwd(), '..', 'lib', 'web', 'ownHost.js')).forWebHost();
}

async function forwardToVm(kind, search) {
  const origin = String(process.env.API_ORIGIN || 'http://localhost:8790').replace(/\/+$/, '');
  try {
    const r = await fetch(`${origin}/api/thumbs/${kind}${search}`, { cache: 'no-store', signal: AbortSignal.timeout(40000) });
    const out = new Headers();
    for (const k of ['content-type', 'cache-control', 'x-content-type-options']) if (r.headers.get(k)) out.set(k, r.headers.get(k));
    return new Response(await r.arrayBuffer(), { status: r.status, headers: out });
  } catch {
    return Response.json({ error: 'THUMBS_UPSTREAM' }, { status: 502, headers: { 'Cache-Control': 'no-store' } });
  }
}

export async function GET(request, { params }) {
  const kind = String(params.kind || '');
  if (!KINDS.has(kind)) return Response.json({ error: 'NOT_FOUND' }, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  const url = new URL(request.url);
  let r = null;
  try {
    r = await backend().thumbs(kind, url.searchParams.get('u') || '');
  } catch (e) {
    console.error(`[own-thumbs] backend failed, asking the VM: ${e && e.message}`);
  }
  if (!r) return forwardToVm(kind, url.search);
  return new Response(r.body, { status: r.status, headers: r.headers });
}
