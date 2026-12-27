const { getDetails } = require('../utils/tmdb');
const { getStore, mediaIdentityOf } = require('../utils/store');
const { canonicalLanguage, textLanguage } = require('../utils/streamSchema');
const hlsManifest = require('../lib/media/hlsManifest');
const {
    normalizeTitle: normaliseTitle,
    looseTitle: loosenTitle,
    searchSpellings,
    isPrefixWithSuffixNoise,
    sameJoined,
    otherNames,
} = require('../utils/titleMatch');
const { fitsRuntime } = require('../lib/media/filmIdentity');

// V3 also invalidates false-complete results from decorated season labels.
// Metadata retains pagination cursors and separates catalog labels from audio.
// Old persisted answers must not hide pages/languages until their week-long TTL.
const CACHE_VERSION = '3';
const STREAM_CACHE_TTL = 25 * 60 * 1000;
// Short cooldown for empty/failed lookups so a transient throttle does not
// masquerade as a lasting "no streams" answer, and so repeated page loads
// stop re-probing a provider that is currently refusing us.
const EMPTY_CACHE_TTL = Number(process.env.NETMIRROR_EMPTY_TTL_MS) || 90 * 1000;
// 'disney' was here too, but PLATFORM_MAP gave it the same `ott: 'hs'` as
// hotstar, and `ott` is the only thing that varies between platform requests
// (newTvHeaders). It searched the same endpoint with the same headers for the
// same title and returned the same rows - three extra requests per lookup, for
// a provider that rate limits per IP. Dropped (2026-11-20, N4).
const PLATFORM_ORDER = ['netflix', 'primevideo', 'hotstar'];

const UA_POOL = [
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36 Edg/122.0.0.0',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_4_1) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4.1 Safari/605.1.15',
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:124.0) Gecko/20100101 Firefox/124.0',
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.6367.82 Mobile Safari/537.36'
];
const ACCEPT_LANG_POOL = [
    'en-US,en;q=0.9',
    'en-GB,en;q=0.9',
    'en-IN,en;q=0.9,hi;q=0.7',
    'en-US,en;q=0.8,es;q=0.5'
];
let uaIndex = 0;
let langIndex = 0;

function nextUA() { return UA_POOL[uaIndex++ % UA_POOL.length]; }
function nextLang() { return ACCEPT_LANG_POOL[langIndex++ % ACCEPT_LANG_POOL.length]; }

// Resolve this provider's hosts over DNS-over-HTTPS.
//
// ACT Broadband answers net27.cc with its own block server (49.205.171.201,
// `403 Court Orders`), and intercepts port 53 so naming @1.1.1.1 does not help
// either. Measured 2026-09-23: every request here failed with ECONNRESET in
// ~60ms, which surfaced as `Netflix direct failed: fetch failed` and 0 streams
// on every title - the provider looked dead when only the NAME was wrong.
//
// Scoped to this module with a local dispatcher rather than
// setGlobalDispatcher, so no other provider's DNS behaviour changes.
const { Agent } = require('undici');
const { dohLookup, isNxdomain, markNxdomain } = require('../utils/dohResolver');
const { probeAudioTracks } = require('../lib/media/mp4AudioProbe');

// Long keep-alive: on the prod VM (Hostinger AS47583) a middlebox resets most
// TLS handshakes whose SNI names a mirror. Measured 2026-11-15 from the VM:
// 9 of 12 `curl https://net27.cc/` attempts got "Connection reset by peer",
// while SNI cloudflare.com to the same IP always connected. A handshake that
// gets through is fine afterwards, so keep it open and reuse it.
const dohAgent = new Agent({
    connect: { lookup: dohLookup },
    keepAliveTimeout: 60 * 1000,
    keepAliveMaxTimeout: 10 * 60 * 1000,
});

// Connection-level failures that a fresh attempt can get past. Each fails in
// ~60ms, so a few retries cost little. A bad certificate is never accepted:
// the retry opens a new connection and verifies again.
const RETRYABLE_CONN = new Set([
    'ECONNRESET', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT',
    'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
]);
const CONN_RETRIES = Number(process.env.NETMIRROR_CONN_RETRIES) || 5;

// Every fetch in this file goes through here so a new call site cannot quietly
// skip the resolver and start failing again.
async function nmFetch(url, options = {}, fetchImpl = fetch) {
    let lastErr;
    for (let attempt = 0; attempt < CONN_RETRIES; attempt++) {
        if (options.signal && options.signal.aborted) break;
        try {
            return await fetchImpl(url, { dispatcher: dohAgent, ...options });
        } catch (err) {
            lastErr = err;
            const code = err && err.cause && err.cause.code;
            if (!RETRYABLE_CONN.has(code)) throw err;
        }
    }
    throw lastErr;
}

// N7: every NetMirror call asks utils/netmirrorGuard first (cool-down, newtv
// block, call budget), and every good answer is kept there while it is valid.
// The old in-memory streamCache lives in the guard now, so it survives a
// restart too.
const { guard } = require('../utils/netmirrorGuard');
const { createNewTvSession } = require('../utils/netmirrorSession');
const { urlExpiresAt, earliestStreamExpiry } = require('../lib/urlExpiry');

const GATE_REASON = {
    NM_BUDGET: 'netmirror-budget',
    NM_THROTTLED: 'netmirror-throttled',
    NEWTV_BLOCKED: 'netmirror-newtv-blocked',
};
// Our own empty request budget, with no rows: a skip, not a provider failure.
// apiServer counts no breaker miss for an error marked selfImposed (APK twin:
// NetmirrorSkip, a SelfImposedSkip). Other errors pass through unchanged.
function markBudgetSkip(err, reason) {
    if (reason === GATE_REASON.NM_BUDGET) err.selfImposed = true;
    return err;
}
function gateError(code) {
    const e = new Error(GATE_REASON[code]);
    e.code = code;
    e.gate = true;
    return e;
}

// Why the next newtv call would not be sent, or null. Order matters: a block
// or a cool-down must not spend a budget token.
function newtvSkipCode(authenticated = false) {
    if (guard.newtvBlockedMs()) return 'NEWTV_BLOCKED';
    if (guard.coolingMs()) return 'NM_THROTTLED';
    if (guard.tokens(authenticated) < 1) return 'NM_BUDGET';
    return null;
}

// Every newtv request (checknewtv, search, post, player, episodes) goes
// through here. Never waits for a token: an empty bucket skips at once so the
// /api/streams answer is never held up by the budget.
async function newtvFetch(url, options) {
    const authenticated = Boolean(new Headers(options?.headers).get('usertoken'));
    const skip = newtvSkipCode(authenticated);
    if (skip) throw gateError(skip);
    if (!guard.take(authenticated)) throw gateError('NM_BUDGET');
    let kind = 'newtv';
    try { kind = new URL(url).pathname.split('/').pop() || kind; } catch { /* keep */ }
    console.log(`[netmirror] call newtv ${kind} mode=${authenticated ? 'authenticated' : 'anonymous'} tokens-left=${guard.tokens(authenticated)}`);
    const response = await nmFetch(url, options);
    if (response.status === 429) {
        guard.throttleOpen('http-429');
        throw gateError('NM_THROTTLED');
    }
    return response;
}

const inflight = new Map();
let resolvedApiUrl = '';
// The newtv api base used to be cached for the life of the process, so a
// rotated base stayed pinned until a restart. Ported from ott's
// resolveApiBase: recheck after a TTL, and drop it after 2 consecutive search
// failures so the next resolve asks checknewtv.php again (ONE request).
const NEWTV_API_TTL_MS = Number(process.env.NETMIRROR_NEWTV_API_TTL_MS) || 10 * 60 * 1000;
const NEWTV_MAX_FAILURES = 2;
let resolvedApiAt = 0;
let newTvFailures = 0;

// `err` marked memoReplay is a refusal already counted on its real request.
function noteNewTvFailure(err) {
    if (!resolvedApiUrl || (err && (err.memoReplay || err.gate))) return;
    newTvFailures += 1;
    if (newTvFailures >= NEWTV_MAX_FAILURES) {
        console.log(`[NetMirror] newtv api ${resolvedApiUrl} failed ${newTvFailures}x - rediscovering on next resolve`);
        resolvedApiUrl = '';
        resolvedApiAt = 0;
        newTvFailures = 0;
    }
}

function noteNewTvOk() { newTvFailures = 0; }

const NEW_TV_DOMAINS = [
    'aHR0cHM6Ly9tb2JpbGVkZXRlY3RzLmNvbQ==',
    'aHR0cHM6Ly9tb2JpbGVkZXRlY3QuYXBw',
    'aHR0cHM6Ly9tb2JpZGV0ZWN0LmFydA==',
    'aHR0cHM6Ly9tb2JpZGV0ZWN0LmNj',
    'aHR0cHM6Ly9tb2JpZGV0ZWN0LmNsaWNr',
    'aHR0cHM6Ly9tb2JpZGV0ZWN0Lmluaw==',
    'aHR0cHM6Ly9tb2JpZGV0ZWN0LmxpdmU=',
    'aHR0cHM6Ly9tb2JpZGV0ZWN0LnBybw==',
    'aHR0cHM6Ly9tb2JpZGV0ZWN0LnNob3A=',
    'aHR0cHM6Ly9tb2JpZGV0ZWN0LnNpdGU=',
    'aHR0cHM6Ly9tb2JpZGV0ZWN0LnNwYWNl',
    'aHR0cHM6Ly9tb2JpZGV0ZWN0LnN0b3Jl',
    'aHR0cHM6Ly9tb2JpZGV0ZWN0LnZpcA==',
    'aHR0cHM6Ly9tb2JpZGV0ZWN0Lndpa2k=',
    'aHR0cHM6Ly9tb2JpZGV0ZWN0Lnh5eg==',
    'aHR0cHM6Ly9tb2JpZGV0ZWN0cy5hcnQ=',
    'aHR0cHM6Ly9tb2JpZGV0ZWN0cy5jYw==',
    'aHR0cHM6Ly9tb2JpZGV0ZWN0cy5pbmZv',
    'aHR0cHM6Ly9tb2JpZGV0ZWN0cy5pbms=',
    'aHR0cHM6Ly9tb2JpZGV0ZWN0cy5saXZl',
    'aHR0cHM6Ly9tb2JpZGV0ZWN0cy5wcm8=',
    'aHR0cHM6Ly9tb2JpZGV0ZWN0cy5zdG9yZQ==',
    'aHR0cHM6Ly9tb2JpZGV0ZWN0cy50b3A=',
    'aHR0cHM6Ly9tb2JpZGV0ZWN0cy54eXo='
];

