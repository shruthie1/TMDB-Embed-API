'use strict';

// The web host binding: loads the engine for the Next.js route
// (web/app/api/streams/[...path]/route.js) and wires it into createOwnStreams.
// Split out of ownStreams.js so the engine loading and the admin config live
// apart from the merge logic.
//
// The engine is lib/pipeline/engineCore.js, the same module apiServer.js
// mounts (review F5): no process.exit override, no console patch, no Express
// app, no timer on load. The admin's on/off, order, favourites and addresses
// come from the served config (lib/web/hostConfig.js, review F4), refreshed
// before each call within a short cache.

const { ownServerIds, vmGapIds, webHostCapabilities, createVmFetch, createOwnStreams, OWN_HEAD_START_MS, settingMs } = require('./ownStreams');

let hostBackend = null;

// ---- seek-bar thumbnails (recheck N7) ------------------------------------
// The VM's /api/thumbs serves only urls its own answers named, so it refuses
// the thumbnails of rows this host found. This host serves them for the rows
// it answered with (lib/media/seekThumbs.js: same allow-list, limits and
// content checks), fetching through the private-address guard of the proxy
// routes (lib/net/addressGuard.js). With SEGMENT_WAIT_KEY set, each url this
// host names carries a signature in its fragment (`#cts=<facts>.<sig>`, HMAC
// with a key derived from the setting, label thumbs/v1), so any instance serves
// it: the browser sends the whole string as `u`. Without the setting, memory
// only. An unsigned url this instance did not name goes to the VM
// (web/app/api/thumbs route).

const thumbError = (code, message) => Object.assign(new Error(message || code), { code });

/** seekThumbs' fetch contract over node-fetch with the guarded agent. A refused address is THUMBS_HOST. */
async function guardedThumbFetch(url, { headers = {}, maxBytes, timeoutMs }) {
  const https = require('node:https');
  const fetch = require('node-fetch');
  const guard = require('../net/addressGuard');
  const agent = guard.guardedAgent(https.Agent, { keepAlive: false });
  try {
    const res = await fetch(url, { agent, redirect: 'manual', headers, signal: AbortSignal.timeout(timeoutMs), size: maxBytes });
    if (Number(res.headers.get('content-length')) > maxBytes) throw thumbError('THUMBS_TOO_LARGE');
    return { status: res.status, body: await res.buffer(), location: res.headers.get('location') };
  } catch (e) {
    if (e.code && String(e.code).startsWith('THUMBS_')) throw e;
    if (guard.isRefusal(e) || (e.code === guard.CODE)) throw thumbError('THUMBS_HOST', 'Non-public thumbnails address');
    if (e.type === 'max-size') throw thumbError('THUMBS_TOO_LARGE');
    if (e.name === 'AbortError' || e.name === 'TimeoutError' || e.type === 'aborted') throw thumbError('THUMBS_TIMEOUT');
    throw thumbError('THUMBS_UPSTREAM', e.message);
  } finally { agent.destroy(); }
}

/**
 * remember(answer)  the rows of a streams answer ({ body } or { text })
 * serve(kind, u)    { status, headers, body: Buffer } for a url this host named, else null (ask the VM)
 */
