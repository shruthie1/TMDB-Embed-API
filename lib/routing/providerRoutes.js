// Per-provider routing: does a client need our VM proxy for this row, or can
// it fetch the upstream directly (faster)?
//
// Owner rule 2026-11-21: "use proxy only when required, else route directly,
// which plays faster; maintain at provider config level whether the proxy is
// required." Values come from
// .superpowers/sdd/2026-11-21-audio-pairing-step2/routing-matrix.md (curl
// walks master -> variant -> map -> seg1 -> seg2, browser-direct with Chrome
// UA/Origin/Referer, APK-direct with the row's own headers).
//
//   web: a browser cannot set Referer/Origin. 'direct' only where the CDN
//        answered 200 + ACAO * to a cross-origin request with chtrm's Referer.
//   apk: ExoPlayer sends the row's headers itself. 'direct' unless the host
//        refused a non-VM IP or was slower direct.
//
// Owner rule 2026-12-19: "avoid proxy wherever it's possible. Proxy is just
// for some providers who just don't support directly." A provider missing
// here is proxied for web (a browser cannot send Referer/Origin) and DIRECT
// for the APK, which sends the row's headers and falls back to the proxied
// `url` on a network, TLS or 403 failure before the first frame. apk: PROXY
// only with measured evidence that direct fails; such a row gets
// `route.proxyOnly: true` and no directUrl. Measurements:
// docs/diagnostics/2026-12-19-direct-first.md.
//
// Wire contract (backward compatible): a row the server proxies keeps its
// proxied `url`, which old web and APK builds play. When this config allows
// a client to go direct, the row also carries `directUrl`, `directHeaders`
// and `route: {web, apk}`; new clients play directUrl and fall back to `url`
// on the SAME row if it fails before the first frame. Language/audio fields
// are never touched here. /hybrid/pair, castle-demux, /pts-rebase and cast
// masters stay VM-only (they are __noProxy rows or their own routes).
//
// webReferrer (2026-12-20): a host entry may carry `webReferrer: 'origin'`.
// Such a CDN refuses a request with no Referer but accepts any https Referer.
// The web then fetches it with fetch referrerPolicy 'origin', so the browser
// sends OUR site origin as Referer (never a spoofed one). routeFor and the
// row's `route` carry the flag only when set. Measured hosts only:
// docs/diagnostics/2026-12-19-web-slow.md section 5.

const DIRECT = 'direct';
const PROXY = 'proxy';
const ORIGIN = 'origin';
const SAFE_DEFAULT = Object.freeze({ web: PROXY, apk: DIRECT });
const records = require('../providers/records');
const { waitParam } = require('./segmentWait');

// One row per provider, built from lib/providers/records.json (needsProxy,
// proxyReason, routeCheckedAt, hostRoutes, limits.segmentTimeoutMs): the only
// place a route is written. Each host entry's measurement is its `why` there.
// The APK bakes the generated copy (scripts/gen-provider-routes.js ->
// provider-routes.generated.json) and /api/resolve-config serves the
// effective table as `routes`. `proxyReason`: why a surface is proxied (null
// when none is); `checkedAt`: the day the verdict was measured (the admin page
// flags it after ROUTE_STALE_DAYS). Evidence and probes:
// docs/diagnostics/2026-12-19-direct-first.md, routing-matrix.md (2026-11-21).
// A `pathPatterns` entry is server-only (the web reads the row's `route`); the
// APK table does not carry it.
// Live (records.live): follows admin changes; the same table while none lands.
const providerRoutes = records.live(() => Object.freeze(records.routeTable()));

// Which client surface may use a provider at all (owner rule 2026-11-21).
// mapple and VaPlayer are APK-only: the APK resolves them on device
// (android resolve/MappleResolver.kt, VaplayerResolver.kt). 2026-12-19: a
// VM-resolved mapple row played 200 from the laptop (not IP-bound); VaPlayer
// has no VM row ("no apiToken on the player page") and its host token is bound
// to the resolver's /24, so it needs the device resolve. The browser must
// never use them, so a web caller (?client=web) does not run them in the
// fan-out and never waits on their timeouts. 'none' = never for that surface.
// Any other value, or an unknown caller, keeps today's behaviour: the server
// still runs them for the APK exactly as before. Source: a record with
// resolveOn 'device' (records.deviceSurfaces()).
const NONE = 'none';
const providerSurfaces = records.live(() => Object.freeze(Object.fromEntries(Object.entries(records.deviceSurfaces())
    .map(([p, v]) => [p, Object.freeze(v)]))));