const PLATFORM_MAP = { netflix: { ott: 'nf' }, primevideo: { ott: 'pv' }, hotstar: { ott: 'hs' } };

// Spacing between platform chains. newtv rate limits per IP and answers an
// over-limit request with HTTP 200 and a substituted video, or eventually with
// nothing at all, so pacing is correctness here and not just politeness.
const PLATFORM_GAP_MS = Number(process.env.NETMIRROR_PLATFORM_GAP_MS) || 1200;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The direct API lives behind a rotating set of mirror domains, and which one
// answers changes without notice. Measured 2026-09-23: net27.cc, netfree.cc and
// iosmirror.cc all resolve to the same origin, while net30.cc had already been
// re-parked as a "Coming Soon" page - so a single hardcoded host is a provider
// that dies silently the next time the operators move.
//
// Ordered; the first that answers wins and is remembered for the process.
// iosmirror.cc left 2026-12-19: NXDOMAIN (Cloudflare DoH Status 3, VM dig).
// A mirror that goes NXDOMAIN later is skipped by withMirror on its own.
const DEFAULT_API_MIRRORS = ['https://net27.cc', 'https://netfree.cc', 'https://net79.cc'];
const selfheal = require('../lib/selfheal/config');
// Env first, then config netmirror.webMirrors, then today's list. Read per call;
// the walk itself (when and how often) is unchanged.
function apiMirrors() {
    return (process.env.NETMIRROR_API_BASE
        ? [process.env.NETMIRROR_API_BASE]
        : selfheal.cfg('netmirror', 'webMirrors', DEFAULT_API_MIRRORS))
        .map((u) => u.replace(/\/$/, ''));
}

let liveMirror = null;

function apiBase() {
    return liveMirror || apiMirrors()[0];
}

/**
 * Call `build(base)` against each mirror until one returns a usable response.
 *
 * A mirror that is DNS-poisoned or parked fails fast (ECONNRESET in ~60ms on
 * ACT, or a 404/HTML page), so walking the list costs little and means the
 * provider survives an operator moving domains.
 */
function mirrorHost(base) {
    try { return new URL(base).hostname; } catch { return ''; }
}

// A plain ENOTFOUND (system resolver, no DoH Status 3) may be transient: the
// mirror is skipped only this long (review 2026-12-19 finding 8).
const TRANSIENT_SKIP_MS = 60 * 1000;
const transientSkip = new Map(); // host -> until
function transientlySkipped(host) {
    const until = transientSkip.get(host);
    if (until === undefined) return false;
    if (until > Date.now()) return true;
    transientSkip.delete(host);
    return false;
}

async function withMirror(build) {
    const all = apiMirrors();
    // A mirror whose name does not exist (NXDOMAIN, utils/dohResolver) is
    // skipped until its window ends. When every mirror is marked, all are
    // still tried: a stale mark must not take the provider down.
    const alive = all.filter((m) => !isNxdomain(mirrorHost(m)) && !transientlySkipped(mirrorHost(m)));
    const mirrors = alive.length ? alive : all;
    const order = liveMirror && mirrors.includes(liveMirror)
        ? [liveMirror, ...mirrors.filter((m) => m !== liveMirror)]
        : mirrors;
    let lastErr = null;
    for (const base of order) {
        try {
            const out = await build(base);
            if (out !== null && out !== undefined) {
                if (liveMirror !== base) {
                    console.log(`[NetMirror] using mirror ${base}`);
                    liveMirror = base;
                }
                return out;
            }
        } catch (err) {
            lastErr = err;
            console.log(`[NetMirror] mirror ${base} failed: ${err.cause?.code || err.message}`);
            const code = err.cause?.code || err.code;
            if (code === 'ENOTFOUND') {
                // 6 h only on a confirmed NXDOMAIN (DoH Status 3 sets
                // nxdomain); any other ENOTFOUND is a short skip.
                if (err.cause?.nxdomain === true || err.nxdomain === true) markNxdomain(mirrorHost(base));
                else {
                    if (transientSkip.size >= 64) transientSkip.delete(transientSkip.keys().next().value);
                    transientSkip.set(mirrorHost(base), Date.now() + TRANSIENT_SKIP_MS);
                }
                if (liveMirror === base) liveMirror = null;
            }
        }
    }
    if (lastErr) throw lastErr;
    return null;
}

function streamReferer() {
    return process.env.NETMIRROR_STREAM_REFERER || 'https://videodownloader.site/';
}

function newTvHeaders(ott, extra = {}) {
    return {
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'Pragma': 'no-cache',
        'Expires': '0',
        'X-Requested-With': 'NetmirrorNewTV v1.0',
        'Accept': 'application/json, text/plain, */*',
        'Ott': ott,
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:136.0) Gecko/20100101 Firefox/136.0 /OS.GatuNewTV v1.0',
        'Accept-Language': nextLang(),
        ...extra
    };
}

async function resolveNewTvApi() {
    if (resolvedApiUrl && Date.now() - resolvedApiAt < NEWTV_API_TTL_MS) return resolvedApiUrl;
    resolvedApiUrl = '';
    newTvFailures = 0;
    const custom = (process.env.NEWTV_DOMAINS || '')
        .split(',')
        .map((value) => value.trim().replace(/\/$/, ''))
        .filter(Boolean);
    // Env first, then config netmirror.domains (built-in = this same list),
    // then today's encoded list. Same loop, same stop rules.
    const domains = [
        ...custom,
        ...selfheal.cfg('netmirror', 'domains',
            NEW_TV_DOMAINS.map((value) => Buffer.from(value, 'base64').toString('utf8')))
            .map((value) => String(value).replace(/\/$/, '')),
    ];

    for (const domain of domains) {
        try {
            const response = await newtvFetch(`${domain}/checknewtv.php`, {
                headers: { ...newTvHeaders('nf') },
                signal: AbortSignal.timeout(10000)
            });
            const data = await response.json();
            if (data.token_hash) {
                const decoded = new URL(Buffer.from(data.token_hash, 'base64').toString('utf8'));
                if (decoded.protocol !== 'https:' || decoded.username || decoded.password) continue;
                resolvedApiUrl = decoded.href.replace(/\/$/, '');
                resolvedApiAt = Date.now();
                return resolvedApiUrl;
            }
        } catch (err) {
            // A gate (block, cool-down, budget) stops discovery: walking the
            // other domains would spend more of the same budget.
            if (err && err.gate) throw err;
            // Otherwise try the next rotating discovery domain.
        }
    }
    throw new Error('NetMirror NewTV API discovery failed');
}

// An upstream failure (HTTP error, timeout, throttle) is "unknown", not
// "this title has no streams". Rows carry the reason as `upstreamError` so
// getNetmirrorStreams can keep it out of the long caches and the aggregator
// does not cache it as empty (providers/registry.js).
function failure(reason, rows = []) {
    return Object.assign(rows, { upstreamError: String(reason) });
}