function createOwnThumbs({ fetchImpl = guardedThumbFetch, key = require('../routing/segmentWait').settingKeyFor('thumbs/v1') } = {}) {
  const crypto = require('node:crypto');
  const seek = require('../media/seekThumbs');
  const thumbs = seek.createSeekThumbs({ fetchImpl });
  const handlers = {};
  thumbs.register({ get: (route, fn) => { handlers[route.split('/').pop()] = fn; } });
  const SIG_RE = /#cts=([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/;
  const sigOf = (kind, url, facts) => crypto.createHmac('sha256', key).update(`${kind}|${url}|${facts}`).digest('base64url');
  /** url + `#cts=..`: kind, url, the row's headers and its sprite url, under the signature. */
  function signed(kind, url, headers, sprite = null) {
    const facts = Buffer.from(JSON.stringify({ h: headers, s: sprite })).toString('base64url');
    return `${url}#cts=${facts}.${sigOf(kind, url, facts)}`;
  }
  /** { url, headers, sprite } of a signed `u` for this kind, else null. */
  function opened(kind, u) {
    const m = key && SIG_RE.exec(String(u || ''));
    const url = m && seek.publicHttpsUrl(String(u).slice(0, m.index));
    if (!url) return null;
    const want = Buffer.from(sigOf(kind, url, m[1]));
    const got = Buffer.from(m[2]);
    if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
    try {
      const { h, s } = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8'));
      return { url, headers: h && typeof h === 'object' ? h : {}, sprite: typeof s === 'string' ? s : null };
    } catch { return null; }
  }
  function signRow(row) {
    const t = seek.sanitize(row && row.thumbnails);
    if (!t) return row;
    return { ...row, thumbnails: { ...t, vtt: signed('vtt', t.vtt, t.headers, t.sprite || null),
      ...(t.sprite ? { sprite: signed('sprite', t.sprite, t.headers) } : {}) } };
  }
  /** Remembers the rows of an answer; with a key, returns it with each thumbnail url signed. */
  function remember(answer) {
    let body = answer && answer.body;
    if (!body && answer && typeof answer.text === 'string') { try { body = JSON.parse(answer.text); } catch { body = null; } }
    if (!body || !Array.isArray(body.streams)) return answer;
    thumbs.remember(body.streams);
    // A text answer is passed on as it came: its rows are the VM's, which the VM serves.
    if (!key || answer.text != null || !answer.body) return answer;
    return { ...answer, body: { ...answer.body, streams: answer.body.streams.map(signRow) } };
  }
  async function serve(kind, u) {
    const handler = Object.prototype.hasOwnProperty.call(handlers, kind) ? handlers[kind] : null;
    if (!handler) return null;
    const open = opened(kind, u);
    if (open) {
      // Signed by an instance of this host: allowed here as that row named it (its sprite's host included).
      thumbs.remember([{ thumbnails: kind === 'vtt' ? { vtt: open.url, ...(open.sprite ? { sprite: open.sprite } : {}), headers: open.headers }
        : { vtt: open.url, sprite: open.url, headers: open.headers } }]);
      u = open.url;
    }
    const out = { status: 200, headers: {}, body: Buffer.alloc(0) };
    const res = {
      set(k, v) { if (typeof k === 'object') Object.assign(out.headers, k); else out.headers[k] = v; return res; },
      status(n) { out.status = n; return res; },
      json(o) { out.headers['Content-Type'] = 'application/json; charset=utf-8'; out.body = Buffer.from(JSON.stringify(o)); out.json = o; return res; },
      send(b) { out.body = Buffer.isBuffer(b) ? b : Buffer.from(String(b)); return res; },
    };
    await handler({ query: { u: String(u || '') } }, res);
    if (out.status === 403 && out.json && out.json.error === 'THUMBS_NOT_ALLOWED') return null;
    delete out.json;
    // Each sprite the served VTT names gets a signature too, so another instance serves it.
    if (open && kind === 'vtt' && out.status === 200) {
      out.body = Buffer.from(out.body.toString('utf8').replace(/^(\/api\/thumbs\/sprite\?u=)([^#\s]+)/gm,
        (all, head, enc) => `${head}${encodeURIComponent(signed('sprite', decodeURIComponent(enc), open.headers))}`), 'utf8');
    }
    return out;
  }
  return { remember, serve };
}

/** The backend for the Next.js route: the engine in process, the VM at API_ORIGIN. */
function forWebHost({ apiOrigin = process.env.API_ORIGIN, hostConfig = null } = {}) {
  if (hostBackend) return hostBackend;
  const loadT0 = Date.now();
  // Segment limits are signed with SEGMENT_WAIT_KEY only: this host holds no session secret (recheck N1).
  require('../routing/segmentWait').useSettingKeyOnly();
  // Tag work on this host follows the web host's profile (a local run too), so
  // file tags are read inside the call, never after the answer (lib/media/tagHost.js).
  require('../media/tagHost').useCapabilities(webHostCapabilities());
  const { streamsRoutes: routes } = require('../pipeline/engineCore');
  const { callRoute } = require('../pipeline/callRoute');
  // The build snapshot (web/next.config.mjs SNAPSHOT_REL): the route runs with web/ as its cwd.
  const config = hostConfig || require('./hostConfig').createHostConfig({ origin: apiOrigin,
    snapshotFile: require('path').join(process.cwd(), '.next-own', 'served-config.json') });
  const inner = createOwnStreams({
    // headStartMs > 0: the engine's per-call early answer, no floor (the head start is the wait).
    runOwnAggregate: ({ params, query, host, protocol, only, headStartMs, onRows }) => callRoute(routes.aggregate, { params, query, host, protocol },
      { only, ...(headStartMs > 0 ? { earlyAnswer: { budgetMs: headStartMs, floorMs: 0, onRows } } : {}) }),
    runOwnProvider: ({ params, query, host, protocol }) => callRoute(routes.provider, { params, query, host, protocol }),
    fetchVm: createVmFetch({ origin: apiOrigin }),
    // Read after config.refresh(): the records carry the served on/off and surfaces.
    ownIds: () => ownServerIds(),
    gapIds: () => vmGapIds(),
    // The engine's ranking, with the served admin order, favourites and weights.
    sort: routes.sortStreamsCanonically,
    ownTimeoutMs: Number(process.env.WEB_OWN_STREAMS_TIMEOUT_MS) || 25000,
    // WEB_OWN_HEAD_START_MS: the own side's head start on a first list (ownStreams OWN_HEAD_START_MS).
    headStartMs: settingMs(process.env.WEB_OWN_HEAD_START_MS, OWN_HEAD_START_MS),
  });
  const thumbs = createOwnThumbs();
  // Where a call's time goes (fix3-own timing): engine load (once per instance), config read, the run.
  let loadMs = Date.now() - loadT0;
  hostBackend = {
    async handle(args) {
      const t0 = Date.now();
      await config.refresh();
      const configMs = Date.now() - t0;
      const r = await inner.handle(args);
      const runMs = Date.now() - t0 - configMs;
      console.log(`[own-streams] timing path=${(args.segments || []).join('/')} load=${loadMs}ms config=${configMs}ms run=${runMs}ms`
        + ` ${(r && r.headers && r.headers['x-own-streams']) || ''}`);
      loadMs = 0;
      return thumbs.remember(r);
    },
    thumbs: (kind, u) => thumbs.serve(kind, u),
    hostConfig: config,
  };
  return hostBackend;
}

module.exports = { forWebHost, createOwnThumbs };
