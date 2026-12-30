'use strict';
// The web's own streams backend (switch WEB_OWN_STREAMS, web/next.config.mjs).
// The Next.js route web/app/api/streams/[...path]/route.js calls handle().
//
// Own servers run in this process through the same aggregate the VM runs
// (lib/pipeline/streamsRoutes.js). The VM stays the source for every other
// server, and the fallback for an own server. The merge is per server:
//   - a server's own rows are used when every row has a play route here (see
//     playRouteOf) and its tags were read; the VM's rows for it are added when
//     they carry a service, language, quality, subtitle, header or file the
//     own rows lack (mergeServer,
//     never a loss, CLAUDE.md rule 1);
//   - else that server's rows come from the VM (own error, timeout, no rows);
//   - the own run throws or times out: the VM answer passes through unchanged;
//   - the VM is unreachable: the own rows that play are still listed.
// VM rows keep the VM's order; own rows are put among them by the supplied
// sort (insertOwnRows).
//
// Timing (one budget, TOTAL_BUDGET_MS, under the route's maxDuration): the VM
// is asked at once while a gap exists, else at vmStartMs when the own run has
// not answered. A partial own answer (the request budget) goes out at once,
// as the VM's does; the client's full=1 follow-up collects the late servers,
// and `ownSettled` keeps it from running the finished ones again. A VM answer
// with rows that lands before the own run goes out at once, partial (own=late),
// and the full=1 follow-up brings the own rows; an empty one waits for the own run.
//
// FINDING and PLAYING are separate. A server is own when this host finds its
// rows and tags with nothing lost (ownServerIds). How each own row plays is
// set per row (playRouteOf): direct, direct with referrerPolicy origin, or the
// VM proxy. A proxied row's url is `<this host>/m3u8-proxy?url=..&headers=..`
// (proxy/proxyServer.js processStreamsForProxy): web/next.config.mjs rewrites
// /m3u8-proxy and /ts-proxy to the VM, and the VM proxy reads url and headers
// from the query, so the VM proxy plays it. That proxy is the remaining VM
// dependency, marked on the row (`playRoute`, `vmProxy`).
//
// Which servers are own is a rule on the record, never a name (ownServerIds).

const DIRECT = 'direct';
// Our own media routes whose url holds every input (lib/media/mmDash.js: the signed source address rides in
// the query), so the VM serves a url this host built. web/next.config.mjs rewrites each to the VM when the
// switch is on (parity test in test/webOwnStreams.test.js).
const STATELESS_OWN_PATHS = Object.freeze(['/mm/hls/']);
const PROXY_PATH_RE = /\/(m3u8-proxy|ts-proxy)$/;

/** The whole call, own run and VM included, ends inside this (route maxDuration is 60 s). */
const TOTAL_BUDGET_MS = 50000;

/**
 * The own side's head start on a first list (R3: our server is only the fallback). The own run hands
 * over the rows settled by then (the engine's per-call early answer, lib/pipeline/streamsRoutes.js
 * `earlyAnswer`), sooner once a preferred-language row has settled. Measured per single server on the
 * test copy (2026-12-30): showsst 0.9 s, vidrift 1.3, vidout 1.8, hubcloud 2.2, atlantic 2.7,
 * cineverse 3.7, multimovies 4.9. Setting: WEB_OWN_HEAD_START_MS (lib/web/ownHost.js).
 */
const OWN_HEAD_START_MS = 2000;
/** After the head start, how long the engine's wrap-up (same-name check, ranking) may take before the VM's rows go out. */
const OWN_HANDOVER_MS = 1000;

// The web host is serverless (Vercel): nothing held in memory between calls,
// no background work after the answer, no child process. A local run of the
// web host (next dev) uses the same profile, so it finds what Vercel finds.
const SERVERLESS = Object.freeze({
  persistentMemory: false, backgroundTimers: false, persistentFilesystem: false, childProcesses: false, longRunningRequests: false,
});

function webHostCapabilities() {
  const env = require('../runtime/environment');
  return env.isServerless ? env.capabilities : SERVERLESS;
}

// ---- the streams route shapes ---------------------------------------------