async function fetchNetflix(tmdbId, type, title, season, episode) {
    // True once a mirror answered with a well-formed "no" (ok:false). Without
    // one, a null from withMirror means every mirror failed with an HTTP error.
    let answeredNo = false;
    let lastStatus = null;
    try {
        // Resolved per attempt: withMirror may settle on a different mirror than
        // the one this call started with, and the Referer and caption URLs below
        // must match whichever host actually answered.
        let base = apiBase();
        let throttled = false;
        const data = await withMirror(async (candidate) => {
            // The mirrors are one origin: after a 429 (or any open cool-down)
            // the rest are not asked.
            if (guard.coolingMs()) { throttled = true; return null; }
            const url = type === 'series'
                ? `${candidate}/api/embed-tmdb/${tmdbId}?type=tv&se=${season}&ep=${episode}`
                : `${candidate}/api/embed-tmdb/${tmdbId}`;
            console.log('[netmirror] call embed-tmdb');
            const response = await nmFetch(url, {
                headers: {
                    Accept: 'application/json, text/plain, */*',
                    Referer: `${candidate}/`,
                    'User-Agent': nextUA(),
                    'Accept-Language': nextLang()
                },
                signal: AbortSignal.timeout(20000)
            });
            if (response.status === 429) {
                guard.throttleOpen('http-429');
                throttled = true;
                return null;
            }
            if (!response.ok) { lastStatus = response.status; return null; } // null = try the next mirror
            const body = await response.json();
            if (body.ok !== true) { answeredNo = true; return null; }
            base = candidate;
            return body;
        });
        if (!data) {
            if (throttled) return failure(GATE_REASON.NM_THROTTLED);
            if (answeredNo) return [];
            return failure(`netflix: every mirror failed (last HTTP ${lastStatus})`);
        }
        const subtitles = (data.captions || []).flatMap((caption, index) => {
            if (!caption.url) return [];
            return [{
                id: `netflix-${index}-${caption.lang || 'en'}`,
                url: caption.url.startsWith('/') ? `${base}${caption.url}` : caption.url,
                lang: caption.lang || 'en',
                label: caption.name || 'English'
            }];
        });
        const headers = { Referer: streamReferer(), 'User-Agent': nextUA() };

        // Read the audio language OUT OF THE FILE.
        //
        // /api/embed-tmdb/ returns {url, resolution, size} and nothing about
        // audio, so every stream from this path used to reach the player with
        // languages:[] - no audio menu entry, and invisible to the canonical
        // Telugu-first sort. The tag was there all along. Measured 2026-09-23:
        //
        //   628241 Ala Vaikunthapurramuloo  aac language=tel   reported []
        //   912649 Venom: The Last Dance    aac language=eng   reported []
        //
        // One probe per DISTINCT file: these rungs are the same cut at
        // different resolutions, so they share an audio track, and probing the
        // smallest one answers for all of them. See lib/media/mp4AudioProbe.js
        // for why this does not download the film.
        // The probe BLOCKS on purpose.
        //
        // /api/embed-tmdb/ returns {url, resolution, size} and no audio data,
        // so ffprobe reading the mp4's moov atom is the only source of truth
        // for what language this file actually carries. Measured 2026-09-23:
        // 7330-9226ms cold, ~0ms warm (30min cache, lib/media/mp4AudioProbe.js).
        //
        // A non-blocking version was tried and REVERTED. It returned the
        // streams immediately and warmed the cache in the background, which cut
        // NetMirror to ~4s but shipped languages:[] on the request the viewer
        // actually sees - the Telugu tag this probe exists to find. Losing
        // audio information to save a few seconds is the wrong trade: an
        // unlabelled stream is invisible to the language-first ranking, so the
        // viewer does not get a slower Telugu result, they get no Telugu result.
        //
        // Cost is bounded by the registry deadline (PROVIDER_DEADLINE_MS) and
        // paid once per file per 30 minutes.
        const withAudio = async (entries) => {
            if (!entries.length) return entries;
            const smallest = entries.reduce((a, b) =>
                (Number(b.__size) || Infinity) < (Number(a.__size) || Infinity) ? b : a);
            const audio = await probeAudioTracks(smallest.url, headers).catch(() => []);
            const languages = [...new Set(audio.map((t) => t.language).filter(Boolean))];
            return entries.map(({ __size, ...e }) => ({
                ...e,
                ...(audio.length ? { audio } : {}),
                ...(languages.length ? { languages } : {}),
            }));
        };

        const streams = (data.streams || []).filter((stream) => stream.url).map((stream) => ({
            name: 'NetMirror | Netflix',
            netmirrorCatalog: 'Netflix',
            title: `${title}\n${stream.resolution ? `${stream.resolution}p` : 'Auto'}`,
            url: stream.url,
            quality: stream.resolution ? `${stream.resolution}p` : 'Auto',
            provider: 'NetMirror',
            headers,
            __size: stream.size,
            ...(subtitles.length ? { subtitles } : {})
        }));
        if (streams.length) return withAudio(streams);
        if (!data.mp4) return [];
        return withAudio([{
            name: 'NetMirror | Netflix',
            netmirrorCatalog: 'Netflix',
            title: `${title}\nAuto`,
            url: data.mp4,
            quality: 'Auto',
            provider: 'NetMirror',
            headers,
            ...(subtitles.length ? { subtitles } : {})
        }]);
    } catch (error) {
        console.log(`[NetMirror] Netflix direct failed: ${error.message}`);
        return failure(`netflix: ${error.message}`);
    }
}

function parseNumber(value) {
    if (!value) return null;
    const parsed = parseInt(String(value).match(/\d+/)?.[0] || '', 10);
    return Number.isFinite(parsed) ? parsed : null;
}

// The APK selects seasons by item.s and requests item.id. Pages can change
// BOTH nextPageSeason and nextPage; neither season positions nor page+1 are
// stable identifiers. Stop on the requested episode instead of enumerating a
// whole show and spending the remaining request budget unnecessarily.
async function getEpisodes(api, showId, postData, config, memo, wantedSeason, wantedEpisode) {
    const result = [];
    const seasons = Array.isArray(postData.season) ? postData.season.filter(Boolean) : [];
    const seasonNumber = (item, index) => parseNumber(item.s) ?? parseNumber(item.sNum) ?? index + 1;
    const selectedIndex = seasons.findIndex((item) => item.selected === true || item.selected === 1 || item.selected === '1');
    const selected = selectedIndex >= 0 ? seasons[selectedIndex] : null;
    const selectedNumber = selected ? seasonNumber(selected, selectedIndex) : null;
    const wantedIndex = seasons.findIndex((item, index) => seasonNumber(item, index) === wantedSeason);
    const wanted = wantedIndex >= 0 ? seasons[wantedIndex] : null;
    const add = (data, fallbackSeason) => {
        for (const episode of Array.isArray(data?.episodes) ? data.episodes : []) {
            if (!episode) continue;
            result.push({ id: episode.id, s: parseNumber(episode.sNum) ?? fallbackSeason,
                ep: parseNumber(episode.ep) ?? parseNumber(episode.epNum) });
        }
    };
    const found = () => result.some((ep) => ep.s === wantedSeason && ep.ep === wantedEpisode);
    add(postData, selectedNumber);
    if (found()) return result;

    let data = postData;
    let currentSeasonId = selected?.id || postData.nextPageSeason;
    let currentSeasonNumber = selectedNumber;
    if (wanted && selectedNumber !== wantedSeason) {
        currentSeasonId = wanted.id;
        currentSeasonNumber = wantedSeason;
        data = await newTvJson(memo, config.ott,
            `/newtv/episodes.php?id=${encodeURIComponent(currentSeasonId)}`);
        if (data === null) return result;
        add(data, currentSeasonNumber);
        if (found()) return result;
    } else if (selectedNumber !== null && selectedNumber !== wantedSeason) {
        // No matching season in the supplied list: do not play the selected
        // season's episode as if it belonged to the requested one.
        return result;
    }

    const cursors = new Set();
    while (data && (data.nextPageShow === true || Number(data.nextPageShow) === 1)) {
        const nextId = data.nextPageSeason || currentSeasonId;
        // Older responses omit nextPage on the post's first page; its one
        // supported continuation is page2. Later pages must supply a cursor.
        const nextPage = data.nextPage ?? (data === postData ? 2 : null);
        if (!nextId || nextPage === null || nextPage === undefined || nextPage === '') {
            throw new Error('NetMirror episode pagination cursor missing');
        }
        const cursor = `${nextId}|${nextPage}`;
        if (cursors.has(cursor)) throw new Error('NetMirror episode pagination cursor repeated');
        cursors.add(cursor);
        data = await newTvJson(memo, config.ott,
            `/newtv/episodes.php?id=${encodeURIComponent(nextId)}&page=${encodeURIComponent(nextPage)}`);
        if (data === null) return result;
        currentSeasonId = nextId;
        add(data, currentSeasonNumber);
        if (found()) return result;
    }
    return result;
}

// NetMirror's search returns loose matches, and taking searchResult[0] blindly
// has handed back an entirely different film: a request for RRR resolved to a
// title whose media id belonged to another movie. Compare normalised titles and
// skip the platform rather than serve the wrong picture.

// Transliteration of the same name differs by one doubled vowel far more often
// than it differs in any other way: TMDB's "Bāhubali" deaccents to "bahubali"
// while the catalogue row reads "Baahubali", and "Raajakumara"/"Rajakumara" and
// "Naanu"/"Nanu" behave the same. Collapsing runs of the same vowel makes those
// compare equal. Used ONLY as a fallback after the strict compare, so it can
// never turn a strict match into a different film.

// NetMirror models dubs as SEPARATE catalogue rows carrying the language in
// the title - "Master (Telugu)", "Jawan: Telugu Extended Cut" - rather than as
// selectable audio tracks inside one file the way CastleTV does. Exact equality
// therefore discarded every language row: normaliseTitle('RRR (Hindi)') is
// 'rrr hindi', which never equals 'rrr'. Strip a trailing language marker so
// those rows match their base title, and keep what was stripped as a label.
const LANG_WORDS = ['Hindi', 'Telugu', 'Tamil', 'Malayalam', 'Kannada', 'English',
    'Bengali', 'Marathi', 'Punjabi', 'Gujarati', 'Urdu', 'Odia', 'Assamese', 'Bhojpuri'];
const LANG_ALT = LANG_WORDS.join('|');

function titleCase(word) {
    const w = String(word);
    return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
}

function splitTitleLanguage(value) {
    const raw = String(value || '').trim();
    // "Jawan: Telugu Extended Cut" / "Jawan: Extended Cut"
    let m = raw.match(new RegExp('^(.*?):\\s*(?:(' + LANG_ALT + ')\\s+)?(.*(?:Cut|Version|Edition))$', 'i'));
    if (m) return { base: m[1].trim(), language: m[2] ? titleCase(m[2]) : null };
    // "RRR (Hindi)"
    m = raw.match(new RegExp('^(.*?)\\s*\\((' + LANG_ALT + ')\\)\\s*$', 'i'));
    if (m) return { base: m[1].trim(), language: titleCase(m[2]) };
    // "Movie - Telugu"
    m = raw.match(new RegExp('^(.*?)\\s*[-\u2013]\\s*(' + LANG_ALT + ')\\s*$', 'i'));
    if (m) return { base: m[1].trim(), language: titleCase(m[2]) };
    return { base: raw, language: null };
}