// ---- remote config (provider self-heal Task 9) ----
// lib/selfheal/config cfg('routes', <provider>) may override one provider:
//   { web: off|direct|proxy, apk: off|direct|proxy|device,
//     hostPatterns?: [{ re: '<regex string>', web, apk }], hosts?: { suffix: {web, apk} } }
// The code words none / on-device are accepted too. off -> surface none,
// device -> on-device; direct/proxy -> the row route. A field the remote does
// not give, or gives an invalid value for, keeps the built-in value above
// (one `[routes] config <p>.<f>=<v> invalid, built-in kept` line per value).
// Inside a remote hostPatterns / hosts entry: an invalid word keeps the
// built-in value (the built-in entry for that host, else the provider's
// built-in default) with the same one line; a missing word is proxy.
// A remote hostPatterns.re over 200 chars or with a nested quantifier
// (`(a+)+`, catastrophic backtracking) is rejected: the built-in patterns are
// kept, one `[routes] config <p>.hostPatterns re=... rejected` line each.
// With no remote every answer is today's.
const SURFACE_WORDS = { off: NONE, none: NONE, device: 'on-device', 'on-device': 'on-device' };
const ROUTE_WORDS = { direct: DIRECT, proxy: PROXY };
const warned = new Set();
function warnOnce(key, line) { if (!warned.has(key)) { warned.add(key); console.warn(line); } }

// src: a selfheal config ({ cfg }); default the shared one. /api/resolve-config
// passes its own source so the served `routes` matches the served snapshot.
function remoteEntry(provider, src = null) {
    let v;
    try { v = (src || require('../selfheal/config')).cfg('routes', provider, {}); } catch { return null; }
    return v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length ? v : null;
}

// The remote word for one surface: { surface?: 'none'|'on-device', route?: 'direct'|'proxy' } or null.
function remoteWord(provider, entry, field) {
    if (!entry || entry[field] === undefined) return null;
    const w = String(entry[field]).toLowerCase();
    const okSurface = field === 'apk' ? SURFACE_WORDS[w] : (w === 'off' || w === 'none' ? NONE : undefined);
    if (okSurface) return { surface: okSurface };
    if (ROUTE_WORDS[w]) return { route: ROUTE_WORDS[w] };
    warnOnce(`${provider}.${field}=${w}`, `[routes] config ${provider}.${field}=${w} invalid, built-in kept`);
    return null;
}

// Review M5: one word inside a hostPatterns / hosts entry.
function entryWord(provider, where, value, builtIn) {
    if (value === undefined || value === null) return PROXY;
    const w = String(value).toLowerCase();
    if (ROUTE_WORDS[w]) return ROUTE_WORDS[w];
    warnOnce(`${provider}.${where}=${w}`, `[routes] config ${provider}.${where}=${w} invalid, built-in kept`);
    return builtIn || PROXY;
}