// The only two paths the VM serves under /api/streams (apiServer.js routes):
// /:type/:tmdbId and /:provider/:type/:tmdbId. Same checks as the VM's
// (lib/pipeline/request.js validType, validTmdbId; record id, providers/schema.js).
const TYPE_RE = /^(movie|series)$/;
const TMDB_ID_RE = /^\d{1,12}$/;
const RECORD_ID_RE = /^[a-z0-9]{2,30}$/i;
const VM_PATH_RE = /^\/api\/streams\/(?:[a-z0-9]{2,30}\/)?(?:movie|series)\/\d{1,12}(?:\?[^#]*)?$/i;

/** The decoded path segments after /api/streams/ as a route, or null when they are no streams route. */
function streamsRoute(segments) {
  const s = Array.isArray(segments) ? segments.map(String) : [];
  if (s.length === 2 && TYPE_RE.test(s[0]) && TMDB_ID_RE.test(s[1])) return { type: s[0], tmdbId: s[1] };
  if (s.length === 3 && RECORD_ID_RE.test(s[0]) && TYPE_RE.test(s[1]) && TMDB_ID_RE.test(s[2])) return { provider: s[0], type: s[1], tmdbId: s[2] };
  return null;
}

// ---- the own-server rule -------------------------------------------------

// The record's surface rule: the web shows it and the server resolves it.
const surfaceOnWeb = (r) => Boolean(r && r.surfaces && r.surfaces.web === true && r.surfaces.server !== false && r.resolveOn !== 'device');
/** A live, on record the web shows. */
const servedOnWeb = (r) => Boolean(r && r.state === 'on' && surfaceOnWeb(r));

/**
 * Why this host cannot FIND a record's rows, or null when it can. Finding only:
 * a record is own when its rows and audio tags are complete on this host
 * (CLAUDE.md rule 1, jsonSourceTagPlan.lostOnHost). How its rows play is not
 * part of the rule (playRouteOf).
 */
function notOwnBecause(record, capabilities = webHostCapabilities()) {
  if (!record || typeof record !== 'object') return 'no record';
  if (record.type !== 'json-source') return 'not an engine record';
  if (!surfaceOnWeb(record)) return 'not served on web';
  // A private config field (source.privateFields, a signing key for one) lives
  // on the VM only (lib/providers/privateConfig.js reads it from a file there).
  // This host does not hold it, so it cannot make the request: a gap.
  if (record.source && Array.isArray(record.source.privateFields) && record.source.privateFields.length) return 'private field';
  // Changed on our server in fields it never serves (a record with secrets,
  // lib/providers/clientDoc.js recordChanges): the shipped copy here is stale.
  if (require('./hostConfig').changedOnServer(record.id)) return 'changed on our server';
  return require('../../providers/types/jsonSourceTagPlan').lostOnHost(record, capabilities);
}

/** Ids of the live, on records this host finds itself. */
function ownServerIds(records, capabilities) {
  const list = records || require('../providers/records').all();
  return new Set(list.filter((r) => servedOnWeb(r) && !notOwnBecause(r, capabilities)).map((r) => String(r.id).toLowerCase()));
}

/**
 * The gaps: on servers the web serves that this host cannot find without a
 * loss. While any exists the VM is asked in parallel on every aggregate; with
 * none, the VM is asked when the own run fails, finds nothing, errs for a
 * server, or has not answered by vmStartMs.
 */
function vmGapIds(records, capabilities) {
  const list = records || require('../providers/records').all();
  return new Set(list.filter((r) => servedOnWeb(r) && notOwnBecause(r, capabilities)).map((r) => String(r.id).toLowerCase()));
}

// ---- rows -----------------------------------------------------------------

const providerOf = (row) => String((row && row.provider) || '').toLowerCase();

// The web's own HLS test (web/lib/backend.js isHls; parity test in
// web/test/ownStreamsSwitch.test.js): the stated container, else the url
// (proxy wrapper included). Anything else plays in <video src>.
function isHls(row) {
  const c = String(row.container || '').toLowerCase();
  if (c) return c === 'hls';
  const u = String(row.url || '');
  return /\.m3u8(\?|$)/i.test(u) || /m3u8-proxy|[?&]url=[^&]*m3u8/i.test(u);
}

function pathOf(url) {
  try { return new URL(url).pathname; } catch { return ''; }
}

/**
 * How a browser row from this host plays (after routeStreams), or null when
 * its url needs this host's memory (a /hybrid, /castle-demux or /pts-rebase
 * url built here: the web host rewrites those paths to the VM, which never
 * saw the job). Mirrors web/lib/backend.js toSource and
 * web/lib/player/directRoute.js streamFromRow, planPlayUrl and clientRoute
 * (parity test in web/test/ownStreamsSwitch.test.js):
 *   { playRoute: 'direct',        vmProxy: 'none' }       direct, no Referer needed
 *   { playRoute: 'direct-origin', vmProxy: 'native-hls' } direct with fetch referrerPolicy
 *       'origin'; Safari native HLS or no FetchLoader plays the proxy url (clientRoute)
 *   { playRoute: 'vm-proxy',      vmProxy: 'always' }     the proxy url, played by the VM proxy
 * A Referer-needing direct file (not HLS) plays its proxy url too (planPlayUrl).
 * A hybrid row never plays its direct url (streamFromRow).
 */
function playRouteOf(row, ownBase) {
  if (!row || typeof row.url !== 'string') return null;
  const viaProxy = PROXY_PATH_RE.test(pathOf(row.url));
  if (!row.hybrid && row.route && typeof row.route === 'object' && row.route.web === DIRECT && typeof row.directUrl === 'string' && row.directUrl) {
    if (row.route.webReferrer !== 'origin') return { playRoute: 'direct', vmProxy: 'none' };
    if (!viaProxy) return null;
    return isHls(row) ? { playRoute: 'direct-origin', vmProxy: 'native-hls' } : { playRoute: 'vm-proxy', vmProxy: 'always' };
  }
  if (viaProxy) return { playRoute: 'vm-proxy', vmProxy: 'always' };
  if (ownBase && row.url.startsWith(ownBase)) {
    // A route that carries its whole state in the url (STATELESS_OWN_PATHS) plays from the VM through the
    // switch-on rewrite of the same path (web/next.config.mjs); any other url built here needs this host's memory.
    return STATELESS_OWN_PATHS.some((p) => pathOf(row.url).startsWith(p)) ? { playRoute: 'vm-route', vmProxy: 'always' } : null;
  }
  return { playRoute: 'direct', vmProxy: 'none' };
}

/** The row with its play route written on it (playRouteOf must not be null). */
function markPlay(row, ownBase) {
  return { ...row, ...playRouteOf(row, ownBase) };
}

/** The rows that play from here, each marked with its play route. */
function playable(rows, ownBase) {
  return rows.filter((x) => playRouteOf(x, ownBase)).map((x) => markPlay(x, ownBase));
}

// Internal marker (the tag work, lib/media): an in-call file read ended with no
// tag where the VM would have used ffprobe. Never sent to the browser: cleanRow
// takes it off own rows; the VM's forHttp takes it off VM answers.
const TAGS_UNREAD = '__tagsUnread';
const tagsUnread = (row) => Boolean(row && typeof row === 'object' && row[TAGS_UNREAD]);

/** `settled=a,b` (the client's echo of ownSettled): lower-case ids, or []. */
function settledParam(v) {
  return String(v || '').split(',').map((x) => x.trim().toLowerCase()).filter((x) => RECORD_ID_RE.test(x));
}

// The query string without `settled` (the VM has no use for it).
function withoutSettled(search) {
  const q = new URLSearchParams(String(search || '').replace(/^\?/, ''));
  if (!q.has('settled')) return search;
  q.delete('settled');
  const out = q.toString();
  return out ? `?${out}` : '';
}

// A row that plays direct carries no request headers (a row with headers is
// proxied by routeStreams, which removes them). Drop the empty leftovers so
// the browser answer has no `headers` or `__noProxy` field at all.
function cleanRow(row) {
  if (!row || typeof row !== 'object' || !('headers' in row || '__noProxy' in row || TAGS_UNREAD in row)) return row;
  const { headers, __noProxy, [TAGS_UNREAD]: _unread, ...rest } = row;
  return headers && typeof headers === 'object' && Object.keys(headers).length ? { ...rest, headers } : rest;
}

// `;vm-proxy=a,b`: own servers with a row that plays through the VM proxy for
// some or all web clients (the remaining VM dependency), or ''.
function vmProxyNote(used, ownBy) {
  const list = [...used].filter((p) => (ownBy.get(p) || []).some((x) => x.vmProxy && x.vmProxy !== 'none'));
  return list.length ? `;vm-proxy=${list.join(',')}` : '';
}

function groupByProvider(rows, keep) {
  const by = new Map();
  for (const row of rows) {
    const p = providerOf(row);
    if (!keep(p)) continue;
    if (!by.has(p)) by.set(p, []);
    by.get(p).push(row);
  }
  return by;
}

/**
 * VM rows in the VM's order, own rows put among them by `sort` (the admin
 * order, favourites and language ranking; W2's hostConfig). The sort places
 * every row; the slots it gives VM rows are filled with the VM rows in their
 * own order, so the VM's ranking (its admin state) is never undone here.
 * Rows of one server come from one side only, so the provider says which.
 */
function insertOwnRows(vmRows, ownRows, ownProviders, sort, learn) {
  if (!ownRows.length) return vmRows;
  if (!vmRows.length) return sort(ownRows, learn);
  const ranked = sort([...vmRows, ...ownRows], learn);
  const vmQueue = [...vmRows];
  return ranked.map((x) => (ownProviders.has(providerOf(x)) ? x : vmQueue.shift())).filter(Boolean).concat(vmQueue);
}

const langsOf = (row) => new Set((Array.isArray(row && row.languages) ? row.languages : []).map((l) => String(l).toLowerCase()));
const sameQuality = (a, b) => String(a.quality || '') === String(b.quality || '');
// R9 (app-dedupe 2026-12-29): the facts a viewer chooses by. The service label (engine 3
// serverLabel, else the server name), every language, the subtitles and the headers the
// upstream request carries (a routed row's directHeaders, else its headers).
const norm = (x) => String(x || '').trim().toLowerCase();
// Both rows carry a serverLabel: those. Only one does (an older path): the other row's service
// is its record label, as jsonSource3 gives a row with no hand-over link. Neither: the names.
// The app follows the same rule (StartRace.sameService).
const recordLabelOf = (r) => {
  const rec = require('../providers/records').get(r.provider);
  return norm((rec && rec.label) || r.provider);
};
const sameService = (a, b) => {
  const la = norm(a.serverLabel);
  const lb = norm(b.serverLabel);
  if (la && lb) return la === lb;
  if (la) return la === recordLabelOf(b);
  if (lb) return lb === recordLabelOf(a);
  return norm(a.name) === norm(b.name);
};
const rowLangs = (r) => [...new Set([...(Array.isArray(r.languages) ? r.languages : []), r.language].filter(Boolean).map((l) => String(l).trim().toLowerCase()))].sort().join(',');
const subsOf = (r) => new Set((Array.isArray(r.subtitles) ? r.subtitles : []).map((t) => String((t && (t.lang || t.language || t.label)) || '').trim().toLowerCase()));
// A proxied row carries them inside its wrapper (`/m3u8-proxy?url=&headers=`).
const wrappedHeaders = (url) => {
  try {
    const u = new URL(String(url));
    return /\/(m3u8|ts|mp4)-proxy$/.test(u.pathname) && u.searchParams.has('headers') ? JSON.parse(u.searchParams.get('headers')) : null;
  } catch { return null; }
};
const headersOf = (r) => {
  const h = (r.directUrl ? r.directHeaders : (wrappedHeaders(r.url) || r.headers)) || {};
  return JSON.stringify(Object.keys(h).map((k) => [k.toLowerCase(), String(h[k])]).sort());
};
const sameForViewer = (o, v) => sameService(o, v) && rowLangs(o) === rowLangs(v) && sameQuality(o, v)
  && [...subsOf(v)].every((t) => subsOf(o).has(t)) && headersOf(o) === headersOf(v);

/**
 * One server's rows when this host has a usable set and the VM has rows too
 * (review N5). The own rows stand; a VM row is dropped only when an own row of
 * the same quality carries every language it has and is either the same file
 * (same media address, utils/store.js mediaIdentityOf: a re-signed url is the
 * same file) or, when the own run was complete for that server, the same row
 * for the viewer (sameForViewer: service label, languages, quality, at least
 * the subtitles, headers). So a VM service, language, quality, subtitle or
 * header the own rows lack is never dropped (R9), and an own run that erred
 * part way keeps every VM file it did not find.
 */
function mergeServer(ownRows, vmRows, ownErred) {
  if (!vmRows.length) return ownRows;
  const { mediaIdentityOf } = require('../../utils/store');
  const own = ownRows.map((o) => ({ q: o, id: mediaIdentityOf(o.url), langs: langsOf(o) }));
  const covered = (v) => {
    const id = mediaIdentityOf(v.url);
    const need = [...langsOf(v)];
    return own.some((o) => sameQuality(o.q, v) && need.every((l) => o.langs.has(l))
      && (o.q.url === v.url || (id && o.id === id) || (!ownErred && sameForViewer(o.q, v))));
  };
  return [...ownRows, ...vmRows.filter((v) => !covered(v))];
}

const okAnswer = (r) => Boolean(r && r.status === 200 && r.body && typeof r.body === 'object' && Array.isArray(r.body.streams));

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** A millisecond setting: unset, empty or not a number gives the default; 0 means 0. */
function settingMs(v, dflt) {
  if (v === undefined || v === null || String(v).trim() === '') return dflt;
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(0, n) : dflt;
}

function withTimeout(promise, ms, what) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms}ms`)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

// ---- the VM ---------------------------------------------------------------

const FORWARD_HEADERS = ['user-agent', 'accept', 'accept-language', 'x-forwarded-for', 'x-real-ip'];

/**
 * GET the VM's /api/streams path as the Next rewrite would. Throws when
 * unreachable, and before any request for a path that is not one of the two
 * streams routes. `timeoutMs` per call (what is left of the budget) wins.
 */
function createVmFetch({ origin, timeoutMs = TOTAL_BUDGET_MS, fetchImpl = globalThis.fetch } = {}) {
  const base = String(origin || 'http://localhost:8790').replace(/\/+$/, '');
  return async function fetchVm(pathAndQuery, { headers = {}, host = '', timeoutMs: callMs } = {}) {
    if (!VM_PATH_RE.test(String(pathAndQuery))) throw new Error('not a streams path');
    const send = {};
    for (const k of FORWARD_HEADERS) if (headers[k]) send[k] = headers[k];
    if (host) send['x-forwarded-host'] = host;
    const ms = Math.max(1, Math.round(Number(callMs) > 0 ? Number(callMs) : timeoutMs));
    const r = await fetchImpl(`${base}${pathAndQuery}`, { headers: send, signal: AbortSignal.timeout(ms), cache: 'no-store' });
    const text = await r.text();
    let body = null;
    try { body = JSON.parse(text); } catch { body = null; }
    const cacheControl = r.headers.get('cache-control');
    return { status: r.status, headers: cacheControl ? { 'cache-control': cacheControl } : {}, body, text };
  };
}

// ---- per-IP limit -----------------------------------------------------------

// The client address on the web host. Vercel sets x-real-ip and overwrites
// x-forwarded-for at its edge, so a client cannot choose its key there.
function clientIp(headers = {}) {
  const real = String(headers['x-real-ip'] || '').trim();
  if (real) return real;
  return String(headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
}

/**
 * The VM's per-IP limiter (lib/runtime/rateLimit.js) for the own route:
 * check(headers) -> null, or the 429 answer. Each own call runs the engine,
 * and serverless memory keeps no memo between calls. The window lives in one
 * instance's memory, so the limit is per instance. max 0: off.
 */
function createIpLimit({ max, windowMs = 60000, now = Date.now } = {}) {
  const limiter = require('../runtime/rateLimit').createRateLimit({ max, windowMs, now });
  return function check(headers) {
    const out = { status: 0, headers: { 'cache-control': 'no-store' }, body: null };
    const res = {
      set(k, v) { out.headers[String(k).toLowerCase()] = v; return res; },
      status(s) { out.status = s; return res; },
      json(b) { out.body = b; return res; },
    };
    limiter({ ip: clientIp(headers) }, res, () => {});
    return out.status ? out : null;
  };
}

// ---- the backend ----------------------------------------------------------

/**
 * deps:
 *   runOwnAggregate({ params, query, host, protocol, only, headStartMs }) -> { status, headers, body }
 *     headStartMs > 0: hand over the rows settled by then (partial), sooner on a preferred-language row
 *     onRows(): called when an own server's rows land in the run, before its answer
 *   runOwnProvider({ params, query, host, protocol }) -> { status, headers, body }
 *   fetchVm(pathAndQuery, { headers, host, timeoutMs }) -> { status, headers, body, text }; throws when unreachable
 *   ownIds() -> Set of lower-case provider ids (ownServerIds)
 *   gapIds() -> Set of lower-case ids the VM must serve (vmGapIds)
 *   sort(streams, { tmdbId, type, season, episode }) -> streams (the ordering own rows are placed by)
 * ownTimeoutMs: the own run's cap. vmStartMs: with no gap, when the VM is
 * asked if the own run has not answered (default half the own cap: the own
 * run answers partial at its request budget, 12 s, under half of 25 s).
 * totalBudgetMs: the whole call, VM included (TOTAL_BUDGET_MS).
 */
function createOwnStreams({ runOwnAggregate, runOwnProvider, fetchVm, ownIds, gapIds, sort, ownTimeoutMs = 25000,
  vmStartMs = Math.floor(ownTimeoutMs / 2), totalBudgetMs = TOTAL_BUDGET_MS, headStartMs = OWN_HEAD_START_MS,
  handoverMs = OWN_HANDOVER_MS, log = console.log }) {
  const vmOrError = (p) => p.then((r) => ({ r }), (e) => ({ error: e }));
  // Why an own run listed nothing for a server (the route's notListed / providersNotListed), as one header part.
  const notListedNote = (byServer, names) => {
    const parts = names.filter((p) => byServer && typeof byServer[p] === 'string')
      .map((p) => `${p}:${byServer[p].replace(/[^\x20-\x7e]|[;,]/g, ' ').slice(0, 120)}`);
    return parts.length ? `;own-not-listed=${parts.join(',')}` : '';
  };
  const passVm = (vm, note) => {
    if (vm.r) return { status: vm.r.status, headers: { ...vm.r.headers, 'x-own-streams': note }, body: vm.r.body, text: vm.r.text };
    return { status: 502, headers: { 'cache-control': 'no-store', 'x-own-streams': note }, body: { success: false, error: 'STREAMS_UNAVAILABLE' } };
  };
  const clock = () => {
    const t0 = Date.now();
    return { t0, left: () => Math.max(1, totalBudgetMs - (Date.now() - t0)) };
  };
  // Each settled side carries `ms`, its time from the call's start (the timing log line).
  const vmAsker = (left, path, { headers, host }, t0 = Date.now()) => () => vmOrError(withTimeout(
    Promise.resolve().then(() => fetchVm(path, { headers, host, timeoutMs: left() })), left(), 'VM'))
    .then((x) => ({ ...x, ms: Date.now() - t0 }));
  const runOwn = (left, what, fn, t0 = Date.now()) => withTimeout(Promise.resolve().then(fn), Math.min(ownTimeoutMs, left()), what)
    .then((r) => ({ r, ms: Date.now() - t0 }), (e) => ({ error: e, ms: Date.now() - t0 }));

  /**
   * A full=1 follow-up names the own servers the first answer settled
   * (`settled=`, the client's echo of ownSettled; web/lib/backend.js). This
   * host has no memory of that answer: run again, a server may give a
   * re-signed url, which the player's merge lists as a second row. So those
   * servers are not run again, their rows (own or VM) are left out, and
   * `ownSettledKept` tells the client to keep the first answer's rows.
   * Only own servers count: a name that is not own hides nothing.
   */
  async function aggregate(args) {
    const { query, search } = args;
    const all = ownIds();
    const keep = new Set(query.full === '1' ? settledParam(query.settled).filter((p) => all.has(p)) : []);
    const only = new Set([...all].filter((p) => !keep.has(p)));
    const r = await aggregateRun({ ...args, search: withoutSettled(search), only, keep });
    if (!keep.size) return r;
    if (r.status !== 200 || !r.body || !Array.isArray(r.body.streams)) {
      // Kept rows exist on the client: never a 502 that would hide them. The
      // servers this call could not answer for are named, so the answer stays
      // partial and uncached.
      const missing = [...new Set([...only, ...gapIds()])].sort();
      log(`[own-streams] follow-up tmdbId=${args.params.tmdbId}: no usable answer (status ${r.status}); kept=${[...keep].sort().join(',')}`);
      return { status: 200, headers: { 'cache-control': 'no-store', 'x-own-streams': `${r.headers['x-own-streams'] || ''};vm=down;settled-kept=${[...keep].sort().join(',')}` },
        body: { success: true, tmdbId: args.params.tmdbId, count: 0, providerTimings: {}, streams: [], partial: true,
          ...(missing.length ? { providerErrors: missing } : {}), ownSettledKept: [...keep].sort() } };
    }
    const streams = r.body.streams.filter((x) => !keep.has(providerOf(x)));
    const body = { ...r.body, count: streams.length, streams, ownSettledKept: [...keep].sort() };
    if (Array.isArray(body.providerErrors)) {
      const left = body.providerErrors.filter((p) => !keep.has(String(p).toLowerCase()));
      if (left.length) body.providerErrors = left; else delete body.providerErrors;
    }
    return { ...r, text: undefined, body, headers: { ...r.headers, 'x-own-streams': `${r.headers['x-own-streams'] || ''};settled-kept=${[...keep].sort().join(',')}` } };
  }

  // The timing line: when each side settled, from the call's start (own:-, vm:- = not run or not waited for).
  async function aggregateRun(args) {
    const seen = { t0: Date.now(), own: '-', vm: '-' };
    const r = await aggregateRunInner(args, seen);
    log(`[own-streams] timing tmdbId=${args.params.tmdbId}${args.query.full === '1' ? ' full=1' : ''} own=${seen.own}ms vm=${seen.vm}ms`
      + ` answer=${Date.now() - seen.t0}ms rows=${(r.body && Array.isArray(r.body.streams)) ? r.body.streams.length : '-'}${r.body && r.body.partial ? ' partial' : ''}`);
    return r;
  }

  async function aggregateRunInner({ params, query, search, host, protocol, headers, only, keep }, seen) {
    const { left } = clock();
    const askVmRaw = vmAsker(left, `/api/streams/${encodeURIComponent(params.type)}/${encodeURIComponent(params.tmdbId)}${search}`, { headers, host }, seen.t0);
    const askVm = () => askVmRaw().then((v) => { seen.vm = v.ms; return v; });
    // The VM runs beside the own servers while some web server is VM-only.
    const gaps = gapIds();
    if (!only.size) {
      // Every own server was settled and nothing needs the VM: no run at all.
      if (keep.size && !gaps.size) {
        return { status: 200, headers: { 'cache-control': 'no-store', 'x-own-streams': 'own=;vm=not-asked' },
          body: { success: true, tmdbId: params.tmdbId, count: 0, providerTimings: {}, streams: [] } };
      }
      return passVm(await askVm(), 'own=none');
    }
    let vmP = gaps.size ? askVm() : null;
    const firstList = query.full !== '1';
    const ownHeadStart = firstList ? headStartMs : 0;
    // onRows: the own run tells when an own server's rows have landed (before its answer).
    let ownHasRows = false;
    const onRows = () => { ownHasRows = true; };
    const ownP = runOwn(left, 'own aggregate', () => runOwnAggregate({ params, query, host, protocol, only, headStartMs: ownHeadStart, onRows }), seen.t0)
      .then((o) => { seen.own = o.ms; return o; });
    // The first side with rows answers (R3 keeps the own rows leading later): a VM answer with rows
    // that lands before the own run goes out at once, marked partial, so the client's full=1
    // follow-up brings the own rows, which then lead their server (the VM rows stay listed as the
    // fallback). A VM answer with no rows never wins over the own run still going (it waits, inside
    // runOwn's cap). The full=1 follow-up has no later ask: the own run is waited for.
    const VM_FIRST = Symbol('vm-first');
    // holdMs(): how long from the call's start the VM's rows wait for the own hand-over. Read again when
    // a wait ends: rows landing in the own run stretch the hold (the head start plus the hand-over).
    const ownOrVmRows = async (holdMs = () => 0) => {
      let ownDone = false;
      ownP.then(() => { ownDone = true; });
      const holdLeft = () => Math.max(0, holdMs() - (Date.now() - seen.t0));
      const holdOver = async () => { while (holdLeft() > 0 && !ownDone) await wait(holdLeft()); };
      const vmRows = vmP.then((v) => (okAnswer(v.r) && v.r.body.streams.length ? VM_FIRST : ownP));
      const next = await Promise.race([ownP, vmRows.then((x) => (x === VM_FIRST ? holdOver().then(() => x) : x))]);
      if (next !== VM_FIRST) return next;
      // Both already settled in the same turn: the own run answered too, so it is used.
      await new Promise((r) => setImmediate(r));
      return ownDone ? ownP : VM_FIRST;
    };
    const vmFirstAnswer = async (why) => {
      log(`[own-streams] tmdbId=${params.tmdbId} VM answered first (${why}) with rows; own rows follow in full=1`);
      const out = passVm(await vmP, 'own=late');
      // A partial answer is never kept by an HTTP cache, as every other partial answer here.
      return { ...out, text: undefined, headers: { ...out.headers, 'cache-control': 'no-store' }, body: { ...out.body, partial: true } };
    };
    let own;
    if (vmP) {
      // A gap: the VM was asked at once, beside the own run; its rows are held for the own head start.
      // The hold ends at the head start, or at the head start plus the hand-over once the own run has
      // rows (the engine is wrapping up its answer).
      const next = await ownOrVmRows(() => (ownHeadStart ? ownHeadStart + (ownHasRows ? handoverMs : 0) : 0));
      if (next === VM_FIRST && query.full !== '1') return vmFirstAnswer('asked at once for a gap');
      own = next === VM_FIRST ? await ownP : next;
    } else {
      // No gap: the VM is asked at vmStartMs if the own run has not answered,
      // so its answer still lands inside the budget (route maxDuration).
      let timer;
      const START = Symbol('vm-start');
      const first = await Promise.race([ownP, new Promise((r) => { timer = setTimeout(() => r(START), vmStartMs); })]);
      clearTimeout(timer);
      if (first !== START) {
        own = first;
      } else {
        vmP = askVm();
        const next = await ownOrVmRows();
        if (next === VM_FIRST && query.full !== '1') return vmFirstAnswer(`own run past ${vmStartMs}ms`);
        own = next === VM_FIRST ? await ownP : next;
      }
    }
    if (firstList && ownHeadStart && okAnswer(own.r) && own.r.body.partial === true
      && !own.r.body.streams.some((x) => only.has(providerOf(x)) && playRouteOf(x, `${protocol}://${host}`))) {
      // The hand-over had no row that plays and own servers still run: with no VM rows either, the
      // own run is asked for the rest (the engine joins the runs still going), never "no sources" yet.
      const vmNow = await (vmP || (vmP = askVm()));
      if (!okAnswer(vmNow.r) || !vmNow.r.body.streams.length) {
        const restMs = Math.max(1, Math.min(ownTimeoutMs - (Date.now() - seen.t0), left()));
        const again = await runOwn(left, 'own aggregate (rest)', () => runOwnAggregate({ params, query, host, protocol, only, headStartMs: restMs }));
        seen.own = Date.now() - seen.t0;
        if (okAnswer(again.r)) own = again;
      }
    }
    if (!okAnswer(own.r)) {
      log(`[own-streams] own aggregate unusable tmdbId=${params.tmdbId}: ${own.error ? own.error.message : `status ${own.r && own.r.status}`}; VM answer as is`);
      return passVm(await (vmP || askVm()), 'own=error');
    }
    const ownBody = own.r.body;
    const ownBase = `${protocol}://${host}`;
    // A server with a row whose tag this host could not read takes the VM's rows
    // (the VM reads it with ffprobe). Only when the VM is down are its own rows
    // listed, the language unknown, never a guess.
    const unreadRows = ownBody.streams.filter((x) => only.has(providerOf(x)) && tagsUnread(x));
    const unread = new Set(unreadRows.map(providerOf));
    const unreadNote = unreadRows.length ? `;tags-unread=${unreadRows.length}` : '';
    const ownBy = groupByProvider(ownBody.streams.map(cleanRow), (p) => only.has(p));
    const ownErrors = new Set((ownBody.providerErrors || []).map((p) => String(p).toLowerCase()));
    const ownTimings = ownBody.providerTimings || {};
    // Own rows are usable for a server when every row has a play route here.
    const usable = new Set([...ownBy].filter(([p, rows]) => !unread.has(p) && rows.length && rows.every((x) => playRouteOf(x, ownBase))).map(([p]) => p));
    for (const p of usable) ownBy.set(p, ownBy.get(p).map((x) => markPlay(x, ownBase)));
    // Still running when the own answer went out (request budget): no rows, no time.
    // A server that settled (rows, none, an error) is not running; only a first list has late servers.
    const running = (p) => firstList && ownBody.partial === true && !ownBy.has(p) && ownTimings[p] == null && !ownErrors.has(p);
    const learn = { tmdbId: params.tmdbId, type: params.type, season: query.season, episode: query.episode };
    const pick = (obj, keepId) => Object.fromEntries(Object.entries(obj || {}).filter(([k]) => keepId(String(k).toLowerCase())));
    // Servers this answer settled: every server whose own rows it lists (one
    // that erred too: its rows are listed, and a re-run would re-sign them into
    // second rows). A server still running has no rows, so it is never settled.
    // A full=1 follow-up does not run the settled ones again (aggregate, `settled`).
    const settledOf = (chosen) => (query.full === '1' ? [] : [...chosen].sort());
    // `ownRunOnly`: the own servers whose part of this answer is this call's run alone, with no VM rows
    // (no memory between calls). A row such a server gave the viewer earlier and did not give again is
    // kept by the client while its address lives (web/lib/backend.js withHeldRows).
    const runOnly = { ownRunOnly: [...only].sort() };

    const erredHere = [...only].some((p) => ownErrors.has(p));
    if (!vmP && usable.size && !unread.size && !erredHere) {
      // No gap, the own servers found rows, none erred: the VM is not asked.
      const rows = sort([...usable].flatMap((p) => ownBy.get(p)), learn);
      const settled = settledOf(usable);
      log(`[own-streams] tmdbId=${params.tmdbId} own=${[...usable].join(',')} vm=not-asked rows=${rows.length}`);
      return {
        status: 200,
        headers: { ...own.r.headers, 'x-own-streams': `own=${[...usable].join(',')};vm=not-asked${vmProxyNote(usable, ownBy)}` },
        body: { ...ownBody, count: rows.length, streams: rows, ...(settled.length ? { ownSettled: settled } : {}), ...runOnly },
      };
    }
    const vm = await (vmP || askVm());

    if (!okAnswer(vm.r)) {
      // VM unreachable or broken: list the own rows that play from here; the
      // answer is partial. A row bound to this host's memory is dropped (L2).
      const rows = sort(playable([...ownBy.values()].flat(), ownBase), learn);
      // VM down: every server whose rows this answer lists is settled, so a
      // follow-up never lists its files again re-signed (review N12). One that
      // erred, has unread tags or rows that do not play is also `ownOpen`: the
      // client (web/lib/backend.js) may leave it out of `settled=` so it runs
      // again, and drops the files it already holds.
      const listed = new Set(rows.map(providerOf));
      const settled = settledOf(listed);
      const open = query.full === '1' ? [] : [...listed].filter((p) => !usable.has(p) || ownErrors.has(p)).sort();
      log(`[own-streams] VM unusable tmdbId=${params.tmdbId}: ${vm.error ? vm.error.message : `status ${vm.r && vm.r.status}`}; own rows=${rows.length}`);
      const { sameNameFilm: _f, sameNameState: _s, ...ownRest } = ownBody;
      const downErrors = [...new Set([...(ownBody.providerErrors || []), ...[...gaps].filter((p) => !ownBy.has(p))])];
      return {
        status: 200,
        headers: { 'cache-control': 'no-store', 'x-own-streams': `own=${[...ownBy.keys()].join(',')};vm=down${unreadNote}` },
        body: { ...ownRest, count: rows.length, streams: rows, partial: true, providerTimings: pick(ownTimings, (p) => only.has(p)),
          // The servers only the VM answers for (gaps) are named as errors.
          ...(downErrors.length ? { providerErrors: downErrors } : {}),
          ...(settled.length ? { ownSettled: settled } : {}), ...(open.length ? { ownOpen: open } : {}), ...runOnly },
      };
    }

    // Per server: a usable own set is merged with the VM's rows for that server
    // (mergeServer), never swapped for them, so no language or quality is lost (R9).
    const vmBody = vm.r.body;
    const vmBy = groupByProvider(vmBody.streams, () => true);
    const chosen = usable;
    const fellBack = [...only].filter((p) => !chosen.has(p));
    const rows = insertOwnRows(vmBody.streams.filter((x) => !chosen.has(providerOf(x))),
      [...chosen].flatMap((p) => mergeServer(ownBy.get(p), vmBy.get(p) || [], ownErrors.has(p))), chosen, sort, learn);
    const settled = settledOf(chosen);
    const body = { ...vmBody, count: rows.length, streams: rows, ...(settled.length ? { ownSettled: settled } : {}),
      providerTimings: { ...pick(vmBody.providerTimings, (p) => !chosen.has(p)), ...pick(ownTimings, (p) => chosen.has(p)) } };
    // An own error is carried only when the VM had no rows for that server:
    // VM rows mean its complete set is in the merged list.
    const errors = [
      ...(vmBody.providerErrors || []).filter((p) => !chosen.has(String(p).toLowerCase())),
      ...[...chosen].filter((p) => ownErrors.has(p) && !vmBy.has(p)),
    ];
    if (errors.length) body.providerErrors = errors; else delete body.providerErrors;
    // A late own server: partial even when the VM has rows for it (review 3, D1), so the client's
    // full=1 follow-up brings its own rows, which then lead that server.
    if (vmBody.partial === true || [...only].some(running)) body.partial = true;
    log(`[own-streams] tmdbId=${params.tmdbId} own=${[...chosen].join(',') || '-'} vm-fallback=${fellBack.join(',') || '-'} rows=${rows.length}`);
    // The VM's cache rule (streamsRoutes.js): a partial answer or one naming an
    // error is no-store; else the VM's own header. Never wider than the VM's.
    const cache = body.partial === true || errors.length ? { 'cache-control': 'no-store' } : {};
    const emptyNote = notListedNote(ownBody.providersNotListed, fellBack);
    if (emptyNote) log(`[own-streams] tmdbId=${params.tmdbId} ${emptyNote.slice(1)}`);
    return { status: 200, headers: { ...vm.r.headers, ...cache, 'x-own-streams': `own=${[...chosen].join(',')};vm=${fellBack.join(',')}${vmProxyNote(chosen, ownBy)}${unreadNote}${emptyNote}` }, body };
  }

  async function oneProvider({ params, query, search, host, protocol, headers }) {
    const { left } = clock();
    const name = String(params.provider).toLowerCase();
    const askVm = vmAsker(left, `/api/streams/${encodeURIComponent(params.provider)}/${encodeURIComponent(params.type)}/${encodeURIComponent(params.tmdbId)}${search}`, { headers, host });
    // Any server that is not own (NetMirror among them) goes to the VM as is.
    if (!ownIds().has(name)) return passVm(await askVm(), 'own=none');
    const own = await runOwn(left, 'own provider', () => runOwnProvider({ params, query, host, protocol }));
    const ownBase = `${protocol}://${host}`;
    const mine = okAnswer(own.r) ? own.r.body.streams.filter((x) => providerOf(x) === name) : [];
    const unreadN = mine.filter(tagsUnread).length;
    const rows = mine.map(cleanRow);
    if (rows.length && !unreadN && rows.every((x) => playRouteOf(x, ownBase)) && !own.r.body.providerError) {
      const out = rows.map((x) => markPlay(x, ownBase));
      const viaVm = vmProxyNote(new Set([name]), new Map([[name, out]]));
      return { status: 200, headers: { ...own.r.headers, 'x-own-streams': `own=${name}${viaVm}` }, body: { ...own.r.body, count: out.length, streams: out, ownRunOnly: [name] } };
    }
    const vm = await askVm();
    const plays = playable(rows, ownBase);
    if (okAnswer(vm.r) && rows.length && !unreadN && plays.length === rows.length && own.r.body.providerError) {
      // A partial own set (a source still running at the call's end) beside the VM's answer: the own rows
      // stand and the VM fills in what they lack (mergeServer), so a late row found here is not dropped.
      // The merged rows are put in the shared order (sort: language first, R10), as the aggregate does.
      const vmRows = vm.r.body.streams.filter((x) => providerOf(x) === name);
      const learn = { tmdbId: params.tmdbId, type: params.type, season: query.season, episode: query.episode };
      const merged = sort(mergeServer(plays, vmRows, true), learn);
      const { providerError: _p, ...vmRest } = vm.r.body;
      const body = { ...vmRest, count: merged.length, streams: merged, ...(vm.r.body.providerError ? { providerError: vm.r.body.providerError } : {}) };
      const cache = body.providerError ? { 'cache-control': 'no-store' } : {};
      return { status: 200, headers: { ...vm.r.headers, ...cache, 'x-own-streams': `own=${name};vm=${name}` }, body };
    }
    if (!okAnswer(vm.r) && plays.length) {
      // A row that does not play from here is left out: the answer says it is partial, never a silent loss.
      const left = rows.length - plays.length;
      const providerError = own.r.body.providerError || (left ? `${left} row(s) need our server, which is down` : undefined);
      return { status: 200, headers: { 'cache-control': 'no-store', 'x-own-streams': `own=${name};vm=down${unreadN ? `;tags-unread=${unreadN}` : ''}` },
        body: { ...own.r.body, count: plays.length, streams: plays, ...(providerError ? { providerError } : {}), ownRunOnly: [name] } };
    }
    const emptyNote = okAnswer(own.r) && !mine.length ? notListedNote({ [name]: own.r.body.notListed }, [name]) : '';
    if (emptyNote) log(`[own-streams] ${name} tmdbId=${params.tmdbId} ${emptyNote.slice(1)}`);
    return passVm(vm, `own=;vm=${name}${unreadN ? `;tags-unread=${unreadN}` : ''}${emptyNote}`);
  }

  /**
   * segments: the decoded path after /api/streams/. query: plain object.
   * search: '?...' or ''. Only the two streams routes are served; anything
   * else answers 400 before any server is asked (a decoded `../` must never
   * reach a server address).
   */
  async function handle({ segments, query = {}, search = '', host = 'localhost', protocol = 'http', headers = {} }) {
    const route = streamsRoute(segments);
    const q = String(search || '');
    if (!route || (q && !q.startsWith('?')) || q.includes('#')) {
      return { status: 400, headers: { 'cache-control': 'no-store', 'x-own-streams': 'refused' }, body: { success: false, error: 'INVALID_STREAMS_PATH' } };
    }
    if (route.provider) return oneProvider({ params: route, query, search: q, host, protocol, headers });
    return aggregate({ params: route, query, search: q, host, protocol, headers });
  }

  return { handle };
}

module.exports = { STATELESS_OWN_PATHS, notOwnBecause, ownServerIds, vmGapIds, playRouteOf, isHls, streamsRoute, webHostCapabilities, createVmFetch, createIpLimit, createOwnStreams, TOTAL_BUDGET_MS, OWN_HEAD_START_MS, OWN_HANDOVER_MS, settingMs };