// Every catalogue row whose BASE title matches, untagged rows first. Untagged
// first is deliberate: measured across 71 popular Indian titles, the rows that
// carried a real multi-audio manifest were the ones WITHOUT a language in the
// title, while 42 of 49 language-tagged rows resolved to a shared placeholder
// file (files/220884, seen under unrelated films). The tagged rows are still
// worth returning as extra options, just never as the primary pick.
function pickSearchMatches(results, wantedTitle, { exact = false } = {}) {
    const wanted = normaliseTitle(wantedTitle);
    if (!wanted) return [];
    const rows = (results || [])
        .filter((item) => item && item.id)
        .map((item) => {
            const split = splitTitleLanguage(item.t || item.title);
            return { item, language: split.language, base: split.base };
        });

    const strict = rows
        .filter((row) => normaliseTitle(row.base) === wanted)
        .sort((a, b) => (a.language ? 1 : 0) - (b.language ? 1 : 0));

    if (strict.length) return strict;

    // Nothing matched exactly. Retry on the loosened spelling - "Baahubali"
    // against TMDB's deaccented "Bahubali" - before giving up.
    const loose = loosenTitle(wantedTitle);
    const loosened = rows
        .filter((row) => loosenTitle(row.base) === loose)
        .sort((a, b) => (a.language ? 1 : 0) - (b.language ? 1 : 0));
    if (loosened.length) return loosened;

    // Last pass: the catalogue may omit a sequel suffix TMDB carries, listing
    // "Devara" where TMDB says "Devara: Part 1". isPrefixWithSuffixNoise allows
    // only that - a whole-word prefix whose remainder is part/chapter noise -
    // so a row that drops a real title word still loses to no match. Never for
    // an other name (`exact`): "Pushpa Raj" must not find "Pushpa Raj 2".
    const prefixed = exact ? [] : rows
        .filter((row) => isPrefixWithSuffixNoise(normaliseTitle(row.base), wanted)
            || isPrefixWithSuffixNoise(loosenTitle(row.base), loose))
        .sort((a, b) => (a.language ? 1 : 0) - (b.language ? 1 : 0));
    if (prefixed.length) return prefixed;

    // Same title with its spaces ignored: "Aakasamlo Oka Tara" is "Aakasam Lo
    // Oka Tara" (Telugu joins words freely). Exact letters, 4 or more.
    return rows
        .filter((row) => sameJoined(row.base, wantedTitle))
        .sort((a, b) => (a.language ? 1 : 0) - (b.language ? 1 : 0));
}

// TMDB may hold only an English title while the catalogue lists the romanised
// name (1322273 "A STAR IN THE SKY" / "Aakasam Lo Oka Tara", 2026-12-25).
// newtv throttles bursts and a throttle poisons later lookups (CLAUDE.md rule
// 5), so one lookup asks at most ONE other name, the best-ranked, in ONE search
// on the first catalogue whose title search succeeded and found nothing. Films
// only. masterMatchesTitle is unchanged: it proves the master's video is the
// catalogue id, whichever name found that id.
const OTHER_NAME_MIN_TOKENS = 3; // search + post + player
function otherNameContext(details, type) {
    if (type !== 'movie') return null;
    const name = otherNames(details)[0];
    if (!name) return null;
    const runtimeMin = Number(details && details.runtime);
    return { name, used: false, runtimeSec: runtimeMin > 0 ? runtimeMin * 60 : null,
        language: canonicalLanguage((details && details.original_language) || '') || null };
}

// Spend the lookup's one other-name search, or null: already spent, a block
// or cool-down is open, or the budget cannot pay for search + post + player.
// Throws like any newtv call: a failed search is an error, not "not listed".
async function searchOtherName(ctx, memo, ott) {
    if (!ctx) return null;
    if (ctx.used) return ctx.ott === ott ? ctx.matches : null; // the Netflix label lookup's answer, reused
    if (guard.newtvBlockedMs() || guard.coolingMs() || guard.tokens(false) < OTHER_NAME_MIN_TOKENS) return null;
    ctx.used = true;
    ctx.ott = ott;
    ctx.matches = null;
    const searchData = await newTvJson(memo, ott, `/newtv/search.php?s=${encodeURIComponent(ctx.name)}`);
    if (searchData === null) return null;
    noteNewTvOk();
    const matches = pickSearchMatches(searchData.searchResult || [], ctx.name, { exact: true });
    ctx.matches = matches.length ? matches.map((m) => ({ ...m, byOtherName: ctx })) : null;
    return ctx.matches;
}

/** "2h 39m" / "159m" / "2h" -> seconds, or null. */
function runtimeSecOfPost(value) {
    const t = String(value || '');
    const h = /(\d+)\s*h/i.exec(t);
    const m = /(\d+)\s*m/i.exec(t);
    const sec = (h ? Number(h[1]) * 3600 : 0) + (m ? Number(m[1]) * 60 : 0);
    return sec > 0 ? sec : null;
}

// A post found by an other name must state a year within one of TMDB's AND
// prove the film: its runtime fits TMDB's, or (runtime unknown on one side)
// it lists the film's original language. A year alone is not proof.
function otherNameProof(match, post, year) {
    const ctx = match && match.byOtherName;
    if (!ctx) return { ok: true };
    const postYear = Number(String((post && post.year) || '').slice(0, 4));
    if (!year || !(postYear > 1900) || Math.abs(postYear - year) > 1) return { ok: false, why: `year ${postYear || 'none'} vs ${year}` };
    const sec = runtimeSecOfPost(post.runtime);
    if (sec && ctx.runtimeSec) {
        return fitsRuntime(sec, ctx.runtimeSec) ? { ok: true, why: 'runtime' } : { ok: false, why: `runtime ${sec}s vs ${ctx.runtimeSec}s` };
    }
    const langs = (Array.isArray(post.lang) ? post.lang : []).map((e) => e && canonicalLanguage(String(e.l || '')));
    if (ctx.language && langs.includes(ctx.language)) return { ok: true, why: 'language' };
    return { ok: false, why: 'no runtime or language evidence' };
}

// Progressively looser search spellings for one TMDB title. Deduplicated and
// ordered most-faithful first; the caller stops at the first one that matches,
// so a title that works as-is costs exactly one request as before.