// Review M4: a group holding a quantifier, itself quantified: (a+)+, (\w*)*, (x{2,})+.
const RE_MAX = 200;
const NESTED_QUANT = /\((?:[^()\\]|\\.)*[+*}](?:[^()\\]|\\.)*\)[+*{]/;
function unsafeRe(k) {
    if (k.length > RE_MAX) return `over ${RE_MAX} chars`;
    if (NESTED_QUANT.test(k)) return 'nested quantifier';
    return null;
}

const reCache = new Map();
function compile(re, provider) {
    if (re instanceof RegExp) return re;
    const k = String(re);
    if (!reCache.has(k)) {
        let r = null;
        try { r = new RegExp(k); } catch { warnOnce(`${provider}.re=${k}`, `[routes] config ${provider}.hostPatterns re=${k} invalid, skipped`); }
        reCache.set(k, r);
    }
    return reCache.get(k);
}

function surfaceFor(provider, src = null) {
    const p = String(provider || '').toLowerCase();
    const built = providerSurfaces()[p] || {};
    const entry = remoteEntry(p, src);
    const out = { ...built };
    for (const f of ['web', 'apk']) {
        const w = remoteWord(p, entry, f);
        if (!w) continue;
        if (w.surface) out[f] = w.surface;
        else delete out[f]; // direct/proxy: served on that surface
    }
    return out;
}

function surfaceAllows(provider, surface) {
    if (!surface) return true;
    return surfaceFor(provider)[surface] !== NONE;
}

// True when the APK resolves this provider on the device (it does not need
// the server to run it). Used with the canary's `blocked` state (Task 8).
function surfaceOnDevice(provider) {
    return surfaceFor(provider).apk === 'on-device';
}

// 'web' when the caller says so; null (treated as today's caller) otherwise.
function surfaceOf(query) {
    return query && query.client === 'web' ? 'web' : null;
}

function hostOf(url) {
    try { return new URL(url).hostname.toLowerCase(); } catch { return ''; }
}

function hostMatches(host, suffix) {
    return host === suffix || host.endsWith(`.${suffix}`);
}

// {web, apk} for one row. An exact host pattern wins, then the longest
// matching host suffix, then the provider default.
function routeConfig(provider, src = null) {
    const p = String(provider || '').toLowerCase();
    const built = providerRoutes()[p];
    const entry = remoteEntry(p, src);
    if (!entry) return built || null;
    const cfg = { ...(built || SAFE_DEFAULT) };
    for (const f of ['web', 'apk']) {
        const w = remoteWord(p, entry, f);
        if (w && w.route) cfg[f] = w.route;
    }
    const def = built || SAFE_DEFAULT;
    if (Array.isArray(entry.hostPatterns)) {
        const list = entry.hostPatterns.filter((x) => x && typeof x === 'object');
        const unsafe = list.filter((x) => !(x.re instanceof RegExp)).map((x) => [String(x.re), unsafeRe(String(x.re))]).filter(([, why]) => why);
        for (const [k, why] of unsafe) {
            warnOnce(`${p}.re-unsafe=${k}`, `[routes] config ${p}.hostPatterns re=${k.length > 60 ? `${k.slice(0, 60)}...` : k} rejected (${why}), built-in kept`);
        }
        if (!unsafe.length) {
            cfg.hostPatterns = list
                .map((x, i) => ({
                    re: compile(x.re, p),
                    web: entryWord(p, `hostPatterns[${i}].web`, x.web, def.web),
                    apk: entryWord(p, `hostPatterns[${i}].apk`, x.apk, def.apk),
                }))
                .filter((x) => x.re);
        }
    }
    if (entry.hosts && typeof entry.hosts === 'object' && !Array.isArray(entry.hosts)) {
        const builtHosts = (built && built.hosts) || {};
        cfg.hosts = Object.fromEntries(Object.entries(entry.hosts)
            .filter(([, r]) => r && typeof r === 'object')
            .map(([h, r]) => {
                const host = String(h).toLowerCase();
                const b = builtHosts[host] || def;
                const ref = r.webReferrer !== undefined ? r.webReferrer : b.webReferrer;
                return [host, {
                    web: entryWord(p, `hosts.${host}.web`, r.web, b.web),
                    apk: entryWord(p, `hosts.${host}.apk`, r.apk, b.apk),
                    ...(ref === ORIGIN ? { webReferrer: ORIGIN } : {}),
                }];
            }));
    }
    return cfg;
}

function routeFor(provider, url) {
    const cfg = routeConfig(provider);
    if (!cfg) return { ...SAFE_DEFAULT };
    const host = hostOf(url);
    const pat = host && (cfg.hostPatterns || []).find((p) => p.re.test(host));
    if (pat) return { web: pat.web, apk: pat.apk };
    let best = null;
    for (const [suffix, r] of Object.entries(cfg.hosts || {})) {
        if (host && hostMatches(host, suffix) && (!best || suffix.length > best[0].length)) best = [suffix, r];
    }
    // A measured URL shape (pathPatterns) on a host the table does not list.
    let path = '';
    try { path = new URL(url).pathname; } catch { /* no path */ }
    const shape = !best && path && (cfg.pathPatterns || []).find((p) => p.re.test(path));
    const r = best ? best[1] : (shape || cfg);
    // webReferrer only matters to a browser playing direct.
    return { web: r.web, apk: r.apk, ...(r.web === DIRECT && r.webReferrer === ORIGIN ? { webReferrer: ORIGIN } : {}) };
}

// ---- the published table (centralised routes, 2026-12-19) ----
// One JSON entry per provider, the remote override format fully resolved:
//   { web: direct|proxy|off, apk: direct|proxy|off|device, proxyReason, checkedAt,
//     hostPatterns?: [{ re: '<regex source>', web, apk }], hosts?: { suffix: { web, apk, proxyReason? } } }
// A surface word (off, device) stands in for the route word on that surface;
// the APK reads only `proxy` as proxy-only. builtInRoutesTable() is what the
// APK bakes; routesTable() is what /api/resolve-config serves.
const ROUTE_STALE_DAYS = 14;
const DAY_MS = 86400000;
const str = (v) => (typeof v === 'string' && v ? v : null);

const SEGMENT_TIMEOUT_MIN_MS = 5000;
const SEGMENT_TIMEOUT_MAX_MS = 120000;

function entryOf(p, cfg, surf, remote) {
    const built = providerRoutes()[p] || {};
    const c = cfg || SAFE_DEFAULT;
    const r = remote || {};
    const out = {
        web: surf.web === NONE ? 'off' : c.web,
        apk: surf.apk === NONE ? 'off' : surf.apk === 'on-device' ? 'device' : c.apk,
        proxyReason: str(r.proxyReason) || str(built.proxyReason),
        checkedAt: str(r.checkedAt) || str(built.checkedAt),
    };
    // Optional per-provider segment read timeout: remote number wins, else
    // the built-in one; clamped to 5..120 s. Absent when neither sets it.
    const segMs = [r.segmentTimeoutMs, built.segmentTimeoutMs].map(Number).find((n) => Number.isFinite(n) && n > 0);
    if (segMs) out.segmentTimeoutMs = Math.min(SEGMENT_TIMEOUT_MAX_MS, Math.max(SEGMENT_TIMEOUT_MIN_MS, Math.round(segMs)));
    if (c.hostPatterns && c.hostPatterns.length) {
        out.hostPatterns = c.hostPatterns.map((x) => ({ re: x.re instanceof RegExp ? x.re.source : String(x.re), web: x.web, apk: x.apk }));
    }
    if (c.hosts && Object.keys(c.hosts).length) {
        out.hosts = Object.fromEntries(Object.entries(c.hosts).map(([h, v]) => [h,
            { web: v.web, apk: v.apk, ...(v.webReferrer === ORIGIN ? { webReferrer: ORIGIN } : {}),
                ...(str(v.proxyReason) ? { proxyReason: v.proxyReason } : {}) }]));
    }
    return out;
}

function providersOf(extra) {
    const names = [...Object.keys(providerRoutes()), ...Object.keys(providerSurfaces()), ...(extra || [])]
        .map((p) => String(p).toLowerCase());
    return [...new Set(names)].sort();
}

/** The built-in table only (no remote): the APK's baked fallback. */
function builtInRoutesTable() {
    return Object.fromEntries(providersOf().map((p) => [p, entryOf(p, providerRoutes()[p], providerSurfaces()[p] || {}, null)]));
}

/**
 * The effective table after remote overrides. extraProviders: remote-only
 * names (the served `routes` keys); src: the selfheal config to read (default shared).
 */
function routesTable(extraProviders = [], src = null) {
    return Object.fromEntries(providersOf(extraProviders)
        .map((p) => [p, entryOf(p, routeConfig(p, src), surfaceFor(p, src), remoteEntry(p, src))]));
}

/** One provider's effective entry for the admin page, with `stale` after ROUTE_STALE_DAYS. */
function routeInfo(provider, now = Date.now()) {
    const p = String(provider || '').toLowerCase();
    const e = entryOf(p, routeConfig(p), surfaceFor(p), remoteEntry(p));
    const at = e.checkedAt ? Date.parse(e.checkedAt) : NaN;
    return { ...e, stale: !Number.isFinite(at) || now - at > ROUTE_STALE_DAYS * DAY_MS, staleAfterDays: ROUTE_STALE_DAYS };
}

function hasHeaders(s) {
    return Boolean(s && s.headers && typeof s.headers === 'object' && Object.keys(s.headers).length);
}

// Make a provider's rows playable: record url -> headers (for /hybrid/pair),
// proxy the rows that need it, and add direct fields where the config allows.
// deps: { enableProxy, processStreamsForProxy, rememberStreams, extractOriginalUrl? }
function routeStreams(streams, serverUrl, deps) {
    if (!Array.isArray(streams)) return streams;
    const { enableProxy, processStreamsForProxy, rememberStreams } = deps;
    const unwrap = deps.extractOriginalUrl
        || require('../../proxy/proxyServer').extractOriginalUrl;
    // BEFORE any rewriting: the proxied url has no headers attached.
    rememberStreams(streams);
    // enableProxy on: every row through the proxy. Off: only rows whose
    // upstream needs request headers (a browser cannot send them). Old
    // clients play `url`, so that rule is kept for `url`; the config decides
    // only whether a new client may skip it.
    const toProxy = (s) => s && typeof s === 'object' && typeof s.url === 'string' && !s.__noProxy
        && (enableProxy || hasHeaders(s));
    const counts = {};
    // The server record's own segment limit (segmentTimeoutMs), once per provider.
    const segMs = new Map();
    const segmentTimeoutOf = (p) => {
        const k = String(p || '').toLowerCase();
        if (!segMs.has(k)) segMs.set(k, k ? (routeInfo(k).segmentTimeoutMs || null) : null);
        return segMs.get(k);
    };
    const out = streams.map((s) => {
        if (!s || typeof s !== 'object') return s;
        if (s.__noProxy) { const { __noProxy, ...rest } = s; return rest; }
        if (!toProxy(s)) return s;
        const [proxied] = processStreamsForProxy([s], serverUrl);
        const inner = unwrap(s.url);
        const upstreamUrl = inner.url;
        const upstreamHeaders = hasHeaders(s) ? s.headers : inner.headers;
        const route = routeFor(s.provider, upstreamUrl);
        // Measured proxy-only: the APK must not try direct (DirectRoute.kt).
        if (route.apk === PROXY) route.proxyOnly = true;
        const { headers, ...rest } = proxied;
        // A server with its own segment limit: the web player waits that long
        // for this row (web/lib/player/segmentLimit.js; the app reads the same
        // value from the route table), and the proxied url carries it signed so
        // the proxy waits too (lib/routing/segmentWait.js).
        const seg = segmentTimeoutOf(s.provider);
        if (seg) route.segmentTimeoutMs = seg;
        const row = { ...rest, route };
        if (seg && typeof row.url === 'string' && /\/(m3u8-proxy|ts-proxy)\?/.test(row.url)) row.url += waitParam(seg, upstreamUrl);
        if (route.web === DIRECT || route.apk === DIRECT) {
            row.directUrl = upstreamUrl;
            row.directHeaders = { ...(upstreamHeaders || {}) };
        }
        const k = `${s.provider || '?'}:${route.web}/${route.apk}`;
        counts[k] = (counts[k] || 0) + 1;
        return row;
    });
    const keys = Object.keys(counts);
    if (keys.length) {
        console.log(`[route] ${keys.map((k) => `${k}=${counts[k]}`).join(' ')} `
            + `(web/apk; url stays proxied, directUrl when direct) of ${streams.length} row(s)`);
    }
    return out;
}

module.exports = { get PROVIDER_ROUTES() { return providerRoutes(); }, get PROVIDER_SURFACES() { return providerSurfaces(); }, ROUTE_STALE_DAYS, builtInRoutesTable, routesTable, routeInfo, routeFor, routeStreams, surfaceAllows, surfaceOf, surfaceOnDevice, DIRECT, PROXY };
