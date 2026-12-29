// /api/streams on the web's own host (switch WEB_OWN_STREAMS, next.config.mjs).
// With the switch off this route never runs: the rewrite to the VM answers
// first. With it on, the repo root's lib/web/ownStreams.js runs the own servers
// in process and asks the VM for the rest and as fallback.
//
// The root engine is loaded at run time with Node's own require, not bundled:
// bundling it moved __dirname and broke its file reads (spike build B3).
import path from 'node:path';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

/* global __non_webpack_require__ */
const nodeRequire = typeof __non_webpack_require__ === 'function' ? __non_webpack_require__ : null;

function backend() {
  if (!nodeRequire) throw new Error('own streams backend needs the Node.js runtime');
  return nodeRequire(path.join(process.cwd(), '..', 'lib', 'web', 'ownHost.js')).forWebHost();
}

// Per-IP limit (lib/runtime/rateLimit.js, as the VM's proxy routes): each own
// call runs the engine. Per instance only (serverless memory).
// WEB_OWN_STREAMS_RATE_LIMIT_PER_MIN, default 120, 0 off.
let ipLimit = null;
function overLimit(headers) {
  if (!nodeRequire) return null;
  if (!ipLimit) {
    const v = process.env.WEB_OWN_STREAMS_RATE_LIMIT_PER_MIN;
    try {
      ipLimit = nodeRequire(path.join(process.cwd(), '..', 'lib', 'web', 'ownStreams.js'))
        .createIpLimit({ max: v === undefined || v === '' ? 120 : Number(v) || 0 });
    } catch (e) {
      // The own backend cannot load either: GET hands the call to the VM below.
      console.error(`[own-streams] per-IP limit not loaded: ${e && e.message}`);
      return null;
    }
  }
  return ipLimit(headers);
}

// The only two streams routes (same rule as lib/web/ownStreams.js
// streamsRoute; parity test in web/test/ownStreamsSwitch.test.js). Next decodes
// each segment, so `..%2F` arrives as `../`: nothing else may build a VM url.
function streamsPathOk(segments) {
  const s = Array.isArray(segments) ? segments.map(String) : [];
  const type = /^(movie|series)$/;
  const id = /^\d{1,12}$/;
  if (s.length === 2) return type.test(s[0]) && id.test(s[1]);
  return s.length === 3 && /^[a-z0-9]{2,30}$/i.test(s[0]) && type.test(s[1]) && id.test(s[2]);
}

async function forwardToVm(segments, search) {
  const origin = String(process.env.API_ORIGIN || 'http://localhost:8790').replace(/\/+$/, '');
  try {
    const r = await fetch(`${origin}/api/streams/${segments.map(encodeURIComponent).join('/')}${search}`,
      { cache: 'no-store', signal: AbortSignal.timeout(50000) });
    return new Response(await r.text(), { status: r.status, headers: {
      'Content-Type': r.headers.get('content-type') || 'application/json; charset=utf-8',
      'Cache-Control': r.headers.get('cache-control') || 'no-store' } });
  } catch {
    return Response.json({ success: false, error: 'STREAMS_UNAVAILABLE' }, { status: 502, headers: { 'Cache-Control': 'no-store' } });
  }
}

export async function GET(request, { params }) {
  const url = new URL(request.url);
  if (!streamsPathOk(params.path)) {
    return Response.json({ success: false, error: 'INVALID_STREAMS_PATH' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  }
  const headers = Object.fromEntries(request.headers);
  const limited = overLimit(headers);
  if (limited) return Response.json(limited.body, { status: limited.status, headers: limited.headers });
  const host = headers['x-forwarded-host'] || headers.host || url.host;
  const protocol = String(headers['x-forwarded-proto'] || url.protocol.replace(/:$/, '')).split(',')[0].trim();
  let r;
  try {
    r = await backend().handle({
      segments: params.path,
      query: Object.fromEntries(url.searchParams),
      search: url.search,
      host, protocol, headers,
    });
  } catch (e) {
    // The own backend could not load or run: the VM answers, as with the switch off.
    console.error(`[own-streams] backend failed, asking the VM: ${e && e.message}`);
    return forwardToVm(params.path, url.search);
  }
  const out = new Headers({ 'Content-Type': 'application/json; charset=utf-8' });
  for (const [k, v] of Object.entries(r.headers || {})) out.set(k, v);
  if (!out.has('cache-control')) out.set('Cache-Control', 'no-store');
  return new Response(r.text != null ? r.text : JSON.stringify(r.body), { status: r.status, headers: out });
}