// True when the master's VIDEO rungs really belong to `wantedId`. A master that
// serves its video from a different file id is the placeholder described above.
// Network failure returns true: this is a guard against a known decoy, not a
// general validator, and a flaky fetch must not drop a working stream.
//
// `seen`, when given, receives the fetched master text as `seen.body`, so the
// caller can read the audio renditions without a second request.
async function masterMatchesTitle(masterUrl, wantedId, referer, seen) {
    try {
        const resp = await nmFetch(masterUrl, {
            headers: { Referer: referer || '', 'User-Agent': newTvHeaders('nf')['User-Agent'],
                'X-Requested-With': 'NetmirrorNewTV v1.0' },
            signal: AbortSignal.timeout(12000),
        });
        if (!resp.ok) return true;
        const body = await resp.text();
        if (seen) seen.body = body;
        if (!/#EXT-X-STREAM-INF/i.test(body)) return true;

        // Only the lines that are URIs (a variant) rather than tags (audio and
        // subtitle renditions carry their id in a URI="" attribute instead).
        const videoIds = new Set();
        for (const raw of body.split(/\r?\n/)) {
            const line = raw.trim();
            if (!line || line.startsWith('#')) continue;
            // The whole path segment: Prime Video ids mix letters and digits ("0QH32UG7...").
            const m = line.match(/files\/([^/?#\s]+)/);
            if (m) videoIds.add(m[1]);
        }
        if (!videoIds.size) return true;

        const want = String(wantedId);
        if (videoIds.has(want)) {
            // Proof of a real master: this is what closes a cool-down.
            if (seen) seen.real = true;
            return true;
        }
        console.log(`[NetMirror] master for ${want} serves video from ${[...videoIds].join(',')}`);
        return false;
    } catch {
        return true;
    }
}

// The audio renditions a NetMirror master really lists (#EXT-X-MEDIA
// TYPE=AUDIO with a URI), one {language} each, in master order.
//
// These are what make the row an audio DONOR for /hybrid/pair: without
// audio[] and selectableAudio the web called the row a "substitute" and never
// offered its Telugu over another provider's picture (docs/PENDING-WORK.md H5).
// The language comes from LANGUAGE, else from NAME ("[4] Telugu"), else - for
// a lone rendition - from post.php's single language. A track nothing names
// keeps a null language rather than a guessed one.
function audioFromMaster(body, postLangs = []) {
    const out = [];
    for (const raw of String(body || '').split(/\r?\n/)) {
        const line = raw.trim();
        if (!line.startsWith('#EXT-X-MEDIA:') || !/TYPE=AUDIO/i.test(line)) continue;
        if (!/URI="[^"]+"/.test(line)) continue;
        const code = (line.match(/LANGUAGE="([^"]*)"/) || [])[1] || '';
        const name = ((line.match(/NAME="([^"]*)"/) || [])[1] || '').replace(/^\[\d+\]\s*/, '').trim();
        const fromCode = canonicalLanguage(code);
        const fromName = textLanguage(name);
        out.push({ language: (fromCode && fromCode !== 'Unknown' ? fromCode : null)
            || (fromName && fromName !== 'Unknown' ? fromName : null) });
    }
    if (out.length === 1 && !out[0].language && postLangs.length === 1) {
        out[0].language = canonicalLanguage(postLangs[0]) || postLangs[0];
    }
    return out;
}

// The HTML "Page Not Found" page is newtv REFUSING us, not an empty catalogue.
// Measured 2026-11-20 17:30Z with one identical script (same checknewtv base
// https://tv.imgcdn.kim, same headers, no cookie) from both hosts:
//   prod VM  search.php?s=Kalki 2898 AD -> 403 text/html "Page Not Found" (CF BOM)
//   Mac      same request               -> 200 application/json, the Kalki row
// It is an IP block of the datacenter address. Reading it as "no rows" cached
// a block as an answer and never let the base be rediscovered, so it throws:
// the caller counts it (noteNewTvFailure) and reports an upstream failure.
// A bare 404 without that page is still "no rows here".
const PAGE_NOT_FOUND_RE = /page\s+not\s+found/i;
async function readNewTvJson(response) {
    const text = await response.text();
    let data;
    try {
        data = JSON.parse(text);
    } catch (err) {
        if (PAGE_NOT_FOUND_RE.test(text)) {
            // N7: an IP block, not a blip. Stop asking newtv for 6h (one
            // re-probe after), instead of three refused searches per lookup.
            console.log(`[NetMirror] HTTP ${response.status}: newtv refused (Page Not Found)`);
            guard.newtvBlock('page-not-found');
            throw gateError('NEWTV_BLOCKED');
        }
        if (response.status === 404) return null;
        throw new Error(`HTTP ${response.status}: ${err.message}`);
    }
    if (response.status >= 400) {
        if (response.status === 404) return null;
        throw new Error(`HTTP ${response.status}: newtv request failed`);
    }
    return data;
}

// Search, post, episodes and player all use the same credential path. A
// status:otp is an auth challenge, not metadata and not proof of throttling.
// Configured OTP is verified before metadata. Discovery/exchange use the
// anonymous budget; token-bearing API calls use their separate local allowance.
// Shared throttle, IP refusal and decoy protections still apply to both.
const newTvSession = createNewTvSession({
    exchange: async (api, otp) => readNewTvJson(await newtvFetch(`${api}/newtv/otp.php`, {
        redirect: 'error', // Custom OTP headers must never follow a redirect to another origin.
        headers: newTvHeaders('nf', { Otp: otp,
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:136.0) Gecko/20100101 Firefox/136.0 /OS.Gatu v1.0' }),
        signal: AbortSignal.timeout(15000),
    })),
});

async function authenticatedNewTvJson(api, ott, pathQuery, extra = {}, options = { ensureToken: true }) {
    return newTvSession.request(api, async (token) => readNewTvJson(await newtvFetch(`${api}${pathQuery}`, {
        redirect: 'error', // fetch does not strip custom Usertoken headers across redirects.
        // Token is last: legacy call sites cannot accidentally override it.
        headers: newTvHeaders(ott, { ...extra, Usertoken: token }),
        signal: AbortSignal.timeout(15000),
    })), options);
}

function requireMetadata(data) {
    if (data?.status === 'otp') {
        // Without an OTP configured, keep the existing pause rather than
        // persisting the challenge as a seven-day empty catalogue answer.
        guard.throttleOpen('otp');
        throw gateError('NM_THROTTLED');
    }
}

// One newtv search.php / post.php answer per lookup. The unlabelled-mp4 path
// (netflixLanguageFromPost) and the Netflix catalogue row (fetchPlatform) ask
// the same two URLs; the memo makes the second ask free, so resolving the
// Netflix catalogue costs one player.php more, not three requests. A refusal
// is memoised too: the same URL will not answer 1.2s later in the same lookup.
//
// N7: answers are also kept across lookups and restarts (utils/netmirrorGuard).
// A catalogue's search match and its post.php (languages, runtime, seasons)
// change on the scale of days, so they are reused for 7 days; "no rows" is
// kept 30 min. The key leaves out the newtv base, which rotates, and the base
// is only resolved (checknewtv) when a request must really be sent.
const NEWTV_LONG_TTL_MS = Number(process.env.NETMIRROR_META_TTL_MS) || 7 * 24 * 60 * 60 * 1000;
const NEWTV_EMPTY_TTL_MS = 30 * 60 * 1000;
const POST_FIELDS = ['type', 'year', 'main_id', 'runtime', 'lang', 'episodes', 'season',
    'nextPageShow', 'nextPageSeason', 'nextPage'];

function trimNewTv(pathQuery, data) {
    if (!data || typeof data !== 'object') return data;
    if (pathQuery.startsWith('/newtv/search.php')) {
        return { searchResult: (data.searchResult || []).map((r) => r && { id: r.id, t: r.t || r.title }) };
    }
    if (pathQuery.startsWith('/newtv/post.php')) {
        const out = {};
        for (const f of POST_FIELDS) if (data[f] !== undefined) out[f] = data[f];
        return out;
    }
    return data;
}

function newTvTtl(pathQuery, data) {
    if (pathQuery === '/newtv/ott.php') return 10 * 60 * 1000;
    if (data === null) return NEWTV_EMPTY_TTL_MS;
    if (pathQuery.startsWith('/newtv/search.php')) {
        return (data.searchResult || []).length ? NEWTV_LONG_TTL_MS : NEWTV_EMPTY_TTL_MS;
    }
    return NEWTV_LONG_TTL_MS;
}

async function newTvJson(memo, ott, pathQuery, extra) {
    const key = `nt${CACHE_VERSION}|${ott}|${pathQuery}`;
    if (memo && memo.has(key)) {
        const hit = memo.get(key);
        if (hit.error) { hit.error.memoReplay = true; throw hit.error; }
        return hit.data;
    }
    const kept = guard.cacheGet(key);
    if (kept !== undefined) {
        if (memo) memo.set(key, { data: kept });
        return kept;
    }
    try {
        const api = await resolveNewTvApi();
        const raw = await authenticatedNewTvJson(api, ott, pathQuery, extra);
        requireMetadata(raw);
        const data = trimNewTv(pathQuery, raw);
        if (memo) memo.set(key, { data });
        guard.cacheSet(key, data, newTvTtl(pathQuery, data));
        return data;
    } catch (error) {
        if (memo) memo.set(key, { error });
        throw error;
    }
}

// The APK obtains catalog codes from ott.php; retain bounded known catalogs
// only when that registry is unavailable, and expose the incomplete result.
async function resolveCatalogs(memo) {
    try {
        const data = await newTvJson(memo, 'nf', '/newtv/ott.php');
        const catalogs = [];
        const seen = new Set();
        for (const row of Array.isArray(data?.ott) ? data.ott : []) {
            const code = String(row?.value || '');
            if (!/^[a-zA-Z0-9_-]{1,24}$/.test(code) || seen.has(code)) continue;
            seen.add(code);
            const known = PLATFORM_ORDER.find((name) => PLATFORM_MAP[name].ott === code);
            const label = String(row.name || row.title || code.toUpperCase()).replace(/[\x00-\x1f\x7f]/g, '').slice(0, 80);
            catalogs.push({ platform: known || code, config: { ott: code, ...(known ? {} : { label }) } });
        }
        if (catalogs.length) return { catalogs };
        throw new Error('empty catalog registry');
    } catch (error) {
        if (error.gate) return { catalogs: [], error: error.message, blocked: error.code === 'NEWTV_BLOCKED' };
        return { catalogs: PLATFORM_ORDER.map((platform) => ({ platform, config: PLATFORM_MAP[platform] })),
            error: 'netmirror-catalogs-incomplete' };
    }
}

// What a gate stop means for one catalogue: a newtv block is a lasting known
// state (no error, the reachable answer is complete); a cool-down or an empty
// budget is "unknown right now".
function gateOutcome(error) {
    if (error.code === 'NEWTV_BLOCKED') return Object.assign([], { newtvBlocked: true });
    return failure(error.message);
}

// `otherName` (a context from otherNameContext): skip the title ladder and
// spend the lookup's one other-name search on this catalogue instead.
async function fetchPlatform(platform, title, type, season, episode, memo, year, catalogConfig, otherName = null) {
    try {
        const config = catalogConfig || PLATFORM_MAP[platform];
        let matches = [];
        let lastSeen = [];
        if (otherName) {
            matches = (await searchOtherName(otherName, memo, config.ott)) || [];
            if (!matches.length) return [];
            console.log(`[NetMirror] ${platform} "${title}" found by its other name "${otherName.name}"`);
        }
        // NetMirror's search matches on punctuation too, while TMDB titles carry
        // their own. Measured: "Kalki 2898-AD" and "Kantara - A Legend: Chapter 1"
        // both return ZERO rows, while the same titles with punctuation reduced
        // to spaces return the real entries. Try the TMDB spelling first, then
        // progressively looser ones, and stop at the first query that matches.
        for (const query of otherName ? [] : searchSpellings(title)) {
            const searchData = await newTvJson(memo, config.ott,
                `/newtv/search.php?s=${encodeURIComponent(query)}`);
            if (searchData === null) {
                console.log(`[NetMirror] ${platform} catalogue: page not found for "${query}" - no rows`);
                return [];
            }
            noteNewTvOk();
            const results = searchData.searchResult || [];
            if (results.length) lastSeen = results;
            matches = pickSearchMatches(results, title);
            if (matches.length) break;
        }
        if (!matches.length) {
            const seen = lastSeen.slice(0, 3).map((item) => item && (item.t || item.title)).filter(Boolean);
            console.log(`[NetMirror] ${platform} no title match for "${title}"${seen.length ? ` (saw: ${seen.join(', ')})` : ''}`);
            return Object.assign([], { titleMiss: true });
        }
        // Resolve every matching row: separate dubbed files and multi-audio
        // masters can coexist, and each may expose a different set of tracks.
        const out = [];
        let err = null;
        for (const match of matches) {
            const rows = await resolveMatch(config, platform, match, title, type, season, episode, memo, year);
            if (rows.upstreamError) err = rows.upstreamError;
            if (rows.newtvBlocked) return Object.assign(out, { newtvBlocked: true });
            out.push(...rows);
            // A throttle seen on this row: the other rows would be throttled too.
            if (err === GATE_REASON.NM_THROTTLED || err === GATE_REASON.NM_BUDGET) break;
        }
        return err ? failure(err, out) : out;
    } catch (error) {
        console.log(`[NetMirror] ${platform} failed: ${error.message}`);
        if (error.gate) return gateOutcome(error);
        noteNewTvFailure(error);
        return failure(`${platform}: ${error.message}`);
    }
}

// The shared newtv token bucket bounds upstream calls. There is no separate
// four-dub truncation: cached earlier dubs cost no calls, so later lookups can
// continue to the remaining languages when budget becomes available.

// player.php + the master check for one catalogue id. Returns
// { video_link, referer, audio, real } or a failure()/[] array.
//
// Throttle signals (N7), each opening the NetMirror-wide cool-down:
//   - the master serves the shared clip (masterMatchesTitle false; CLAUDE.md
//     rule 4: still rejected, never served);
//   - "status":"otp" with no link, or with a master nothing proved real.
// A master proven real closes the cool-down and resets its doubling.
async function resolvePlayer(config, platform, targetId, title, postLangs) {
    const api = await resolveNewTvApi();
    const player = await authenticatedNewTvJson(api, config.ott,
        `/newtv/player.php?id=${encodeURIComponent(targetId)}`, {}, { ensureToken: true });
    if (player === null) {
        console.log(`[NetMirror] ${platform} player: page not found for id ${targetId} - no rows`);
        return [];
    }
    const otp = player.status === 'otp';
    if (player.status && player.status !== 'ok') {
        console.log(`[NetMirror] ${platform} player status: ${player.status} — accepting if link present`);
    }
    if (!player.video_link) {
        if (otp) {
            guard.throttleOpen('otp');
            return failure(GATE_REASON.NM_THROTTLED);
        }
        return [];
    }
    const referer = player.referer || api;

    // Reject the decoy master.
    //
    // NetMirror answers for titles it does not really carry by returning a
    // master whose AUDIO renditions belong to the requested title but whose
    // VIDEO rungs all point at a shared placeholder file. Measured on
    // movie/256040: the master is .../hls/hs/1000074338.m3u8, its audio is
    // files/1000074338/a/{0,1,2} and every one of its 1080p/720p/480p video
    // rungs is files/220884 - the same placeholder this file's comment at
    // pickSearchMatches already records as appearing under unrelated films.
    // It fetches with HTTP 200 and real video/mp2t segments, so nothing
    // downstream can tell it is the wrong film; the picture simply is not
    // the title, and the player's startup fallback bounces straight back to
    // another provider. Catch it here, where the id is known.
    const master = {};
    if (!(await masterMatchesTitle(player.video_link, targetId, referer, master))) {
        // Still rejected (CLAUDE.md rule 4), but reported as a throttle:
        // the title IS there, so this must not be cached as "no streams".
        console.log(`[NetMirror] ${platform} returned a placeholder master for "${title}" — rejecting`);
        guard.throttleOpen('clip');
        return failure(GATE_REASON.NM_THROTTLED);
    }
    if (master.real) guard.throttleClose('real-master');
    else if (otp) guard.throttleOpen('otp');

    // Declare audio only when the master was read and really lists
    // renditions. An unread master (fetch failed open) claims nothing.
    const audio = audioFromMaster(master.body, postLangs);
    if (audio.length) {
        console.log(`[NetMirror] ${platform} master lists ${audio.length} audio rendition(s):`
            + ` ${audio.map((a) => a.language || '?').join('/')} - selectable`);
    } else if (master.body !== undefined) {
        console.log(`[NetMirror] ${platform} master lists no audio renditions - not selectable`);
    }
    return { video_link: player.video_link, referer, audio, real: Boolean(master.real),
        levels: hlsManifest.parseLevels(master.body, player.video_link),
        codecs: hlsManifest.masterCodecs(master.body) };
}

async function resolveMatch(config, platform, match, title, type, season, episode, memo, year) {
    const first = match.item;
    try {

        const postData = await newTvJson(memo, config.ott,
            `/newtv/post.php?id=${encodeURIComponent(first.id)}`, { Lastep: '' });
        if (postData === null) {
            console.log(`[NetMirror] ${platform} post: page not found for id ${first.id} - no rows`);
            return [];
        }

        const postYear = Number(String(postData.year || '').slice(0, 4));
        if (type === 'movie' && year && postYear > 1900 && Math.abs(postYear - year) > 1) {
            console.log(`[NetMirror] ${platform} year mismatch for "${title}" - skipped`);
            return [];
        }
        const proof = otherNameProof(match, postData, year);
        if (!proof.ok) {
            console.log(`[NetMirror] ${platform} other-name match for "${title}" not proven (${proof.why}) - skipped`);
            return [];
        }
        let targetId = first.id;
        if (type === 'series') {
            const episodes = await getEpisodes(await resolveNewTvApi(), first.id, postData, config, memo, season, episode);
            const target = episodes.find((item) => item.s === season && item.ep === episode);
            if (!target) return [];
            targetId = target.id;
        } else if (postData.type === 't' || ((postData.episodes || []).filter(Boolean).length > 0)) {
            return [];
        } else {
            targetId = postData.main_id || first.id;
        }

        const label = config.label || (platform === 'primevideo'
            ? 'Prime Video'
            : platform.charAt(0).toUpperCase() + platform.slice(1));
        // The APK displays post.lang as catalog metadata; it switches actual
        // native player audio tracks. Keep the catalog strip separately so a
        // language named here cannot invent a rendition in this stream.
        const postLangs = Array.isArray(postData.lang)
            ? postData.lang.map((entry) => entry && entry.l).filter(Boolean)
            : [];
        const catalogLanguages = [...new Set(postLangs.map(canonicalLanguage).filter(Boolean))];

        // N7: a player link whose master was already proven real is reused
        // until the link expires (its stated expiry, else 25 min): no
        // player.php and no master fetch.
        const playerKey = `nt${CACHE_VERSION}|${config.ott}|player|${targetId}`;
        let resolved = guard.cacheGet(playerKey);
        if (resolved) {
            console.log(`[netmirror] cache-hit player ${platform} ${targetId}`);
        } else {
            resolved = await resolvePlayer(config, platform, targetId, title, postLangs);
            if (resolved.upstreamError || !resolved.video_link) return Array.isArray(resolved) ? resolved : [];
            if (resolved.real) {
                const exp = urlExpiresAt(resolved.video_link, guard.now());
                const ttl = exp ? exp - guard.now() - 60 * 1000 : STREAM_CACHE_TTL;
                guard.cacheSet(playerKey, { video_link: resolved.video_link, referer: resolved.referer,
                    audio: resolved.audio, levels: resolved.levels, codecs: resolved.codecs }, ttl);
            }
        }
        const audio = resolved.audio || [];
        const actualLanguages = [...new Set(audio.map((entry) => entry.language).filter(Boolean))];
        const languages = actualLanguages.length ? actualLanguages
            : catalogLanguages.length === 1 ? catalogLanguages
                : match.language ? [match.language] : [];
        const langTag = languages.length ? ` [${languages.join('/')}]` : '';

        return [{
            name: `NetMirror${langTag} | ${label}`,
            netmirrorCatalog: label,
            title: `${title}\nAuto`,
            url: resolved.video_link,
            quality: 'Auto',
            levels: resolved.levels || [],
            codecs: resolved.codecs || null,
            container: 'hls',
            provider: 'NetMirror',
            catalogLanguages,
            ...(languages.length ? { language: languages.join('/') } : {}),
            ...(audio.length ? { audio, selectableAudio: true } : {}),
            headers: {
                Referer: resolved.referer,
                'User-Agent': newTvHeaders(config.ott)['User-Agent'],
                'X-Requested-With': 'NetmirrorNewTV v1.0'
            }
        }];
    } catch (error) {
        console.log(`[NetMirror] ${platform} failed: ${error.message}`);
        if (error.gate) return gateOutcome(error);
        noteNewTvFailure(error);
        return failure(`${platform}: ${error.message}`);
    }
}

// The language of an UNLABELLED Netflix embed-tmdb file, read from Netflix's
// own catalogue entry (search.php -> post.php, never player.php).
//
// embed-tmdb ships the full-length mp4 with its one audio track tagged `und`,
// which mp4AudioProbe drops, so a real Telugu file reached the ranking with
// languages:[] and lost to a truncated labelled one (Krack 784572: 9033s
// Netflix mp4 vs a 102.5min Castle Telugu file). post.php's `lang` list names
// the title's audio. Exactly one language is a label; several is a guess, so
// nothing is returned.
//
// Rate limits (CLAUDE.md #5): ONE search (first spelling only) and ONE
// post.php, no retry, no loop. The caller runs it only for unlabelled rows,
// and the evidence it writes labels the file on later probes, so it does not
// repeat for the same file.
async function netflixLanguageFromPost(title, type, year, memo, otherName = null) {
    try {
        const ott = PLATFORM_MAP.netflix.ott;
        const query = searchSpellings(title)[0] || title;
        const searchData = await newTvJson(memo, ott,
            `/newtv/search.php?s=${encodeURIComponent(query)}`);
        if (searchData === null) return null;
        noteNewTvOk();
        let match = pickSearchMatches(searchData.searchResult || [], title)[0];
        if (!match) match = ((await searchOtherName(otherName, memo, ott)) || [])[0];
        if (!match) {
            console.log(`[NetMirror] netflix-lang no catalogue match for "${title}"`);
            return null;
        }
        const post = await newTvJson(memo, ott,
            `/newtv/post.php?id=${encodeURIComponent(match.item.id)}`, { Lastep: '' });
        if (post === null) return null;
        if (type === 'movie' && (post.type === 't' || (post.episodes || []).filter(Boolean).length)) {
            console.log(`[NetMirror] netflix-lang "${title}" matched a series entry - skipped`);
            return null;
        }
        const postYear = Number(String(post.year || '').slice(0, 4));
        if ((year && postYear > 1900 && Math.abs(postYear - year) > 1) || !otherNameProof(match, post, year).ok) {
            console.log(`[NetMirror] netflix-lang "${title}" year ${postYear} vs ${year} - skipped`);
            return null;
        }
        const langs = [...new Set((Array.isArray(post.lang) ? post.lang : [])
            .map((entry) => entry && String(entry.l || '').trim()).filter(Boolean))];
        if (langs.length !== 1) {
            console.log(`[NetMirror] netflix-lang "${title}" lists ${langs.length} languages - not guessing`);
            return null;
        }
        return langs[0];
    } catch (error) {
        console.log(`[NetMirror] netflix-lang failed: ${error.message}`);
        noteNewTvFailure(error);
        return null;
    }
}

// Label unlabelled Netflix rows with `lang` and store it as provider evidence
// on each file's media identity. mp4AudioProbe's applyEvidence then relabels
// the single `und` track on every later probe of the same file.
function labelNetflixRows(rows, lang, ctx) {
    const seen = new Set();
    return rows.map((row) => {
        if (!row || row.language || (row.languages || []).length) return row;
        const identity = mediaIdentityOf(row.url);
        if (identity && !seen.has(identity)) {
            seen.add(identity);
            try {
                getStore().putAudioEvidence({ ...ctx, provider: 'netmirror', mediaIdentity: identity,
                    source: 'provider', lang });
            } catch (e) { console.warn(`[NetMirror] netflix-lang evidence write failed: ${e.message}`); }
        }
        const audio = Array.isArray(row.audio) && row.audio.length === 1 && !row.audio[0].language
            ? [{ ...row.audio[0], language: lang }] : row.audio;
        return { ...row, languages: [lang], ...(audio ? { audio } : {}) };
    });
}

// A stream url that the CDN is currently throttling.
//
// THE PROBLEM THIS SOLVES (measured 2026-09-23): the 429 does not come from
// NetMirror's API, it comes from the CDN that serves the mp4
// (bcdnxw.hakunaymatata.com, nginx `429 Too Many Requests`). The API call
// before it succeeds, so the throttled url was cached as a GOOD stream for the
// full 25 minutes and only failed later, in the player, as an unexplained dead
// source. Every edge IP returned 429 and a freshly signed url returned 429
// too, so it is per-IP throttling and re-resolving the title cannot fix it.
//
// A single ranged GET of a few bytes is enough to tell a throttled url from a
// working one, and it is the same request the player makes first anyway.
const CDN_PROBE_BYTES = Number(process.env.NETMIRROR_PROBE_BYTES) || 512;
// Cheap and bounded: one probe per stream, and a slow CDN must not hold up the
// whole resolve.
const CDN_PROBE_TIMEOUT_MS = Number(process.env.NETMIRROR_PROBE_TIMEOUT_MS) || 8000;
// How long to consider the CDN throttled once it says so. Short, because the
// limit lifts on its own - measured, it cleared within the hour with no action.
const CDN_COOLDOWN_MS = Number(process.env.NETMIRROR_CDN_COOLDOWN_MS) || 5 * 60 * 1000;

const throttledCdns = new Map(); // host -> epoch ms when it may be probed again

function cdnHost(url) {
    try { return new URL(String(url)).hostname.toLowerCase(); } catch { return null; }
}

function cdnCoolingMs(url) {
    const h = cdnHost(url);
    if (!h) return 0;
    const until = throttledCdns.get(h) || 0;
    if (until && until <= Date.now()) { throttledCdns.delete(h); return 0; }
    return until ? until - Date.now() : 0;
}

/**
 * Drop streams whose CDN is currently rate limiting us.
 *
 * Returns { streams, throttled } so the caller can tell "this title genuinely
 * has nothing" apart from "we are being throttled right now" - they need very
 * different cache TTLs, and conflating them is what turned a few minutes of
 * throttling into 25 minutes of a missing provider.
 */
async function dropThrottled(streams) {
    if (!streams.length) return { streams, throttled: false };
    let throttled = false;
    const keep = [];

    for (const stream of streams) {
        const cooling = cdnCoolingMs(stream.url);
        if (cooling) {
            throttled = true;
            console.log(`[NetMirror] skipping ${cdnHost(stream.url)} - throttled, ${Math.round(cooling / 1000)}s left`);
            continue;
        }
        try {
            const resp = await nmFetch(stream.url, {
                method: 'GET',
                headers: { ...(stream.headers || {}), Range: `bytes=0-${CDN_PROBE_BYTES - 1}` },
                signal: AbortSignal.timeout(CDN_PROBE_TIMEOUT_MS),
            });
            // Read or discard the body so the socket returns to the pool.
            try { await resp.arrayBuffer(); } catch { /* nothing to read */ }

            if (resp.status === 429 || resp.status === 503) {
                const host = cdnHost(stream.url);
                // Honour Retry-After when the CDN sends one; it knows better
                // than our default.
                const ra = Number(resp.headers.get('retry-after'));
                const waitMs = Number.isFinite(ra) && ra > 0
                    ? Math.min(ra * 1000, 30 * 60 * 1000)
                    : CDN_COOLDOWN_MS;
                if (host) throttledCdns.set(host, Date.now() + waitMs);
                console.log(`[NetMirror] ${host} returned ${resp.status}; cooling down ${Math.round(waitMs / 1000)}s`);
                throttled = true;
                continue;
            }
            // 200 and 206 both mean the bytes are there; a range-ignoring CDN
            // answers 200 and that is still a working url.
            if (resp.ok || resp.status === 206) { keep.push(stream); continue; }

            console.log(`[NetMirror] dropping stream - CDN answered ${resp.status}`);
        } catch (err) {
            // A probe failure is not proof the stream is bad: keep it and let
            // the player decide, rather than hiding a source over one timeout.
            console.log(`[NetMirror] probe failed (${err.name === 'TimeoutError' ? 'timeout' : err.message}); keeping stream`);
            keep.push(stream);
        }
    }
    return { streams: keep, throttled };
}

// How long a set of rows stays good: 25 min, or less when a url states an
// earlier expiry (a minute of margin).
function rowsTtl(streams) {
    const exp = earliestStreamExpiry(streams, guard.now());
    const left = exp ? exp - guard.now() - 60 * 1000 : STREAM_CACHE_TTL;
    return Math.max(0, Math.min(STREAM_CACHE_TTL, left));
}

async function getNetmirrorStreams(tmdbId, mediaType = 'movie', seasonNum = null, episodeNum = null) {
    console.log(`[NetMirror] Fetching streams for TMDB ID: ${tmdbId}, Type: ${mediaType}`);

    const type = mediaType === 'tv' ? 'series' : 'movie';
    const season = mediaType === 'tv' ? (seasonNum || null) : null;
    const episode = mediaType === 'tv' ? (episodeNum || null) : null;

    try {
        const details = await getDetails(mediaType === 'tv' ? 'tv' : 'movie', tmdbId);
        const title = (details && (details.title || details.name)) || '';
        if (!title) {
            console.log(`[NetMirror] No TMDB title resolved for ${tmdbId}`);
            return [];
        }

        const key = `${tmdbId}:${type}:${season || 0}:${episode || 0}`;
        const rowsKey = `rows${CACHE_VERSION}|${key}`;
        const goodKey = `good${CACHE_VERSION}|${key}`;
        const cached = guard.cacheGet(rowsKey);
        if (cached) {
            if (cached.error && !cached.streams.length) {
                // Not via the catch below: that would re-arm the backoff on
                // every request and never let NetMirror be asked again.
                return Promise.reject(markBudgetSkip(new Error(`backing off: ${cached.error}`), cached.error));
            }
            const out = cached.streams;
            return cached.error ? failure(cached.error, [...out]) : out;
        }
        const running = inflight.get(key);
        if (running) return running;

        // N7: inside a cool-down NetMirror gets zero calls of any kind. The
        // last good rows for this title are served while their urls are valid.
        const cooling = guard.coolingMs();
        if (cooling) {
            const good = guard.cacheGet(goodKey);
            console.log(`[netmirror] throttle-skip tmdbId=${tmdbId} left=${Math.round(cooling / 1000)}s`
                + ` cached-rows=${good ? good.length : 0}`);
            if (good && good.length) return failure(GATE_REASON.NM_THROTTLED, good);
            return Promise.reject(new Error(GATE_REASON.NM_THROTTLED));
        }

        const request = (async () => {
            const direct = await fetchNetflix(tmdbId, type, title, season, episode);
            let upstreamError = direct.upstreamError || null;
            // Previously every remaining platform ran to completion through
            // Promise.all even once one had returned a stream. Each platform is
            // a three request chain (search -> post -> player), so a title
            // found on the first fallback still cost six more requests against
            // a provider that rate limits per IP. Stop at the first hit.
            let collected = [...direct];
            // The early exit above used to be `if (!collected.length)`, which
            // skipped the platform path entirely whenever the /api/embed-tmdb
            // call returned anything. That was wrong: the two paths return
            // DIFFERENT content, not the same content twice. embed-tmdb hands
            // back single-audio mp4s (measured: one aac track each, no
            // renditions), while the platform catalogue is where the language
            // rows live. Titles like Master lost their language options to it.
            // Keep the request saving where it is safe - if direct already gave
            // us a language-labelled stream, we do not need to go looking.
            // Every platform is asked, and each one that answers becomes its own
            // row. A title can sit on Netflix in Telugu and on Prime in Hindi -
            // measured 2026-09-23, 81252029 Ala Vaikunthapurramuloo:
            //   netflix    langs=[Telugu]
            //   primevideo langs=[Hindi]
            // so these are DIFFERENT offerings, not duplicates of one another,
            // and collapsing them loses a real choice from the audio menu.
            //
            // Two earlier shapes were both wrong:
            //
            //  - `if (found.some(s => s.language)) break;` stopped at the first
            //    platform that produced a language, so Prime and Hotstar rows
            //    were never emitted once Netflix answered. It was added to save
            //    requests against a per-IP rate limiter, which is the right
            //    concern but the wrong lever: it paid for pacing with rows.
            //
            //  - upstream's `Promise.all(PLATFORM_ORDER.map(...))` fires every
            //    platform at once. Each platform is a three request chain
            //    (search -> post -> player), so that is nine simultaneous
            //    requests into the same rate limiter. Measured 2026-09-24 after
            //    heavy probing, newtv stopped answering entirely:
            //    "primevideo failed: The operation was aborted due to timeout".
            //
            // Sequential with a gap keeps every row AND stays gentle. The gap is
            // the whole rate-limit budget: raise NETMIRROR_PLATFORM_GAP_MS if
            // the provider starts timing out.
            const labelled = (rows) => rows.some(
                (stream) => stream && (stream.language || (stream.languages || []).length));
            // Unlabelled Netflix rows: ask Netflix's own post.php for the
            // language before the other catalogues (one search + one post).
            // Both answers are memoised for this lookup, so the Netflix
            // catalogue row below reuses them.
            const memo = new Map();
            const otherName = otherNameContext(details, type);
            let askedNetflix = false;
            if (collected.length && !labelled(collected)) {
                askedNetflix = true;
                const year = Number(String((details && (details.release_date || details.first_air_date)) || '')
                    .slice(0, 4)) || null;
                const lang = await netflixLanguageFromPost(title, type, year, memo, otherName);
                if (lang) {
                    console.log(`[NetMirror] netflix-lang ${tmdbId} labelled ${lang} from post.php`);
                    collected = labelNetflixRows(collected, lang,
                        { tmdbId, type: mediaType === 'tv' ? 'tv' : 'movie', season, episode });
                }
            }
            // Every catalogue is asked, labelled mp4 or not. A labelled mp4 used
            // to stop the lookup here, and that was a loss: the mp4 is ONE
            // audio track, while the catalogues list the rest. Kalki 801688,
            // 2026-11-20: Prime post.php lists Kannada/Malayalam/Tamil/Telugu,
            // we returned the Telugu mp4 only.
            //
            // netflix is asked too: embed-tmdb (`direct`) gives the single-
            // audio mp4, the nf catalogue gives the HLS master with its
            // EXT-X-MEDIA audio. Both rows stay: the mp4 is a picture-quality
            // choice, the master is the language choice.
            //
            // N7: a newtv block, a cool-down or an empty budget stops the loop
            // before the next catalogue, with no gap sleep and no request.
            let asked = askedNetflix ? 1 : 0;
            const registry = await resolveCatalogs(memo);
            if (registry.error && !registry.blocked) upstreamError = registry.error;
            let newtvBlocked = Boolean(registry.blocked);
            const titleMisses = [];
            for (const { platform, config } of registry.catalogs) {
                const skip = newtvSkipCode(newTvSession.hasToken(resolvedApiUrl));
                if (skip) {
                    console.log(`[netmirror] skip-catalogues from=${platform} reason=${GATE_REASON[skip]}`);
                    if (skip === 'NEWTV_BLOCKED') newtvBlocked = true;
                    else upstreamError = GATE_REASON[skip];
                    break;
                }
                if (asked++) await sleep(PLATFORM_GAP_MS);
                const year = Number(String(details?.release_date || details?.first_air_date || '').slice(0, 4)) || null;
                const found = await fetchPlatform(platform, title, type, season, episode, memo, year, config);
                if (found.newtvBlocked) newtvBlocked = true;
                if (found.upstreamError) upstreamError = found.upstreamError;
                if (found.length) collected.push(...found);
                titleMisses.push(Boolean(found.titleMiss));
            }
            // Every catalogue answered and none matched the title: one search
            // by the best other name, on the catalogue the Netflix label lookup
            // already asked (reused, no request) or else the first one.
            if (otherName && !newtvBlocked && !upstreamError && titleMisses.length
                && titleMisses.length === registry.catalogs.length && titleMisses.every(Boolean)) {
                const target = registry.catalogs.find((c) => otherName.used && c.config.ott === otherName.ott) || registry.catalogs[0];
                const year = Number(String(details?.release_date || '').slice(0, 4)) || null;
                const found = await fetchPlatform(target.platform, title, type, season, episode, memo, year, target.config, otherName);
                if (found.newtvBlocked) newtvBlocked = true;
                if (found.upstreamError) upstreamError = found.upstreamError;
                if (found.length) collected.push(...found);
            }
            // A block is known and lasting: with rows, what the VM can reach is
            // the answer. With none, it is unknown, not "no streams".
            if (newtvBlocked && !collected.length && !upstreamError) upstreamError = GATE_REASON.NEWTV_BLOCKED;
            // A partial lookup may find a new catalog while another is still
            // waiting on budget. Keep the union with valid last-good rows;
            // choosing whichever list is longer silently loses distinct dubs.
            const previousGood = guard.cacheGet(goodKey);
            if (upstreamError && previousGood?.length) {
                const merged = new Map(previousGood.map((row) => [`${row.url}|${row.quality || ''}`, row]));
                for (const row of collected) merged.set(`${row.url}|${row.quality || ''}`, row);
                collected = [...merged.values()];
            }
            // Check the CDN BEFORE caching. The 429 comes from the file host,
            // not the API, so without this a throttled url is stored as a good
            // stream for 25 minutes and fails later in the player instead.
            const { streams: live, throttled } = await dropThrottled(collected);
            const streams = live;
            if (throttled && !upstreamError) upstreamError = 'CDN throttled';

            // Three different outcomes, three different TTLs. A throttle is the
            // shortest: the limit lifts by itself, so re-asking soon is right,
            // while treating it as "no streams" would hide the provider for 25
            // minutes over something that fixed itself in a few.
            let ttl;
            let why;
            if (upstreamError) {
                // Part or all of the answer is unknown. Short backoff (the
                // rate limiter still gets its rest), never the 25 min hit TTL,
                // and the failure travels with the result so nothing above
                // caches it as complete or as empty.
                ttl = throttled ? Math.min(CDN_COOLDOWN_MS, EMPTY_CACHE_TTL) : EMPTY_CACHE_TTL;
                why = ` (upstream failed: ${upstreamError} - retrying in ${Math.round(ttl / 1000)}s)`;
            } else if (streams.length) {
                ttl = rowsTtl(streams);
            } else if (throttled) {
                ttl = Math.min(CDN_COOLDOWN_MS, EMPTY_CACHE_TTL);
                why = ` (CDN throttled - retrying in ${Math.round(ttl / 1000)}s)`;
            } else {
                ttl = EMPTY_CACHE_TTL;
                why = ` (empty - backing off ${Math.round(EMPTY_CACHE_TTL / 1000)}s)`;
            }
            guard.cacheSet(rowsKey, { streams, error: upstreamError }, ttl);
            // The last good rows, for a later cool-down or empty budget. A
            // partial answer replaces them only when it is not smaller.
            const good = guard.cacheGet(goodKey);
            if (streams.length && (!upstreamError || !good || streams.length >= good.length)) {
                guard.cacheSet(goodKey, streams, rowsTtl(streams));
            }
            console.log(`[NetMirror] ${tmdbId} streams ready: ${streams.length}${why || ''}`);
            if (upstreamError && !streams.length) throw markBudgetSkip(new Error(upstreamError), upstreamError);
            return upstreamError ? failure(upstreamError, [...streams]) : streams;
        })().finally(() => inflight.delete(key));

        inflight.set(key, request);
        return request;
    } catch (err) {
        // Without a cooldown here every page load retried immediately, which
        // meant we hit NetMirror hardest exactly while they were rate limiting
        // us. Record the failure so the next few requests skip them entirely.
        console.error(`[NetMirror] Error: ${err.message} - backing off ${Math.round(EMPTY_CACHE_TTL / 1000)}s`);
        try {
            const k = `${tmdbId}:${type}:${seasonNum || 0}:${episodeNum || 0}`;
            guard.cacheSet(`rows${CACHE_VERSION}|${k}`, { streams: [], error: err.message }, EMPTY_CACHE_TTL);
        } catch (_) { /* key build is best effort */ }
        throw err; // unknown, not "no streams"
    }
}

// masterMatchesTitle is exported for tests. It is the only thing standing
// between the viewer and the wrong film: NetMirror returns a well-formed master
// whose AUDIO renditions carry the correct per-title id and real languages,
// while the VIDEO rungs point at one shared decoy id. Measured 2026-09-22 on
// 155 (The Dark Knight) and 693134 (Dune: Part Two) - both served video from
// files/220884.
module.exports = { audioFromMaster, getNetmirrorStreams, masterMatchesTitle, nmFetch, _resolveNewTvApi: resolveNewTvApi,
    _withMirror: withMirror, _apiMirrors: apiMirrors, _resetLiveMirror: () => { liveMirror = null; },
    _clearMirrorSkips: () => transientSkip.clear() };