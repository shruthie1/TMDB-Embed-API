// multimovies - MultiMovies' VidBolt server (vidbolt.xyz), keyed on TMDB id.
//
// Ported from the community Nuvio scraper mayurgj/nama multimovies.js v1.3.1
// (2026-11-20). That scraper searches multimovies.wtf -> m1.multimovies.courses
// for the title page, reads its server list (Nexus, Vidrift, VIDOUT, Filmu,
// VidBolt) and runs one extractor per server. Measured on this Mac 2026-11-20:
// only VidBolt answered, on both test titles (Krack 784572, Inception 27205);
// the other four returned nothing. Every server takes TMDB ids, and the
// scraper itself falls back to https://vidbolt.xyz/movie/<id> when the site
// lookup fails, so this port calls VidBolt directly and skips the site search
// (5+ requests, two TMDB calls) and the four dead extractors.
//
// WHAT VIDBOLT SERVES. GET /api/resolve?type=movie&id=<tmdb> returns
// stream.sources[] of { url, kind: "hls", quality }. The url is ONE real HLS
// master that carries every dubbed language as an #EXT-X-MEDIA AUDIO rendition
// (Krack: kan/mal/tam/tel; Inception: eng/hin). The Nuvio scraper rebuilt that
// into one data: playlist per resolution; here the real master URL is returned
// as is, so /m3u8-proxy rewrites it like any other master.
//
// AUDIO IS READ FROM THE MASTER, never from a title. The master is fetched once
// and audio[] lists every AUDIO rendition it declares; selectableAudio is true
// only when it declares at least one. A master that cannot be read is dropped:
// a row we cannot label is invisible to the Telugu-first ranking anyway.
//
// DISGUISED SEGMENTS. Some HLS hosts prefix each TS segment with an image
// header. The scraper dropped such streams (players fail on them); this port
// keeps that check on the first segment of the top variant. Krack's segments
// are named .png but are real MPEG-TS (206 video/mp2t, measured 2026-11-20).
// The check timed out at 5s on Krack and held every resolve for it, so it now
// runs in the background, once per segment host, and its answer is cached:
// the first resolve on an unknown host fails open (as a timeout already did),
// later ones keep the row and mark it byteCheck {ok:false, reason:'disguised'}
// so the ranking sinks it inside its language group.
//
// DEAD AUDIO RENDITIONS. Krack's kan/mal/tam playlists never answered (30s
// timeouts, 2026-11-20; Telugu answered in 593ms), and picking one gave a
// proxy 500 after 30.2s. Each rendition playlist gets one parallel GET while
// listing; one with no 2xx answer inside AUDIO_TIMEOUT_MS leaves audio[].

const hls = require('../lib/media/hlsManifest');
const vidboltProtocol = require('../lib/media/vidboltProtocol');
const mmDash = require('../lib/media/mmDash');
const mpdHls = require('../lib/media/mpdHls');
const languagesLater = require('../lib/media/languagesLater');
const { mp4InfoOf } = require('../lib/mmhub/mp4AudioLang');
const tsLang = require('../lib/media/tsLanguages');
const partialHeal = require('../lib/mmhub/partialHeal');
const dropAccount = require('../lib/selfheal/dropAccount');
const headerProfile = require('../lib/selfheal/headerProfile');
const { knownLanguage } = require('../utils/streamSchema');

// EVERY VIDBOLT SERVER. /api/resolve with no server choice walks VidBolt's
// servers and returns the first that has the title, and which one answers
// varies: RRR (579974) gave `luna` (1 source, no language) at 14:16 and
// `callisto` (6 sources, 2 Telugu) at 14:22 on 2026-11-21. `only=<id>` asks one
// server (null stream when it lacks the title); `exclude=<a,b>` walks the rest.
// So every server is asked in parallel with `only=`, beside the plain resolve,
// and the rows are merged, deduped by master (masterKey). The server ids come
// from the embed page's "servers" JSON (cached SERVER_LIST_TTL_MS), with
// FALLBACK_SERVERS until it is read. Measured 2026-11-21, `only=` per server:
// RRR orion/quasar 0.7-0.9 s null, callisto 1.1 s, luna 3.7 s, vega 9.2 s and
// quantum 10.8 s null; 1423253 callisto 1.7 s (6 languages incl. Telugu),
// orion 2.2 s, quantum 14.1 s (4K). The plain resolve took 2.0-2.6 s. The ask
// phase waits resolveStepMs from the asks' start (inside budgetMs minus
// masterReserveMs); it ends when all have answered, or (only when settleMs is
// set) when the plain resolve has answered and settleMs has passed. Masters
// start as each answer lands.
// VidBolt's Cloudflare answers 403 to /api/resolve without a Referer.

const ORIGIN = 'https://vidbolt.xyz';
// Today's values; routes/resolve-config.json carries the same (provider
// self-heal Task 3). vidbolt.pro is a measured live mirror (spec row 7), tried
// only after the first base fails.
const CONFIG_DEFAULTS = {
    bases: [ORIGIN, 'https://vidbolt.pro'],
    resolvePath: '/api/resolve',
    playerPath: '/movie/{id}',
    sites: ['https://multimovies.wtf'],
    scrapers: ['https://raw.githubusercontent.com/mayurgj/nama/main/providers/multimovies.js'],
};
const UA = 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) '
    + 'Chrome/124.0 Mobile Safari/537.36';
const MASTER_TIMEOUT_MS = 8000;
const PROBE_TIMEOUT_MS = 5000;
// vidbolt.xyz/movie/579974 embed page, "servers", 2026-11-21.
const FALLBACK_SERVERS = Object.freeze(['orion', 'callisto', 'luna', 'vega', 'quantum', 'quasar']);
const SERVER_LIST_TTL_MS = 6 * 60 * 60 * 1000;
// Mutable for tests only.
const _config = {
    audioTimeoutMs: 8000,
    // Cap on the first-segment check of a row (firstSegmentRefused). It runs
    // beside the audio check; a slower answer leaves the row unmarked.
    // Was 1500: live 2026-12-23 (laptop) the dead 1641520 dracula relay
    // master answered variant + segment 403 in 1562 ms, and 6.6 s on an
    // earlier run; the 1500 cap called it "unknown" and the row was served
    // unmarked (VM 22 Dec 11:14, BAD_HTTP_STATUS after 14 s on the TV).
    // Still held to the call budget (leftNow).
    segmentCheckMs: 5000,
    // Hard wall clock for the whole call, below the 20 s registry deadline.
    budgetMs: 15000,
    // Cap on the embed-page (bootstrap) call.
    bootstrapStepMs: 5000,
    // How long the ask phase waits for the VidBolt servers, measured from
    // when the asks go out (after the embed page), not from the call start.
    // Was 5000 from the call start: prod 2026-12-17..19 had 16 asks time out
    // at it (comet 7, quantum 6), and Nov measured vega 9.2 s and quantum
    // 10.8 s (14.1 s once). 12 s takes the 9-11 s ones; a slower one is
    // still healed in the background (lateAskMs).
    resolveStepMs: 12000,
    // The phase also ends at budgetMs minus this, so the masters of a server
    // that answered at the end still fit the budget. Prod 2026-12-17..19:
    // after the phase, a run with rows took 1.06 s median, 2.46 s p90;
    // 101 of 110 runs finished within 2.5 s.
    masterReserveMs: 2500,
    // After the plain resolve answers, stop waiting for slower servers once
    // this much time has passed since the start. null (default): no settle,
    // every asked server gets its full resolveStepMs. A 2000 ms settle cut
    // servers that answered tens of ms later (VM1 out logs 2026-12-18/19:
    // 69 and 60 late answers vs 5 and 5 late timeouts), and on Pushpa 2
    // 857598 it cut quantum/vega/dracula, the only servers with the Telugu
    // master. CLAUDE.md rule 1: blocking is fine, losing a language is not.
    settleMs: null,
    // After an HTTP 429 from VidBolt, ask only the plain resolve for this long.
    throttleCooldownMs: 60000,
    // Per-server cooldown after COOLDOWN_STREAK unanswered asks in a row.
    cooldownMs: 60 * 60 * 1000,
    // Cap on each source's index.mpd GET (all in parallel). Short: on a miss
    // the title falls back to "last listed wins".
    mpdTimeoutMs: 2500,
    // An ask still open when the step cap ends the phase keeps running in the
    // background up to this long. Its rows are kept for the title
    // (lateRowsTtlMs) and carried by the next run and the next provider-cache
    // hit. Nov measured vega 9.2 s and quantum 10.8-14.1 s against the 5 s
    // cap: about 5 real answers a day were lost. null: asks end at the cap.
    lateAskMs: 20000,
    // Same as apiServer's PROVIDER_PARTIAL_TTL_MS: a late row lives as long
    // as the partial answer it heals.
    lateRowsTtlMs: 5 * 60 * 1000,
};
// Replaceable for tests. (No TMDB lookup: "Original" never takes the
// title's original_language, see sourceLanguage.)
const _deps = {};

const DISGUISE_CACHE_MS = 6 * 60 * 60 * 1000;

// Headers the stream host gets through /m3u8-proxy. The scraper sent VidBolt's
// own Referer/Origin on every playlist and segment fetch.
// STREAM_HEADERS is today's value (exported); rows use streamHeaders(), which
// follows a config edit or a heal of the VidBolt host.
const STREAM_HEADERS = { 'User-Agent': UA, Referer: `${ORIGIN}/`, Origin: ORIGIN };
const upstream = require('../utils/upstreamBase');
const selfheal = require('../lib/selfheal/config');
const callConfig = new (require('node:async_hooks').AsyncLocalStorage)();
const strip = (u) => String(u).replace(/\/+$/, '');
const mmSeed = () => strip(selfheal.cfg('multimovies', 'bases', CONFIG_DEFAULTS.bases)[0]);
// The live VidBolt origin for THIS call (a heal or remote edit wins over today's).
function origin() { return callConfig.getStore()?.origin || upstream.getBase('multimovies', mmSeed()); }
function streamHeaders() {
    const o = origin();
    return { 'User-Agent': UA, Referer: `${o}/`, Origin: o };
}
// The same path checks as the admin form (lib/providers/configFields, review finding 7).
const { pathRule } = require('../lib/providers/configFields');
function resolvePath() {
    const p = callConfig.getStore()?.resolvePath || selfheal.cfg('multimovies', 'resolvePath', CONFIG_DEFAULTS.resolvePath);
    return pathRule('mmResolvePath')(p) ? p : CONFIG_DEFAULTS.resolvePath;
}
// healRun: the VidBolt discovery chain (lib/selfheal/vidbolt.js), one per
// rediscover, so its GET and validation caps are per run.
// The VidBolt player page path (`/movie/{id}`), used as Referer and for the
// server-list page. Config or a `playerPath` heal may change it.
const playerTrial = new (require('node:async_hooks').AsyncLocalStorage)();
function playerPath(tmdbId) {
    const t = playerTrial.getStore() || callConfig.getStore()?.playerPath || selfheal.cfg('multimovies', 'playerPath', CONFIG_DEFAULTS.playerPath);
    return (pathRule('mmPlayerPath')(t) ? t : CONFIG_DEFAULTS.playerPath).replace('{id}', tmdbId);
}
const UPSTREAM = {
    name: 'multimovies',
    get seed() { return mmSeed(); },
    healRun: () => require('../lib/selfheal/vidbolt').createRun({
        ownResolvePath: (path, fn, t) => playerTrial.run(path, () => fn(t.tmdbId,t.mediaType,t.season,t.episode)),
    }),
};

function embedPath(tmdbId, mediaType, season, episode) {
    return mediaType === 'tv'
        ? `tv/${tmdbId}/${season || 1}/${episode || 1}`
        : `movie/${tmdbId}`;
}

// `server` null: VidBolt picks. Else `only=<server>`.
function resolveUrl(tmdbId, mediaType, season, episode, server = null) {
    const base = mediaType === 'tv'
        ? `${origin()}${resolvePath()}?type=tv&id=${tmdbId}&season=${season || 1}&episode=${episode || 1}`
        : `${origin()}${resolvePath()}?type=movie&id=${tmdbId}`;
    return server ? `${base}&only=${encodeURIComponent(server)}` : base;
}

// Server ids from the embed page's config JSON ("servers":[{"id":"orion",...}]).
// null when the page has none we can read.
function parseServerIds(html) {
    const m = /"servers"\s*:\s*(\[[^\]]*\])/.exec(String(html || ''));
    if (!m) return null;
    try {
        const ids = JSON.parse(m[1]).map((s) => s && s.id).filter((id) => typeof id === 'string' && /^[a-z0-9_-]{1,32}$/i.test(id));
        return ids.length ? [...new Set(ids)] : null;
    } catch { return null; }
}

// Last server list read from an embed page: { ids, at }.
let serverList = null;
// VidBolt rate-limits per IP: about 16 /api/resolve calls inside ~15 s gave
// HTTP 429 on every call (2026-11-21 14:26-14:27 UTC, this Mac). After a 429
// the per-server fan-out (7 calls) pauses and only the plain resolve runs.
// 2026-11-25: a 429 on the plain resolve is VidBolt limiting the whole IP,
// so the per-server asks pause for throttleCooldownMs (no burst). A 429 on one
// `only=<server>` ask pauses only that server (serverPausedUntil), logged, so
// one limited server no longer silences every other server for every title.
let throttledUntil = 0;
const serverPausedUntil = new Map(); // server id -> ms epoch
// Bumped by _clearServerList so a late answer from an earlier call (tests)
// cannot write into a later call's server health.
let healthGen = 0;
let serverIdentity = null;
function clearServerState() { serverList = null; throttledUntil = 0; serverHealth.clear(); serverPausedUntil.clear(); lateRows.clear(); healthGen += 1; }

// Rows from VidBolt answers that landed after the step cap ended their call.
// title key -> Map(masterKey -> { row, server, at }). Read by the next run of
// the title; also handed to languagesLater so a provider-cache hit of the
// partial answer carries them. latePending: background heals (tests).
const lateRows = new Map();
const latePending = new Set();
function lateRowsFor(titleKey) {
    const m = lateRows.get(titleKey);
    if (!m) return [];
    const now = Date.now();
    for (const [k, e] of m) if (now - e.at > _config.lateRowsTtlMs) m.delete(k);
    if (!m.size) { lateRows.delete(titleKey); return []; }
    return [...m.entries()].map(([k, e]) => ({ k, ...e }));
}
// Review 2026-12-19 finding 6: titles never asked again kept their rows until
// restart. Every write prunes expired entries of all titles and keeps at most
// LATE_TITLES_MAX titles (oldest written dropped first).
const LATE_TITLES_MAX = 500;
function rememberLate(titleKey, entries, at = Date.now()) {
    const now = Date.now();
    for (const [t, m] of lateRows) {
        for (const [k, e] of m) if (now - e.at > _config.lateRowsTtlMs) m.delete(k);
        if (!m.size) lateRows.delete(t);
    }
    let kept = lateRows.get(titleKey);
    if (kept) lateRows.delete(titleKey); // re-insert: newest last
    else kept = new Map();
    for (const { k, row, server } of entries) kept.set(k, { row, server, at });
    if (kept.size) lateRows.set(titleKey, kept);
    while (lateRows.size > LATE_TITLES_MAX) lateRows.delete(lateRows.keys().next().value);
}
upstream.onHostApplied((name) => { if (name === 'multimovies') { clearServerState(); serverIdentity = null; } });

// PER-SERVER COOLDOWN (owner ruling 2026-11-21). A server with no 2xx answer
// (cut, timeout, HTTP error; a 429 leaves the streak as is) on COOLDOWN_STREAK asks in a row, across
// titles, is not asked for COOLDOWN_MS, and its absence does not make a result
// partial. After the hour one ask probes it (one at a time): 2xx clears the
// streak, anything else starts another hour. quantum was unheard on 14 of 14
// counted runs (2026-11-21), which made every answer partial and uncached.
// callisto is never cooled: it carries the Telugu masters (RRR, 1423253).
const COOLDOWN_STREAK = 3;
const NEVER_COOLED = new Set(['callisto']);
// id -> { streak, until, probing }
const serverHealth = new Map();
function health(id) {
    if (!serverHealth.has(id)) serverHealth.set(id, { streak: 0, until: 0, probing: false });
    return serverHealth.get(id);
}
// True when `id` must not be asked now. Claims the single probe when the hour is over.
function cooling(id) {
    if (NEVER_COOLED.has(id)) return false;
    const h = health(id);
    if (h.streak < COOLDOWN_STREAK) return false;
    if (Date.now() < h.until || h.probing) return true;
    h.probing = true;
    console.log(`[multimovies] server-cooldown probe ${id} streak=${h.streak}`);
    return false;
}
function recordServer(id, ok) {
    const h = health(id);
    h.probing = false;
    if (ok) {
        if (h.streak >= COOLDOWN_STREAK) console.log(`multimovies: server-cooldown ${id} off streak=0`);
        h.streak = 0;
        h.until = 0;
        return;
    }
    h.streak += 1;
    if (h.streak >= COOLDOWN_STREAK && !NEVER_COOLED.has(id)) {
        h.until = Date.now() + _config.cooldownMs;
        console.log(`multimovies: server-cooldown ${id} on streak=${h.streak}`);
    }
}
function knownServers() {
    return serverList && Date.now() - serverList.at < SERVER_LIST_TTL_MS ? serverList.ids : null;
}

// A master's stable identity across servers and re-resolves: the sacdn encode
// id when the url names one, else the inner host + path (the query holds
// rotating signatures). `?url=` wrappers (dash-hls-bridge) are unwrapped up to
// 3 deep. Same rule as the APK's MultiMoviesResolver.masterKey.
function masterKey(url) {
    let u = String(url || '');
    for (let i = 0; i < 3; i++) {
        let inner = null;
        try { inner = new URL(u).searchParams.get('url'); } catch { break; }
        if (!inner || !/^https?:/i.test(inner)) break;
        u = inner;
    }
    const id = /\/(\d{10,})_/.exec(u);
    if (id) return id[1];
    try { const p = new URL(u); return p.host + p.pathname; } catch { return u.split('?')[0]; }
}

// "[4] Telugu", "1. English", "Hindi (Original)" -> "Telugu", "English", "Hindi".
function cleanName(name) {
    return String(name || '')
        .replace(/^\s*(\[\d+\]|\d+[.)])\s*/, '')
        .replace(/\s*\(.*\)\s*$/, '')
        .trim();
}

// A rendition NAME that says nothing about language ("Audio", "Track 1").
// The RRR bridge masters (MovieBox via dash-hls-bridge) all use NAME="Audio"
// with no LANGUAGE (2026-11-21), so their rows read languages ['Audio'].
const GENERIC_AUDIO_NAME = /^(audio|audio\s*\d+|track\s*\d*|default|main|aac|stereo|sound)$/i;

// VidBolt's /api/resolve `language` for one source, when it names a KNOWN
// audio language (knownLanguage: no title-cased junk like "Hindi dubbed").
// MovieBox "<lang> sub" sources carry the original audio with subtitles, so
// they are never an audio language. "Original" names no language: it is NOT
// the title's TMDB original_language. Live 2026-11-22: Vidrift's RRR
// "Original" (TMDB te) is byte-identical to this provider's "English" RRR
// source and speech ID reads ta/hi; Jailer's "Original" (TMDB ta) is
// byte-identical to a MovieBox Malayalam source (ml 1.00). Unknown, never a
// guessed tag. The row keeps "Original" as its label.
function sourceLanguage(src) {
    const raw = String((src && src.language) || '').trim();
    if (!raw || /\bsub(s|bed|titles?)?$/i.test(raw)) return null;
    if (/^original$/i.test(raw)) return null;
    return knownLanguage(raw);
}

const TELUGU = 'Telugu';

// Several sources of one title may each say "Telugu". Live 2026-11-22, RRR:
// VidBolt lists 5820588283537016992 and 5355663801620775816 both as Telugu;
// speech ID reads the first as Tamil (ta 0.60/0.37/0.52) and the second as
// Telugu (te 1.00), and the owner hears the same every time. Only one Telugu
// claim stands: the LAST listed in the first answer that lists two or more.
// Claims never listed together have no order: none stands (unknown over
// wrong). Telugu only, because a wrong Telugu row plays first (Telugu-first
// ranking); Jailer's two "Malayalam" sources are both Malayalam (ml 1.00).
// `lists`: each answer's sources, in answer order. Returns the winning
// masterKey, or null when there is one claim or none (nothing to drop).
// `out(key)`: a claim its own header contradicts. It never wins, but it keeps
// its place in the listing: an answer that lists it beside another claim
// still orders them, and the last claim in it that is not out wins. Review
// of app 1.2.110, fault 3: [[A 1080p, B 480p tam], [C]] lost Telugu on all
// three rows when B was taken out first; A, as at b2f8b37, keeps it.
// Pure, exported.
function teluguClaimWinner(lists, out = () => false) {
    const claims = (list) => [...new Set((list || [])
        .filter((s) => s && s.url && sourceLanguage(s) === TELUGU)
        .map((s) => masterKey(s.url)))];
    const all = new Set((lists || []).flatMap(claims).filter((k) => !out(k)));
    if (all.size < 2) return null;
    for (const list of lists) {
        const keys = claims(list);
        const open = keys.filter((k) => !out(k));
        if (keys.length >= 2 && open.length) return open[open.length - 1];
    }
    return '';
}

// ---- MPD audio lang (2026-11-22, telugu-rule-check.md). Every MovieBox
// source is a bridge over sacdn.hakunaymatata.com/dash/<id>/master.m3u8; the
// bridge drops the DASH `lang`, but index.mpd beside it keeps it, and the
// CloudFront query (Policy, Signature, Key-Pair-Id) signs the whole /dash/<id>/
// folder. Against speech ID on 13 titles: `tel` 6 of 6, tam/kan/hin 4 of 4,
// `eng` 0 of 1 (Vikram's Tamil), `und` no information.
const MPD_HOST = 'sacdn.hakunaymatata.com';
const MPD_EVIDENCE = { tel: TELUGU, te: TELUGU, tam: 'Tamil', ta: 'Tamil', kan: 'Kannada', kn: 'Kannada',
    hin: 'Hindi', hi: 'Hindi', mal: 'Malayalam', ml: 'Malayalam' };

// The signed index.mpd URL for one source, or null when it is not a signed
// sacdn DASH folder. The signature params sit on the innermost URL or on a wrapper.
function mpdUrlOf(url) {
    const layers = [];
    let u = String(url || '');
    for (let i = 0; i < 4; i++) {
        let p;
        try { p = new URL(u); } catch { break; }
        layers.push(p);
        const inner = p.searchParams.get('url');
        if (!inner || !/^https?:/i.test(inner)) break;
        u = inner;
    }
    const target = layers[layers.length - 1];
    if (!target || target.host !== MPD_HOST || !/^\/dash\/[^/]+\//.test(target.pathname)) return null;
    const signed = ['Policy', 'Signature', 'Key-Pair-Id'];
    // Unsigned, sacdn answers 403: no MPD to read.
    const from = [...layers].reverse().find((l) => signed.every((k) => l.searchParams.has(k)));
    if (!from) return null;
    const q = signed.map((k) => `${k}=${encodeURIComponent(from.searchParams.get(k))}`).join('&');
    return `https://${MPD_HOST}${target.pathname.replace(/[^/]*$/, 'index.mpd')}?${q}`;
}

// The audio `lang` of an MPD, lower case, when its audio AdaptationSets name
// exactly one; else null (none, several, or empty).
function mpdAudioLang(text) {
    const langs = new Set();
    for (const m of String(text || '').matchAll(/<AdaptationSet\b[^>]*>/g)) {
        const tag = m[0];
        if (!/contentType="audio"|mimeType="audio\//.test(tag)) continue;
        const l = (/\slang="([^"]*)"/.exec(tag) || [])[1];
        if (l && l.trim()) langs.add(l.trim().toLowerCase());
    }
    return langs.size === 1 ? [...langs][0] : null;
}

// The winner's quality twins: when the winning Telugu claim is an mp4 file,
// the other Telugu mp4 files of the same answer at another quality are the
// same listing (atlas lists each language at 1080p and 480p, 2026-12-19).
// They keep Telugu. HLS claims are untouched (RRR's two "Telugu" masters).
function mp4Siblings(lists, winner) {
    const out = new Set();
    if (!winner) return out;
    for (const list of lists || []) {
        const w = (list || []).find((s) => s && s.url && masterKey(s.url) === winner);
        if (!w || w.kind !== 'mp4') continue;
        for (const s of list) {
            if (s && s.url && s.kind === 'mp4' && sourceLanguage(s) === TELUGU && s.quality !== w.quality) out.add(masterKey(s.url));
        }
    }
    return out;
}

// Pure. `lists`: each answer's sources in arrival order. `mpd`: masterKey ->
// { ok: true, lang } | { ok: false, error }; a key with no entry has no MPD.
// Returns { fallback, why, claims, tel, fixed, sources: masterKey ->
// { listed, language, drop, reason, mpd } }. `language` is what the source's
// lone untagged rendition is stamped with.
//  - MPD `tel`/`te`: Telugu, whatever the label ("Kurdish sub" Devara).
//  - Listed Telugu with any other or no tag: Telugu dropped, unverified.
//  - A listed language that a tam/kan/hin/mal tag contradicts: the tag.
//  - `eng`, `und`, no tag: the label stands.
// Fallback (any MPD failed, or a Telugu claim has no MPD or only an mp4
// header that is not tel): the old rule, "last listed wins"
// (teluguClaimWinner), for the whole title, with two exceptions by the
// claim's own tag (MPD or mp4 header):
//  - tel/te (proven): never drops, whatever the listing order.
//  - tam/kan/hin/mal (contradicted): never wins; it drops Telugu when another
//    Telugu claim exists. MPD tags of these codes matched speech ID 4 of 4
//    (telugu-rule-check.md); `eng` (0 of 1) and `und` are no evidence.
// The row stays in every case; only its Telugu label is at stake.
const provenTelugu = (e) => Boolean(e && e.ok && MPD_EVIDENCE[e.lang] === TELUGU);
const contradictsTelugu = (e) => Boolean(e && e.ok && MPD_EVIDENCE[e.lang] && MPD_EVIDENCE[e.lang] !== TELUGU);
function mpdLanguagePlan(lists, mpd) {
    const sources = new Map();
    for (const src of (lists || []).flat()) {
        if (!src || !src.url) continue;
        const k = masterKey(src.url);
        if (!sources.has(k)) sources.set(k, { listed: sourceLanguage(src), language: sourceLanguage(src), drop: false, reason: null, mpd: null });
    }
    const keys = [...sources.keys()];
    const claims = keys.filter((k) => sources.get(k).listed === TELUGU).length;
    const failed = keys.filter((k) => mpd.has(k) && !mpd.get(k).ok);
    // An mp4 header that is not tel is no MPD: the title stays on the fallback.
    const unsigned = keys.filter((k) => sources.get(k).listed === TELUGU
        && (!mpd.has(k) || (mpd.get(k).header === 'mp4' && !provenTelugu(mpd.get(k)))));
    if (failed.length || unsigned.length) {
        // Dhootha 200946, 2026-12-26: three header-proven mp4 files lost Telugu
        // to a later VidBolt HLS claim. Proven claims never drop; contradicted
        // claims never win; only the unproven follow "last listed wins".
        const proven = (k) => provenTelugu(mpd.get(k));
        const contradicted = (k) => sources.get(k).listed === TELUGU && contradictsTelugu(mpd.get(k));
        const open = (lists || []).map((l) => (l || []).filter((x) => !(x && x.url && contradicted(masterKey(x.url)))));
        const winner = teluguClaimWinner(lists, contradicted);
        const siblings = mp4Siblings(open, winner);
        const others = keys.filter((k) => sources.get(k).listed === TELUGU && !contradicted(k)).length;
        for (const [k, s] of sources) {
            if (s.listed !== TELUGU || proven(k)) continue;
            if (contradicted(k) && others > 0) {
                Object.assign(s, { language: null, drop: true, reason: 'mpd', mpd: mpd.get(k).lang });
            } else if (!contradicted(k) && winner !== null && winner !== k && !siblings.has(k)) {
                Object.assign(s, { language: null, drop: true, reason: 'duplicate' });
            }
        }
        const why = [failed.length ? `mpd failed ${failed.map((k) => `${k}(${mpd.get(k).error})`).join(',')}` : '',
            unsigned.length ? `no mpd for Telugu claim ${unsigned.join(',')}` : ''].filter(Boolean).join('; ');
        return { fallback: true, why, claims, tel: 0, fixed: 0, sources, winner };
    }
    let tel = 0;
    let fixed = 0;
    for (const [k, s] of sources) {
        const code = mpd.has(k) ? mpd.get(k).lang : null;
        s.mpd = code;
        const evidence = code ? MPD_EVIDENCE[code] || null : null;
        if (evidence === TELUGU) {
            tel += 1;
            if (s.listed !== TELUGU) { s.language = TELUGU; fixed += 1; }
        } else if (s.listed === TELUGU) {
            Object.assign(s, { language: null, drop: true, reason: 'mpd' });
            fixed += 1;
        } else if (evidence && s.listed && evidence !== s.listed) {
            s.language = evidence;
            fixed += 1;
        }
    }
    return { fallback: false, why: null, claims, tel, fixed, sources };
}

// One audio[] entry per AUDIO rendition the master declares. LANGUAGE wins.
// The source's language is stamped only when the master has exactly ONE
// AUDIO rendition, untagged with a generic NAME: several renditions are left
// as the master states (one source language cannot name them all). Anything
// else falls back to its NAME so no tag is lost.
function audioFromMaster(text, baseUrl, deadUrls = null, srcLanguage = null) {
    const all = hls.parseMedia(text, baseUrl, 'AUDIO');
    const single = all.length === 1;
    return all.filter((m) => !(deadUrls && m.url && deadUrls.has(m.url))).map((m) => {
        const code = String(m.languageCode || '').trim();
        const name = cleanName(m.name);
        const language = code && !/^(und|unk|mul|zxx)$/i.test(code) ? code
            : (single && srcLanguage && (!name || GENERIC_AUDIO_NAME.test(name))) ? srcLanguage
            // A generic NAME ("Audio") is not a language: RRR 579974 shipped
            // languages ["Audio"] (2026-11-24). It stays in `name` only.
            : (name && !GENERIC_AUDIO_NAME.test(name)) ? name : null;
        return { language, name: cleanName(m.name) || null, channels: m.channels || null, codec: null };
    });
}

// Display tier from width first: 1920x800 is a letterboxed 1080p encode, and
// height alone snaps it to 720p.
function tierOf(level) {
    const w = Number(level && level.width) || 0;
    const h = Number(level && level.height) || 0;
    if (w >= 3200 || h >= 2000) return '2160p';
    if (w >= 2400 || h >= 1400) return '1440p';
    if (w >= 1800 || h >= 1000) return '1080p';
    if (w >= 1200 || h >= 700) return '720p';
    if (w >= 800 || h >= 460) return '480p';
    if (w > 0 || h > 0) return '360p';
    return null;
}

// Telugu first, then the rest in master order. Only the order changes.
function teluguFirst(langs) {
    const isTe = (l) => /^(te|tel|telugu)$/i.test(String(l));
    return [...langs.filter(isTe), ...langs.filter((l) => !isTe(l))];
}

// VidBolt masters carry no CODECS, but the sacdn path names the encode
// (..._1080_h265_956/master.m3u8) and its init segments sniff as hev1. Tag it
// so a browser that cannot decode HEVC skips the row (web codecSupport.js).
// The bridge wraps the sacdn url in ?url=, so the decoded url is checked too.
function videoCodecOf(masterText, masterUrl) {
    const stated = hls.videoCodecFamily(hls.masterCodecs(masterText));
    if (stated) return stated;
    let u = String(masterUrl || '');
    try { u += ' ' + decodeURIComponent(u); } catch { /* keep raw */ }
    return /_h265_/i.test(u) ? 'hevc' : null;
}

// An HLS playlist URL (.m3u8 in the path, or in a ?url= the bridge wraps).
// Old APKs (1.2.40) sideload row.subtitles as VTT, and a playlist there
// blocked start on a phone. The master already carries the HLS subtitle
// track, so only real vtt/srt files go in row.subtitles.
function isHlsPlaylistUrl(url) {
    let u = String(url || '');
    try { u += ' ' + decodeURIComponent(u); } catch { /* keep raw */ }
    return /\.m3u8?(?=$|[?#&\s])/i.test(u);
}

// Pure: the stream row for one fetched master. Exported for tests.
// `opts.dropLabel`: this source's "Telugu" is not stamped on the rendition
// (`opts.reason` 'mpd': its MPD tag is not tel; 'duplicate': it lost
// teluguClaimWinner in the fallback). `opts.language`: the language to stamp
// in place of the listed one (mpdLanguagePlan).
function streamFromMaster(src, masterText, masterUrl, deadAudioUrls = null, opts = null) {
    // A media playlist (server vega, 2026-12-19: no variants, muxed TS that
    // plays) is one level at the listed quality, its audio the listed language.
    const media = isMediaPlaylist(masterText);
    const levels = media ? [{ url: masterUrl, height: listedHeight(src), width: 0, bandwidth: 0, codecs: null }]
        : hls.parseLevels(masterText, masterUrl);
    if (!levels.length) return null;
    const o = opts && typeof opts === 'object' ? opts : {};
    const dropLabel = Boolean(o.dropLabel);
    const listed = sourceLanguage(src);
    // `o.language` (mpdLanguagePlan) replaces the listed language when given.
    const stamp = dropLabel ? null : ('language' in o ? o.language : listed);
    const audio = media ? listedAudio(stamp) : audioFromMaster(masterText, masterUrl, deadAudioUrls, stamp);
    const languages = teluguFirst([...new Set(audio.map((a) => a.language).filter(Boolean))]);
    const quality = tierOf(levels[0]) || (/\b(2160|1440|1080|720|480|360)p\b/i.exec(src.quality || '') || [])[0] || 'Auto';
    const subtitles = hls.parseMedia(masterText, masterUrl, 'SUBTITLES')
        .filter((s) => s.url && !isHlsPlaylistUrl(s.url))
        .map((s, i) => ({ url: s.url, lang: s.languageCode || s.name || `Subtitle ${i + 1}`, id: `mm-sub-${i}` }));
    // A lone rendition that names no language ("Audio") under an "Original"
    // source reads "Original", as listed.
    const isOriginal = /^original$/i.test(String((src && src.language) || '').trim());
    const named = languages.filter((l) => knownLanguage(l));
    const label = audio.length > 1 ? 'Multi Audio'
        : (isOriginal && !named.length) ? 'Original' : (languages[0] || 'Unknown');
    // No language word in the note: normaliseStream reads language words from
    // name/title when languages[] is empty. The listed label and the MPD tag
    // are in the `telugu-claim dropped` log line.
    const note = dropLabel && listed && !named.includes(listed)
        ? (o.reason === 'mpd' ? ' [audio tag disagrees, unverified]' : ' [duplicate listing, unverified]') : '';
    return {
        name: `MultiMovies | ${quality} | ${label}`,
        title: `MultiMovies · VidBolt · ${label}${languages.length ? ` (${languages.join(', ')})` : ''}${note}`,
        url: masterUrl,
        provider: 'multimovies',
        quality,
        container: 'hls',
        languages,
        audio,
        selectableAudio: !media && audio.length > 0,
        levels: levels.map((l) => ({ height: l.height, quality: tierOf(l), bandwidth: l.bandwidth, codecs: l.codecs })),
        codecs: hls.masterCodecs(masterText),
        videoCodec: videoCodecOf(masterText, masterUrl),
        subtitles,
        headers: rowHeaders(src),
    };
}

// No variants, but segments: a playable media playlist.
function isMediaPlaylist(text) {
    return !hls.parseLevels(text, 'https://x.invalid/').length && /^#EXTINF/m.test(String(text || ''));
}
function listedHeight(src) {
    return Number((/\b(2160|1440|1080|720|480|360)p\b/i.exec((src && src.quality) || '') || [])[1]) || 0;
}
// One untagged track stamped with the source's language (the dash-direct
// shape), so normaliseStream and linkedResolver read the language from audio[].
function listedAudio(language) {
    return language ? [{ language, name: null, channels: null, codec: null }] : [];
}
// An untagged row whose first segment's PMT names its audio: the tag labels
// it (CLAUDE.md rule 1: never lose audio information). A row that already
// has languages keeps them; und/no PMT changes nothing.
// `claim` { reason, listed }: the language plan dropped this row's listed
// claim. 'mpd': its MPD tag disagreed, so the segment tag neither restores
// nor replaces it: the row keeps its note and stays unverified. 'duplicate'
// (no tag disagreed; Leo 949229, frame-checked): the tag restores the claim
// only when it IS the listed language, and the note stays. A bare English
// tag (encoders write `eng` by default) never labels a row: it would move
// an untagged row down. Review 2026-12-24.
function labelFromSegment(row, tracks, tmdbId, claim = null) {
    const langs = teluguFirst(tsLang.languagesOf(tracks));
    if (!row || (row.languages && row.languages.length) || !langs.length) return;
    const host = hostOf(row.url) || '?';
    const keepOff = (why) => console.log(`[multimovies] segment tag ${langs.join('/')} left off an untagged ${row.quality} row for ${tmdbId} (${host}): ${why}`);
    if (claim && claim.reason === 'mpd') return keepOff('claim dropped, MPD tag disagrees');
    if (claim && !(langs.length === 1 && claim.listed && langs[0] === claim.listed)) return keepOff(`claim ${claim.listed || '?'} dropped (${claim.reason || '?'}), tag is not the listed language`);
    if (langs.every((l) => l === 'English')) return keepOff('bare eng tag, an encoder default');
    const note = (/ \[[^\]]*\]$/.exec(row.title || '') || [''])[0];
    row.languages = langs;
    row.languageSource = 'ts-pmt';
    if (!row.audio || !row.audio.length) row.audio = langs.map((language) => ({ language, name: null, channels: null, codec: null, tagged: true }));
    const label = langs.length > 1 ? 'Multi Audio' : langs[0];
    row.name = `MultiMovies | ${row.quality} | ${label}`;
    row.title = `MultiMovies · VidBolt · ${label} (${langs.join(', ')})${note}`;
    console.log(`[multimovies] segment tag ${langs.join('/')} labels an untagged ${row.quality} row for ${tmdbId} (${host})`);
}
// The headers a row's playlist, segment and file fetches carry. noReferrer:
// the VidBolt player sends no Referer, and its file CDN answers 429 to one.
function rowHeaders(src) {
    const own = src && src.noReferrer ? { 'User-Agent': UA } : streamHeaders();
    // A host whose header profile was learned (lib/selfheal/headerProfile.js:
    // 403/429 with a Referer, 2xx without, or the reverse) starts with it.
    return src && src.url ? headerProfile.headerBook().apply(src.url, own, streamHeaders()) : own;
}

// Pure: the row for one progressive mp4 source (kind "mp4"). Exported for tests.
// `opts` as for streamFromMaster.
function streamFromFile(src, opts = null) {
    const o = opts && typeof opts === 'object' ? opts : {};
    const listed = sourceLanguage(src);
    const language = o.dropLabel ? null : ('language' in o ? o.language : listed);
    const height = listedHeight(src);
    const quality = height ? `${height}p` : 'Auto';
    const isOriginal = /^original$/i.test(String((src && src.language) || '').trim());
    const label = language || (isOriginal ? 'Original' : 'Unknown');
    const note = o.dropLabel && listed
        ? (o.reason === 'mpd' ? ' [audio tag disagrees, unverified]' : ' [duplicate listing, unverified]') : '';
    return {
        name: `MultiMovies | ${quality} | ${label}`,
        title: `MultiMovies · VidBolt · ${label}${language ? ` (${language})` : ''}${note}`,
        url: src.url,
        provider: 'multimovies',
        quality,
        container: 'mp4',
        languages: language ? [language] : [],
        audio: listedAudio(language),
        selectableAudio: false,
        levels: height ? [{ height, quality, bandwidth: 0, codecs: null }] : [],
        codecs: null,
        videoCodec: null,
        subtitles: [],
        headers: rowHeaders(src),
    };
}

// True when the first 16 bytes start with an image header (PNG, JPEG, GIF89).
function looksLikeImage(bytes) {
    const b = Buffer.from(bytes || []);
    const png = b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
    const jpg = b[0] === 0xff && b[1] === 0xd8;
    const gif = b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46;
    return png || jpg || gif;
}

// The scraper's mmDisguised: first segment of the top variant. true / false,
// or null when the probe could not run (fails open: the row is kept).
async function segmentsDisguised(levelUrl) {
    try {
        const res = await fetch(levelUrl, { headers: streamHeaders(), signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
        if (!res.ok) return null;
        const text = await res.text();
        const seg = text.split(/\r?\n/).map((l) => l.trim()).find((l) => l && !l.startsWith('#'));
        if (!seg) return null;
        const r = await fetch(hls.resolveUri(seg, levelUrl), {
            headers: { ...streamHeaders(), Range: 'bytes=0-15' },
            signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
        });
        const head = Buffer.from(await r.arrayBuffer()).subarray(0, 16);
        return looksLikeImage(head);
    } catch (e) {
        console.log(`[multimovies] segment probe failed open: ${e.message}`);
        return null;
    }
}

// Per segment host: { disguised, at } once a check finished, and the in-flight
// check so concurrent resolves share it. A check that could not run is not
// cached, so the next resolve tries again.
const disguiseCache = new Map();
const disguiseInflight = new Map();

function hostOf(url) {
    try { return new URL(url).host; } catch { return null; }
}

// true / false from a finished check on this host, null when unknown. Starts
// a background check when unknown; never waits for it.
function disguisedHost(levelUrl) {
    const host = hostOf(levelUrl);
    if (!host) return null;
    const hit = disguiseCache.get(host);
    if (hit && Date.now() - hit.at < DISGUISE_CACHE_MS) return hit.disguised;
    if (!disguiseInflight.has(host)) {
        const p = segmentsDisguised(levelUrl)
            .then((d) => {
                if (d !== null) disguiseCache.set(host, { disguised: d, at: Date.now() });
                console.log(`[multimovies] segment check host=${host} disguised=${d === null ? 'unknown' : d}`);
            })
            .finally(() => disguiseInflight.delete(host));
        disguiseInflight.set(host, p);
    }
    return null;
}

// HTTP status when the first segment of the master's first listed variant is
// refused (4xx/5xx), else null. Timeout or network error: null (slow is not
// dead). Measured 2026-12-19: VidBolt's relay (proxy.vidbolt.xyz) answers
// 403 {"error":"upstream refused"} on EVERY segment of some sources (RRR
// 579974 Telugu, 1003596 hi/en) while the master and variants answer 200.
// Referer, Origin, UA, Range and client IP made no difference for those
// sources (server dracula's multi-audio master, re-measured 16:42Z). The vega
// media playlists and the atlas mp4 files of the same title play (see
// docs/diagnostics/2026-12-19-vidbolt-revive.md); a refused row must not rank
// as playable. `masterText` null: `masterUrl` is a progressive file, checked
// at its first bytes. `headers`: the row's own (rowHeaders).
// `onHeaders(h)`: called when the check only passed with the other header
// profile (headerProfile.fetchProfiled: one alternate on a 403/429), so the
// row can carry the headers that work instead of sinking.
//
// Answers: a status number (refused), SEGMENT_OK (2xx, media bytes),
// SEGMENT_DISGUISED (2xx, an image header at byte 0), null (could not check,
// or 2xx bytes that are neither) or undefined (no answer in the cap). The verdict is this row's own: the
// relay fronts many origins. Measured 2026-12-24 on RRR 579974, all on
// proxy.vidbolt.xyz: the 6-audio master 403 on every segment, the Tamil and
// Hindi masters 200 MPEG-TS, an untagged master a PNG with TS after it.
// With no verdict on a passing row, the host's 403 (lib/media/deadHosts.js)
// and the 6 h per-host disguise guess sank the Tamil and Hindi rows too.
const SEGMENT_OK = 'ok';
const SEGMENT_DISGUISED = 'disguised';
// `onTracks(tracks)`: the audio tracks the first segment's own PMT names
// (lib/media/tsLanguages.js), read from the same response as the check.
function firstSegmentRefused(masterText, masterUrl, capMs, headers = streamHeaders(), onHeaders = null, onTracks = null) {
    // The cap holds even when a fetch ignores its abort signal.
    let timer;
    // undefined: no answer inside the cap (unknown); null: answered, not refused.
    const cap = new Promise((res) => { timer = setTimeout(() => res(undefined), Math.max(1, capMs)); });
    const status = masterText == null ? fileStatus(masterUrl, capMs, headers, onHeaders) : segmentStatus(masterText, masterUrl, capMs, headers, onHeaders, onTracks);
    return Promise.race([status, cap]).finally(() => clearTimeout(timer));
}
async function fileStatus(url, capMs, headers, onHeaders = null) {
    try {
        const signal = AbortSignal.timeout(Math.max(1, capMs));
        const p = await headerProfile.fetchProfiled(fetch, url, headers, { init: { headers: { Range: 'bytes=0-15' }, signal }, refererHeaders: streamHeaders() });
        const r = p.res;
        if (!r.ok) {
            if (r.body && r.body.cancel) r.body.cancel().catch(() => {});
            return r.status;
        }
        if (onHeaders && JSON.stringify(p.headers) !== JSON.stringify(headers)) onHeaders(p.headers, p.profile);
        return looksLikeMedia(await headBytes(r)) ? SEGMENT_OK : null;
    } catch {
        return null;
    }
}
// True when the first bytes are a media container: MPEG-TS sync at byte 0, an
// ISO-BMFF box (ftyp/styp/moof/moov/sidx/free/mdat) at bytes 4-8, ID3, AAC
// ADTS or Matroska. Anything else (HTML, JSON, text) proves nothing either way.
const MEDIA_BOXES = new Set(['ftyp', 'styp', 'moof', 'moov', 'sidx', 'free', 'mdat']);
function looksLikeMedia(bytes) {
    const b = Buffer.from(bytes || []);
    // 0x47 is also "G": a GIF or a text body ("Gone") is not a TS packet, which
    // always has binary bytes near its header.
    if (b[0] === 0x47 && !looksLikeImage(b) && b.some((x) => x > 0x7e || (x < 0x20 && x !== 9 && x !== 10 && x !== 13))) return true;
    if (b.length >= 8 && MEDIA_BOXES.has(b.subarray(4, 8).toString('latin1'))) return true;
    if (b.length >= 3 && b.subarray(0, 3).toString('latin1') === 'ID3') return true;
    if (b.length >= 2 && b[0] === 0xff && (b[1] & 0xf6) === 0xf0) return true;
    return b.length >= 4 && b.readUInt32BE(0) === 0x1a45dfa3;
}
// Up to `n` first bytes of a body, then the rest is cancelled (a host may
// ignore Range and send the whole segment).
async function headBytes(res, n = 16) {
    if (!res.body || typeof res.body.getReader !== 'function') return Buffer.from(await res.arrayBuffer()).subarray(0, n);
    const reader = res.body.getReader();
    const parts = [];
    let got = 0;
    try {
        while (got < n) {
            const { done, value } = await reader.read();
            if (done) break;
            parts.push(Buffer.from(value));
            got += value.length;
        }
    } finally {
        reader.cancel().catch(() => {});
    }
    return Buffer.concat(parts).subarray(0, n);
}
// The first URI line of a media playlist, reading only as far as it. Relay
// variants are 0.5-1.2 MB (1003596: 504987 b in 796 ms from the laptop).
async function firstUri(resp) {
    const find = (text) => text.split(/\r?\n/).slice(0, -1).map((l) => l.trim()).find((l) => l && !l.startsWith('#'));
    if (!resp.body || typeof resp.body.getReader !== 'function') return find(`${await resp.text()}\n`) || null;
    const reader = resp.body.getReader();
    const dec = new TextDecoder();
    let text = '';
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (value) text += dec.decode(value, { stream: !done });
            const hit = find(done ? `${text}\n` : text);
            if (hit || done || text.length > 256 * 1024) return hit || null;
        }
    } finally {
        reader.cancel().catch(() => {});
    }
}
// PAT and PMT sit in the first TS packets (Leo 949229 VidBolt: PMT in packet
// 3, by byte 564). 20 packets is the same one request, 3.7 KB.
const SEGMENT_HEAD_BYTES = 188 * 20;
async function segmentStatus(masterText, masterUrl, capMs, headers = streamHeaders(), onHeaders = null, onTracks = null) {
    const media = isMediaPlaylist(masterText);
    const level = media ? { url: masterUrl } : hls.parseLevels(masterText, masterUrl)[0];
    if (!level || !level.url) return null;
    try {
        const signal = AbortSignal.timeout(Math.max(1, capMs));
        let seg;
        if (media) {
            seg = String(masterText).split(/\r?\n/).map((l) => l.trim()).find((l) => l && !l.startsWith('#')) || null;
        } else {
            const v = await fetch(level.url, { headers, signal });
            if (!v.ok) return v.status;
            seg = await firstUri(v);
        }
        if (!seg) return null;
        const segUrl = hls.resolveUri(seg, level.url);
        // One alternate header profile on a 403/429. The row's headers change
        // only when the segment sits on the playlist's own host: one header
        // set must then serve both.
        const p = await headerProfile.fetchProfiled(fetch, segUrl, headers, { init: { headers: { Range: `bytes=0-${onTracks ? SEGMENT_HEAD_BYTES - 1 : 15}` }, signal }, refererHeaders: streamHeaders() });
        const r = p.res;
        if (!r.ok) {
            if (r.body && r.body.cancel) r.body.cancel().catch(() => {});
            return r.status;
        }
        if (onHeaders && hostOf(segUrl) === hostOf(masterUrl) && JSON.stringify(p.headers) !== JSON.stringify(headers)) onHeaders(p.headers, p.profile);
        const bytes = await headBytes(r, onTracks ? SEGMENT_HEAD_BYTES : 16);
        const head = bytes.subarray(0, 16);
        const verdict = looksLikeImage(head) ? SEGMENT_DISGUISED : looksLikeMedia(head) ? SEGMENT_OK : null;
        if (verdict === SEGMENT_OK && onTracks && bytes[0] === 0x47) {
            try { onTracks(tsLang.pmtAudioTracks(bytes)); } catch { /* no tag: unknown */ }
        }
        return verdict;
    } catch {
        return null;
    }
}

// Set of AUDIO rendition URLs whose playlist answered an error. A rendition
// that gives no answer within `capMs` is kept, not dropped: slow is not dead,
// and dropping it takes its language out of the ranking (CLAUDE.md rule 1;
// prod 2026-12-19T05:59:09 dropped `ta` for 857598 on an 8000ms timeout).
async function deadAudioUrls(masterText, masterUrl, tmdbId, capMs = _config.audioTimeoutMs) {
    const media = hls.parseMedia(masterText, masterUrl, 'AUDIO').filter((m) => m.url);
    const dead = new Set();
    await Promise.all(media.map(async (m) => {
        const t0 = Date.now();
        try {
            const r = await fetch(m.url, { headers: streamHeaders(), signal: AbortSignal.timeout(Math.max(1, capMs)) });
            if (r.body && r.body.cancel) r.body.cancel().catch(() => {});
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
        } catch (e) {
            if (e.name === 'TimeoutError') {
                console.log(`[multimovies] audio rendition ${m.languageCode || m.name || '?'} kept for ${tmdbId}: `
                    + `no answer in ${capMs}ms, slow is not dead (${Date.now() - t0}ms)`);
                return;
            }
            dead.add(m.url);
            console.log(`[multimovies] audio rendition ${m.languageCode || m.name || '?'} dropped for ${tmdbId}: `
                + `${e.message} (${Date.now() - t0}ms)`);
        }
    }));
    return dead;
}

// One /api/resolve call. { ok: true, server, sources } on 2xx JSON (sources:
// hls only, may be empty); { ok: false, timedOut, error } otherwise.
async function askVidbolt(url, referer, signal, token = null) {
    try {
        const res = await fetch(url, { headers: vidboltProtocol.resolveHeaders(UA, referer, token), redirect: 'manual', signal });
        if (!res.ok) return { ok: false, timedOut: false, status: res.status, error: `HTTP ${res.status}` };
        const body = await res.json();
        const stream = body && body.stream;
        // kind "mp4": a progressive file (server atlas, bcdnt.hakunaymatata.com,
        // 2026-12-19). `noReferrer`: the player sends no Referer, and that CDN
        // answers 429 to one (Telugu 1080p: 206 ftyp without, 429 with).
        const noReferrer = Boolean(stream && stream.noReferrer);
        const listed = ((stream && stream.sources) || []).filter((s) => s && s.url);
        const sources = listed.filter((s) => s.kind === 'hls' || s.kind === 'mp4')
            .map((s) => (noReferrer ? { ...s, noReferrer } : s));
        // Listed in a kind we cannot play yet: counted (drop accounting), never silent.
        const skipped = listed.filter((s) => s.kind !== 'hls' && s.kind !== 'mp4').map((s) => ({ url: s.url, kind: String(s.kind || '?').slice(0, 16) }));
        return { ok: true, server: (stream && stream.server) || null, sources, skipped };
    } catch (e) {
        const timedOut = e && (e.name === 'TimeoutError' || e.name === 'AbortError');
        return { ok: false, timedOut, error: timedOut ? 'no answer in time' : (e && e.message) || String(e) };
    }
}

async function getMultimoviesStreams(tmdbId, mediaType = 'movie', seasonNum = null, episodeNum = null) {
    if (!callConfig.getStore()) return callConfig.run({ origin: origin(), resolvePath: resolvePath(),
        playerPath: selfheal.cfg('multimovies','playerPath',CONFIG_DEFAULTS.playerPath) },
        () => getMultimoviesStreams(tmdbId,mediaType,seasonNum,episodeNum));
    const trial = upstream.pinned('multimovies');
    const identity = `${origin()}|${resolvePath()}|${playerPath(0)}`;
    if (!trial && serverIdentity !== identity) { if (serverIdentity !== null) clearServerState(); serverIdentity = identity; }
    const type = mediaType === 'tv' ? 'tv' : 'movie';
    console.log(`[multimovies] Fetching streams for TMDB ID: ${tmdbId}, Type: ${type}`);
    const t0 = Date.now();
    const deadline = t0 + _config.budgetMs;
    const left = () => deadline - Date.now();
    const path = embedPath(tmdbId, type, seasonNum, episodeNum);
    const referer = type === 'movie' ? `${origin()}${playerPath(tmdbId)}` : `${origin()}/${path}`;
    const phase = new AbortController();
    const stepSignal = () => AbortSignal.any([phase.signal, AbortSignal.timeout(Math.max(1, Math.min(_config.bootstrapStepMs, left())))]);
    const bootstrapGeneration = healthGen;
    const bootstrap = vidboltProtocol.bootstrap(fetch, referer, UA, stepSignal())
        .catch(() => ({ html: null, token: null, status: 0 }));
    // VidBolt asks are NOT aborted when the settle ends the phase: an ask cut
    // by the settle keeps running to its own step cap in the background, so
    // its real outcome (late 2xx, timeout, error) feeds the server cooldown.
    // No extra request is sent; only the open one is allowed to finish.
    // With lateAskMs set the ask outlives the step cap (and the budget): the
    // phase still ends at the cap, and a late 2xx heals the next request.
    const askSignal = () => AbortSignal.timeout(_config.lateAskMs == null
        ? Math.max(1, Math.min(_config.resolveStepMs, left()))
        : Math.max(1, _config.resolveStepMs, _config.lateAskMs));
    const titleKey = `${type}:${tmdbId}:${seasonNum ?? ''}:${episodeNum ?? ''}`;
    // Drop accounting (lib/selfheal/dropAccount.js): what VidBolt listed, what
    // became a row, and why each other source went. variantOf: masterKey ->
    // the server that listed it first.
    const acct = dropAccount.createDropAccount('multimovies', { tmdbId });
    const variantOf = new Map();
    const dropWhy = new Map();
    const skippedSeen = new Set();
    // labelDrops: Telugu claims the language plan left unverified (the row
    // stays, its tag does not). Called once, at each return with rows.
    const finish = (rows, labelDrops = 0) => {
        for (const [k, why] of dropWhy) acct.drop(why, variantOf.get(k));
        if (labelDrops) acct.drop('label', null, labelDrops);
        for (const r of rows) acct.keep(r, r.variant || null);
        return dropAccount.attach(rows, dropAccount.record(acct.summary(rows)));
    };

    // A /dash/ source -> one dash-direct row, or null when its index.mpd GET
    // failed (then masterJob tries the bridge as before). Liveness is that
    // GET: 200 and a video Representation. The bridge is not asked.
    const dashJob = async (src, k, planOf = langPlan) => {
        const m = await mpds.get(k);
        if (!m || !m.ok) {
            // No usable MPD: the old bridge path, so no row is lost to it.
            console.log(`[multimovies] mpd unreadable for ${tmdbId} ${k}: ${(m && m.error) || 'no mpd'} - bridge path`);
            return null;
        }
        const plan = await planOf();
        const d = plan.sources.get(k);
        // The plan decides (mpd-lang rule). Only in its fallback (another
        // source's MPD failed) does this source's own MPD tag win, as evidence.
        const own = plan.fallback && m.lang ? MPD_EVIDENCE[m.lang] || null : null;
        const language = own || (d ? (d.drop ? null : d.language) : sourceLanguage(src));
        const vmUrl = mmDash.masterUrlFor(mmDash.envBase(), m.mpdUrl, language || '-');
        // The row's master: the route's shape, one untagged "Audio" rendition
        // so streamFromMaster stamps `language` exactly as on bridge rows.
        const rowMaster = mpdHls.masterPlaylist(m.parsed, (rep) => `${vmUrl.split('?')[0].replace(/master\.m3u8$/, '')}${rep.id}.m3u8`,
            { language: { code: null, name: 'Audio' } });
        const row = streamFromMaster(src, rowMaster, vmUrl, null,
            own ? { language: own } : d ? { language: d.language, dropLabel: d.drop, reason: d.reason } : null);
        if (!row) return null;
        const vcodec = m.parsed.reps.find((r) => r.kind === 'video' && r.codecs);
        row.videoCodec = hls.videoCodecFamily(vcodec && vcodec.codecs) || videoCodecOf('', src.url);
        // VM route + sacdn segments need no request headers; the route serves
        // its own playlists, so /m3u8-proxy never wraps it.
        row.headers = {};
        row.__noProxy = true;
        row.dashDirect = true;
        console.log(`[multimovies] master lists ${row.audio.length} audio rendition(s): `
            + `${row.audio.map((a) => a.language || '?').join('/')} - selectable (dash-direct, mpd ${m.lang || '-'})`);
        return row;
    };

    // One master -> one row (or null). Starts as soon as its server answers.
    // `late`: a source from an answer after the step cap. Its fetches are not
    // held to the call budget (the call has returned) and it takes the
    // late plan (latePlan) for its language.
    const masterJob = (src, late = null) => masterRow(src, late).then(async (row) => {
        if (!row) return row;
        const k = masterKey(src.url);
        if (mpds.has(k)) await mpds.get(k);
        const len = lengths.get(k);
        if (len && !(row.durationSec > 0)) { row.durationSec = len.sec; row.durationSource = len.source; }
        return row;
    });
    const masterRow = async (src, late = null) => {
        const planOf = late ? late.plan : langPlan;
        const leftNow = late ? () => Infinity : left;
        const dk = masterKey(src.url);
        if (mpdUrlOf(src.url) && mpds.has(dk)) {
            const direct = await dashJob(src, dk, planOf);
            if (direct) return direct;
        }
        const headers = rowHeaders(src);
        if (src.kind === 'mp4') {
            // A progressive file: no playlist to read. Its first bytes are the check.
            let healed = null;
            const check = firstSegmentRefused(null, src.url, Math.max(1, Math.min(_config.segmentCheckMs, leftNow())), headers, (h, profile) => { healed = { h, profile }; });
            const d = (await planOf()).sources.get(dk);
            const row = streamFromFile(src, d ? { language: d.language, dropLabel: d.drop, reason: d.reason } : null);
            const refused = await check;
            if (healed) {
                row.headers = healed.h;
                console.log(`[selfheal] header-heal multimovies ${hostOf(src.url) || '?'} for ${tmdbId}: row headers now ${healed.profile} (first bytes refused with the other profile)`);
            }
            if (refused === SEGMENT_OK) {
                row.byteCheck = { ok: true };
            } else if (refused) {
                row.byteCheck = { ok: false, reason: `segment http ${refused}` };
                console.log(`[multimovies] first bytes refused for ${tmdbId}: http ${refused} (${hostOf(src.url) || '?'}), row sinks`);
            } else if (refused === undefined) {
                console.log(`[multimovies] first bytes unchecked for ${tmdbId}: no answer in time (${hostOf(src.url) || '?'}), row unmarked`);
            }
            console.log(`[multimovies] mp4 file ${row.quality} ${row.languages.join('/') || '?'} (${hostOf(src.url) || '?'})`);
            return row;
        }
        let text;
        try {
            const cap = Math.min(MASTER_TIMEOUT_MS, leftNow());
            if (cap <= 0) throw new Error('budget exhausted');
            const r = await fetch(src.url, { headers, signal: AbortSignal.timeout(cap) });
            if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { status: r.status });
            text = await r.text();
        } catch (e) {
            dropWhy.set(dk, e.status >= 400 && e.status < 500 ? 'master-http' : 'master-unreadable');
            console.log(`[multimovies] master unreadable for ${tmdbId}, dropped: ${e.message}`);
            // A 5xx, timeout or network error is a blip: the answer is
            // partial and must not be cached as complete for 30 min.
            // A late source's blip keeps its run partial (late.drops).
            if (!(e.status >= 400 && e.status < 500)) (late ? late.drops || [] : masterDrops).push(e.message);
            return null;
        }
        if (!hls.parseLevels(text, src.url).length && !isMediaPlaylist(text)) {
            dropWhy.set(dk, 'no-variants');
            console.log(`[multimovies] master has no variants for ${tmdbId}, dropped`);
            return null;
        }
        // A one-level playlist already read here states the length when finished.
        if (isMediaPlaylist(text) && /^#EXT-X-ENDLIST\s*$/m.test(text) && hls.parseDuration(text) > 0) {
            lengths.set(dk, { sec: Math.round(hls.parseDuration(text) * 10) / 10, source: 'hls-playlist' });
        }
        const audioCap = Math.max(0, Math.min(_config.audioTimeoutMs, leftNow()));
        // Runs beside the audio check, which already waits for every rendition.
        // Capped at segmentCheckMs: no answer by then is "unknown", not dead.
        let healed = null;
        let segTracks = null;
        const segCheck = firstSegmentRefused(text, src.url, Math.max(1, Math.min(_config.segmentCheckMs, leftNow())), headers,
            (h, profile) => { healed = { h, profile }; }, (tracks) => { segTracks = tracks; });
        const dead = await deadAudioUrls(text, src.url, tmdbId, audioCap);
        // The title's language plan (MPD tags, or the last-wins fallback)
        // needs every answer and every MPD: ready after the ask phase plus
        // at most mpdTimeoutMs.
        const plan = await planOf();
        const d = plan.sources.get(masterKey(src.url));
        const row = streamFromMaster(src, text, src.url, dead,
            d ? { language: d.language, dropLabel: d.drop, reason: d.reason } : null);
        const top = hls.parseLevels(text, src.url)[0];
        // Kept, never dropped (CLAUDE.md rule 1): the verdict is per host,
        // from one segment of one master. 2026-12-20 proxy.vidbolt.xyz
        // flipped to disguised and 26 rows, the dracula Telugu master among
        // them, were dropped for 6 h. byteCheck sinks it in its language group.
        if (top && top.url && disguisedHost(top.url) === true) {
            row.byteCheck = { ok: false, reason: 'disguised' };
            console.log(`[multimovies] segments disguised as images for ${tmdbId} (${hostOf(top.url) || '?'}), row sinks`);
        }
        const refused = await segCheck;
        if (healed) {
            row.headers = healed.h;
            console.log(`[selfheal] header-heal multimovies ${hostOf(src.url) || '?'} for ${tmdbId}: row headers now ${healed.profile} (segment refused with the other profile)`);
        }
        if (refused === undefined) {
            console.log(`[multimovies] first segment unchecked for ${tmdbId}: no answer in time (${hostOf(src.url) || '?'}), row unmarked`);
        }
        // The row's own first segment, when it answered, replaces the host guess above.
        if (refused === SEGMENT_OK) {
            row.byteCheck = { ok: true };
            labelFromSegment(row, segTracks, tmdbId, d && d.drop ? { reason: d.reason, listed: sourceLanguage(src) } : null);
        } else if (refused === SEGMENT_DISGUISED) {
            row.byteCheck = { ok: false, reason: 'disguised' };
            console.log(`[multimovies] first segment is an image for ${tmdbId} (${hostOf(src.url) || '?'}), row sinks`);
        } else if (refused) {
            // Kept, never dropped: the byte check sinks it inside its language group.
            row.byteCheck = { ok: false, reason: `segment http ${refused}` };
            console.log(`[multimovies] first segment refused for ${tmdbId}: http ${refused} (${hostOf(src.url) || '?'}), row sinks`);
        }
        if (row.audio.length) {
            console.log(`[multimovies] master lists ${row.audio.length} audio rendition(s): `
                + `${row.audio.map((a) => a.language || '?').join('/')} - selectable`);
        } else {
            console.log(`[multimovies] master lists no audio renditions - not selectable`);
        }
        return row;
    };

    // Resolve phase: the plain resolve, `only=` for every known server, and
    // (when the cached list is stale) the embed page for the current list.
    const throttled = !trial && Date.now() < throttledUntil;
    const listed = trial || throttled ? [] : knownServers();
    const servers = [...(listed || FALLBACK_SERVERS)];
    // Servers actually asked this call (cooled ones are skipped).
    const asked = [];
    const cooled = [];
    const paused = []; // servers skipped: their own 429 back-off is running
    const masterDrops = []; // masters dropped on a 5xx, timeout or network error
    const askPromises = new Map(); // server id -> Promise<answer>
    let phaseOver = false;
    const gen = healthGen;
    if (throttled) console.log(`[multimovies] vidbolt throttled (429) until +${throttledUntil - Date.now()}ms: plain resolve only for ${tmdbId}`);
    const answers = new Map(); // ask label -> result
    const jobs = new Map(); // masterKey -> Promise<row|null>
    const mpds = new Map(); // masterKey -> Promise<{ ok, lang } | { ok: false, error }>
    // masterKey -> { sec, source }: the film length the evidence reads above
    // already stated (mp4 mvhd, MPD duration). Put on the row as durationSec
    // (docs/api/streams.md); no extra request.
    const lengths = new Map();
    // index.mpd for one source of this title, started as its answer lands.
    const fetchMpd = async (mpdUrl, late = false) => {
        try {
            const signal = AbortSignal.timeout(Math.max(1, late ? _config.mpdTimeoutMs : Math.min(_config.mpdTimeoutMs, left())));
            const r = await fetch(mpdUrl, { headers: streamHeaders(), signal });
            if (!r.ok) { if (r.body && r.body.cancel) r.body.cancel().catch(() => {}); return { ok: false, error: `HTTP ${r.status}` }; }
            const text = await r.text();
            if (!/<MPD\b/.test(text)) return { ok: false, error: 'not an MPD' };
            // Kept for the /mm/hls route; throws when no video Representation.
            let parsed;
            try { parsed = mmDash.rememberMpd(mpdUrl, text); } catch (e) { return { ok: false, error: e.message }; }
            return { ok: true, lang: mpdAudioLang(text), mpdUrl, parsed, durationSec: Number(parsed && parsed.duration) || null };
        } catch (e) {
            return { ok: false, error: e && e.name === 'TimeoutError' ? `no answer in ${_config.mpdTimeoutMs}ms` : (e && e.message) || String(e) };
        }
    };
    // An mp4 Telugu claim has no index.mpd; its own header names the sound
    // track's language (lib/mmhub/mp4AudioLang.js). Only a Telugu code is
    // entered as evidence, in the same map as the MPDs; anything else (other
    // code, no answer, moov at the end) leaves no entry, so the title keeps
    // today's rule and labels. null: no entry.
    const fetchMp4Lang = async (src, late = false) => {
        const cap = Math.max(1, late ? _config.mpdTimeoutMs : Math.min(_config.mpdTimeoutMs, left()));
        const signal = AbortSignal.timeout(cap);
        const headers = rowHeaders(src);
        const read = async (start, end) => {
            const r = await fetch(src.url, { headers: { ...headers, Range: `bytes=${start}-${end}` }, signal });
            if (r.status !== 206 && r.status !== 200) {
                if (r.body && r.body.cancel) r.body.cancel().catch(() => {});
                throw new Error(`HTTP ${r.status}`);
            }
            const buf = Buffer.from(await r.arrayBuffer());
            return r.status === 200 ? buf.subarray(start, end + 1) : buf.subarray(0, end - start + 1);
        };
        const { lang, durationSec } = await mp4InfoOf(read);
        if (durationSec > 0) lengths.set(masterKey(src.url), { sec: durationSec, source: 'mp4-mvhd' });
        const evidence = lang ? MPD_EVIDENCE[lang] || null : null;
        console.log(`[multimovies] mp4-lang ${tmdbId} ${hostOf(src.url) || '?'} ${src.quality || '?'} listed Telugu: header ${lang || '-'}`
            + (evidence === TELUGU ? ' - proven' : evidence ? ` - contradicts (${evidence}), never wins` : ' - not proof, label unchanged'));
        return evidence ? { ok: true, lang, header: 'mp4' } : null;
    };
    const startEvidence = (src, k, late = false) => {
        if (mpds.has(k) || jobs.has(k)) return;
        const mpdUrl = mpdUrlOf(src.url);
        if (mpdUrl) mpds.set(k, fetchMpd(mpdUrl, late).then((m) => {
            if (m && m.ok && m.durationSec > 0) lengths.set(k, { sec: m.durationSec, source: 'mpd' });
            return m;
        }));
        else if (src.kind === 'mp4' && sourceLanguage(src) === TELUGU) mpds.set(k, fetchMp4Lang(src, late));
    };
    let planP = null;
    const langPlan = () => planP || (planP = phaseDone.then(async () => {
        const lists = [...answers.values()].map((a) => (a && a.ok ? a.sources : []));
        const got = new Map();
        await Promise.all([...mpds].map(async ([k, p]) => { const v = await p; if (v) got.set(k, v); }));
        const plan = mpdLanguagePlan(lists, got);
        if (plan.fallback) {
            console.log(`[multimovies] mpd-lang fallback for ${tmdbId}: ${plan.why} - last listed Telugu wins`);
            const { winner } = plan;
            for (const [k, d] of plan.sources) {
                if (d.drop && d.reason === 'mpd') {
                    console.log(`[multimovies] telugu-claim dropped for ${tmdbId}: ${k} listed Telugu, its own header says ${d.mpd}`);
                } else if (d.drop) {
                    console.log(`[multimovies] telugu-claim dropped for ${tmdbId}: ${k} listed Telugu, `
                        + (winner ? `kept ${winner} (listed later)` : 'claims never listed together - none kept'));
                } else if (d.listed === TELUGU && winner !== null && winner !== k && provenTelugu(got.get(k))) {
                    console.log(`[multimovies] telugu-claim kept for ${tmdbId}: ${k} proven tel by its own header`);
                }
            }
        } else {
            for (const [k, d] of plan.sources) {
                if (d.language === d.listed && !d.drop) continue;
                console.log(`[multimovies] mpd-lang fix for ${tmdbId}: ${k} listed ${d.listed || '-'}, mpd ${d.mpd || '-'}`
                    + ` -> ${d.drop ? 'unverified' : d.language}`);
            }
        }
        console.log(`[multimovies] mpd-lang ${tmdbId} claims=${plan.claims} tel=${plan.tel} fixed=${plan.fixed} fallback=${plan.fallback ? 1 : 0}`);
        return plan;
    }));
    let pending = 0;
    let endPhase;
    let settleExpired = false;
    const phaseDone = new Promise((r) => { endPhase = r; });
    const check = () => {
        if (pending === 0) endPhase('all answered');
        else if (answers.has('default') && settleExpired) endPhase('settled');
    };
    const track = (p) => { pending += 1; p.finally(() => { pending -= 1; check(); }); };
    const ask = (server) => { const p = bootstrap.then((auth) => {
        if (phase.signal.aborted || (!trial && bootstrapGeneration !== healthGen))
            return { ok: false, timedOut: true, error: 'bootstrap cancelled' };
        if (auth.status >= 400 && auth.status !== 404)
            return { ok: false, timedOut: false, status: auth.status, error: `embed HTTP ${auth.status}` };
        return askVidbolt(resolveUrl(tmdbId, type, seasonNum, episodeNum, server), referer, askSignal(), auth.token);
    });
        askPromises.set(server || 'default', p);
        track(p.then((a) => {
        if (gen !== healthGen) return;
        if (!trial && gen === healthGen && a.status === 429) {
            if (server) {
                serverPausedUntil.set(server, Date.now() + _config.throttleCooldownMs);
                console.log(`[multimovies] vidbolt 429 on server=${server} for ${tmdbId}: ${server} paused ${_config.throttleCooldownMs}ms, other servers still asked`);
            } else {
                throttledUntil = Date.now() + _config.throttleCooldownMs;
                console.log(`[multimovies] vidbolt 429 on plain resolve for ${tmdbId}: IP limited, per-server asks paused ${_config.throttleCooldownMs}ms`);
            }
        }
        // Cut by the settle: the answer came too late for this call.
        if (phaseOver) return;
        answers.set(server || 'default', a);
        if (!trial && !throttled && a.ok && a.server && !servers.includes(a.server)) {
            // VidBolt named a server we do not list yet: ask it too.
            servers.push(a.server);
            askServer(a.server);
        }
        const v = server || (a.ok && a.server) || 'default';
        for (const sk of a.ok ? a.skipped || [] : []) {
            if (skippedSeen.has(sk.url)) continue;
            skippedSeen.add(sk.url);
            acct.found(1, v);
            acct.drop('unsupported-kind', v);
            console.log(`[multimovies] source kind ${sk.kind} not playable yet for ${tmdbId} (server=${v}): counted as dropped`);
        }
        for (const src of a.ok ? a.sources : []) {
            const k = masterKey(src.url);
            if (!variantOf.has(k)) { variantOf.set(k, v); acct.found(1, v); }
            startEvidence(src, k);
            if (!jobs.has(k)) jobs.set(k, masterJob(src));
        }
    })); };
    function askServer(id) {
        if (trial || gen !== healthGen) return;
        const until = serverPausedUntil.get(id) || 0;
        if (Date.now() < until) {
            paused.push(id);
            console.log(`[multimovies] server ${id} skipped for ${tmdbId}: own 429 back-off, +${until - Date.now()}ms left`);
            return;
        }
        if (cooling(id)) { cooled.push(id); return; }
        asked.push(id);
        ask(id);
    }
    ask(null);
    servers.forEach((s) => askServer(s));
    if (!trial) {
        track(bootstrap.then((auth) => auth.html)
            .then((html) => {
                if (trial || gen !== healthGen) return;
                const ids = parseServerIds(html);
                if (!ids) {
                    console.log(`[multimovies] server list unreadable from embed page, using ${servers.join(',')}`);
                    return;
                }
                serverList = { ids, at: Date.now() };
                const added = ids.filter((id) => !servers.includes(id));
                console.log(`[multimovies] server list from embed page: ${ids.join(',')}${added.length ? ` (new: ${added.join(',')})` : ''}`);
                added.forEach((id) => { servers.push(id); askServer(id); });
            })
            .catch((e) => console.log(`[multimovies] server list fetch failed, using ${servers.join(',')}: ${e.message}`)));
    }
    // A timer can fire slightly before a Date.now comparison reaches its target.
    // Record the deadline explicitly so a pending server cannot defer us to the hard cap.
    const settleTimer = _config.settleMs == null ? null
        : setTimeout(() => { settleExpired = true; check(); }, Math.max(0, _config.settleMs - (Date.now() - t0)));
    // The wait runs from the asks' start (the embed page answered), so a slow
    // embed page does not eat a server's wait. The budget cap ends the phase
    // in time for the masters of an answer that lands at the end.
    let capTimer = null;
    bootstrap.then(() => {
        if (!phaseOver) capTimer = setTimeout(() => endPhase('step cap'), _config.resolveStepMs);
    });
    // The reserve never takes more than half the budget (APK twin: a second host gets what is left).
    const budgetTimer = setTimeout(() => endPhase('budget cap'),
        Math.max(0, left() - Math.min(_config.masterReserveMs, _config.budgetMs / 2)));
    const why = await phaseDone;
    clearTimeout(settleTimer);
    clearTimeout(capTimer);
    clearTimeout(budgetTimer);
    phaseOver = true;
    phase.abort();

    // A 429 is rate limiting, not this server's health: the streak is left as is.
    // A server cut by the settle is recorded only when its own ask finishes
    // (late 2xx clears, timeout or error counts): a cut is not a failure.
    const record = (id, a) => {
        if (trial || gen !== healthGen) return;
        if (a && a.status === 429) { health(id).probing = false; return; }
        recordServer(id, Boolean(a && a.ok));
    };
    for (const id of asked) {
        const a = answers.get(id);
        if (a) { record(id, a); continue; }
        const p = askPromises.get(id);
        if (!p) { record(id, null); continue; }
        p.then((late) => {
            if (trial || gen !== healthGen) return;
            console.log(`[multimovies] server-late ${id} for ${tmdbId}: ${late.ok ? 'answered' : late.timedOut ? 'timeout' : late.error} after the ${why === 'settled' ? 'settle' : why}`);
            record(id, late);
        });
    }
    const labels = ['default', ...asked];
    const summary = labels.map((l) => {
        const a = answers.get(l);
        if (!a) return `${l}=cut`;
        if (!a.ok) return `${l}=${a.timedOut ? 'timeout' : `error(${a.error})`}`;
        return `${l}=${a.sources.length}${l === 'default' && a.server ? `(${a.server})` : ''}`;
    }).join(' ');
    console.log(`[multimovies] servers for ${tmdbId} after ${Date.now() - t0}ms (${why}): ${summary}`
        + `${cooled.length ? ` cooled=${cooled.join(',')}` : ''}`);

    // Late heal. An ask with no answer when the phase ended runs on (up to
    // lateAskMs). A 2xx then brings sources this call never saw: their rows
    // are built in the background and kept for the title, so the next run
    // and the next provider-cache hit of this partial answer carry them.
    // anchorsP: the urls this call answered with (set when it returns).
    let setAnchors;
    const anchorsP = new Promise((r) => { setAnchors = r; });
    const latePlan = async (lateSources) => {
        const base = await langPlan();
        const lists = [...[...answers.values()].map((a) => (a && a.ok ? a.sources : [])), lateSources];
        const got = new Map();
        await Promise.all([...mpds].map(async ([k, p]) => { const v = await p; if (v) got.set(k, v); }));
        const plan = mpdLanguagePlan(lists, got);
        // No MPD evidence and this call already had a Telugu claim: the late
        // claim is not stamped (the duplicate rule), never a second guess.
        if (plan.fallback && base.claims > 0) {
            for (const src of lateSources) {
                const d = plan.sources.get(masterKey(src.url));
                if (d && d.listed === TELUGU && !d.drop && !provenTelugu(got.get(masterKey(src.url)))) Object.assign(d, { language: null, drop: true, reason: 'duplicate' });
            }
        }
        return plan;
    };
    // label -> Promise<boolean>: true when the late answer was 2xx and every
    // new master built or was dropped for a non-blip reason (4xx, no variants).
    const heals = new Map();
    const lateBuilt = []; // rows built from late answers, for partialHeal
    for (const l of labels) {
        const p = answers.get(l) ? null : askPromises.get(l);
        if (!p || trial || _config.lateAskMs == null) continue;
        const heal = p.then(async (late) => {
            if (gen !== healthGen || !late || !late.ok) return false;
            const fresh = [];
            for (const src of late.sources) {
                const k = masterKey(src.url);
                if (jobs.has(k) || fresh.some((f) => masterKey(f.url) === k)) continue;
                fresh.push(src);
                startEvidence(src, k, true);
            }
            if (!fresh.length) {
                console.log(`[multimovies] late-heal ${l} for ${tmdbId}: ${late.sources.length} source(s), none new`);
                return true;
            }
            const plan = await latePlan(late.sources);
            const drops = [];
            const built = (await Promise.all(fresh.map(async (src) => ({ k: masterKey(src.url), row: await masterJob(src, { plan: async () => plan, drops }) }))))
                .filter((x) => x.row);
            if (gen !== healthGen) return false;
            if (!built.length) {
                console.log(`[multimovies] late-heal ${l} for ${tmdbId}: ${fresh.length} new source(s), no row built`);
                return !drops.length;
            }
            lateBuilt.push(...built.map((x) => x.row));
            rememberLate(titleKey, built.map(({ k, row }) => ({ k, row, server: l })));
            const anchors = await anchorsP;
            if (anchors.length) languagesLater.rowsLater('multimovies', tmdbId, anchors, built.map((x) => x.row), _config.lateRowsTtlMs);
            console.log(`[multimovies] late-heal ${l} for ${tmdbId}: ${built.length} row(s) kept ${Math.round(_config.lateRowsTtlMs / 1000)}s `
                + `(${built.map((x) => x.row.languages.join('/') || '?').join(', ')}) after ${Date.now() - t0}ms`
                + `${anchors.length ? `, added to the cached answer` : ''}`);
            return !drops.length;
        }).catch((e) => { console.log(`[multimovies] late-heal ${l} for ${tmdbId} failed: ${e && e.message}`); return false; });
        heals.set(l, heal);
        latePending.add(heal);
        heal.finally(() => latePending.delete(heal));
    }
    // Rows a server brought late on an earlier run of this title. Not carried
    // when that server answered 2xx this time (its answer is the truth now).
    const carry = (seenKeys) => lateRowsFor(titleKey)
        .filter((e) => !seenKeys.has(e.k) && !(answers.get(e.server) && answers.get(e.server).ok))
        .map((e) => ({ ...e.row }));

    // Every server we did not hear from (settle cut, timeout, error, 429, or
    // the 429 back-off that asked none) may hold the only Telugu master. Such
    // an answer is partial: apiServer serves it but caches none of it.
    const unheard = labels.filter((l) => { const a = answers.get(l); return !a || !a.ok; });
    const notHeard = [...unheard.map((l) => {
        const a = answers.get(l);
        return `${l}(${!a ? 'cut' : a.timedOut ? 'timeout' : a.error})`;
    }), ...paused.map((l) => `${l}(paused 429)`)];
    const partialWhy = throttled ? 'vidbolt 429 back-off, per-server asks skipped'
        : notHeard.length ? `vidbolt server(s) not heard: ${notHeard.join(',')}` : null;
    // The answer is partial only because some servers had not answered yet
    // (cut, ask still running). When every one of them answers 2xx and its
    // masters build, the answer the caller holds is complete: report it
    // (lib/mmhub/partialHeal.js) so the cached answer loses its partial label.
    // A 429, a timeout, an error or a master blip never heals.
    if (partialWhy && !throttled && !paused.length && unheard.every((l) => heals.has(l))) {
        const done = Promise.all([anchorsP, ...unheard.map((l) => heals.get(l))]).then(([anchors, ...oks]) => {
            if (gen !== healthGen) return;
            if (masterDrops.length || !oks.every(Boolean)) {
                console.log(`[multimovies] partial stays for ${tmdbId}: late answers incomplete (${unheard.filter((l, i) => !oks[i]).join(',') || 'master dropped'})`);
                return;
            }
            console.log(`[multimovies] partial-healed for ${tmdbId}: ${unheard.join(',')} answered after ${Date.now() - t0}ms, `
                + `${lateBuilt.length} late row(s), answer of ${anchors.length} row(s) now complete`);
            partialHeal.healed({ provider: 'multimovies', tmdbId: String(tmdbId), type, season: seasonNum ?? null,
                episode: episodeNum ?? null, anchors, rows: lateBuilt.map((r) => ({ ...r })) });
        }).catch((e) => console.log(`[multimovies] partial-heal check for ${tmdbId} failed: ${e && e.message}`));
        latePending.add(done);
        done.finally(() => latePending.delete(done));
    }
    const partial = (rows) => {
        if (partialWhy) {
            rows.upstreamError = `multimovies ${partialWhy}`.slice(0, 300);
            console.log(`[multimovies] partial for ${tmdbId}: ${partialWhy}`);
        }
        return rows;
    };

    if (gen !== healthGen) { setAnchors([]); return Object.assign([], { obsolete: true, upstreamError: 'multimovies configuration changed during lookup' }); }
    if (!jobs.size) {
        const carried = partialWhy ? carry(new Set()) : [];
        // The carried rows are the answer the caller caches: they anchor a heal.
        setAnchors(carried.map((r) => r.url).filter(Boolean));
        if (carried.length) {
            console.log(`[multimovies] late rows carried for ${tmdbId}: ${carried.length}`);
            return finish(partial(carried));
        }
        const def = answers.get('default');
        // Empty is trusted only when VidBolt said so: the plain resolve (which
        // walks every server) or every listed server answered 2xx.
        if ((def && def.ok) || (asked.length && asked.every((s) => answers.get(s) && answers.get(s).ok))) {
            console.log(`[multimovies] no hls source for ${tmdbId} (server=${def && def.server})`);
            // VidBolt answered 2xx with no source: no rows for this title.
            // When some server went unheard the answer stays partial (not
            // cached) but is marked titleEmpty, so it never moves the host.
            const rows = finish(partial([]));
            if (rows.upstreamError) rows.titleEmpty = true;
            return rows;
        }
        // Transport error or non-2xx: unknown, not empty. Thrown so the
        // fan-out records an error and does not cache "no streams".
        throw new Error(`multimovies: vidbolt resolve failed for ${tmdbId}: ${summary}`);
    }

    // Rows in ask order (plain resolve first, then servers in list order),
    // each master once.
    const done = new Map();
    // The plan logs its mpd-lang line even when every master fails.
    await Promise.all([langPlan(), ...[...jobs].map(async ([k, p]) => done.set(k, await p))]);
    if (gen !== healthGen) { setAnchors([]); return Object.assign([], { obsolete: true, upstreamError: 'multimovies configuration changed during lookup' }); }
    const out = [];
    const seen = new Set();
    for (const l of labels) {
        const a = answers.get(l);
        for (const src of (a && a.ok) ? a.sources : []) {
            const k = masterKey(src.url);
            if (seen.has(k)) continue;
            seen.add(k);
            if (done.get(k)) out.push(Object.assign(done.get(k), { variant: variantOf.get(k) || l }));
        }
    }
    const carried = carry(seen);
    if (carried.length) {
        out.push(...carried);
        console.log(`[multimovies] late rows carried for ${tmdbId}: ${carried.length}`);
    }
    setAnchors(out.map((r) => r.url).filter(Boolean));
    partial(out);
    if (masterDrops.length && !out.upstreamError) {
        out.upstreamError = `multimovies master(s) dropped: ${masterDrops.join('; ')}`.slice(0, 300);
        console.log(`[multimovies] partial for ${tmdbId}: ${masterDrops.length} master(s) dropped on upstream error`);
    }
    const direct = out.filter((r) => r.dashDirect).length;
    console.log(`[multimovies] dash-direct ${tmdbId} sources=${direct} bridge=${out.length - direct}`);
    console.log(`[multimovies] Got ${out.length} stream(s) for ${tmdbId} in ${Date.now() - t0}ms`);
    const plan = await langPlan();
    return finish(out, [...plan.sources.values()].filter((d) => d && d.drop).length);
}

module.exports = {
    getMultimoviesStreams,
    // Rate-limit state in and out of an admin test child (lib/providers/throttles.js).
    throttle: { get: () => ({ until: throttledUntil }), absorb: (o) => { if (o && o.until > throttledUntil) throttledUntil = o.until; } },
    CONFIG_DEFAULTS,
    UPSTREAM,
    _internal: { origin, resolveUrl, streamHeaders, playerPath, looksLikeMedia },
    STREAM_HEADERS,
    streamFromMaster,
    streamFromFile,
    _labelFromSegment: labelFromSegment,
    audioFromMaster,
    teluguClaimWinner,
    mpdLanguagePlan,
    mpdUrlOf,
    mpdAudioLang,
    sourceLanguage,
    looksLikeImage,
    tierOf,
    masterKey,
    parseServerIds,
    FALLBACK_SERVERS,
    _config,
    _deps,
    _clearDisguiseCache: () => { disguiseCache.clear(); disguiseInflight.clear(); },
    _disguiseSettled: () => Promise.all([...disguiseInflight.values()]),
    _lateSettled: async () => { while (latePending.size) await Promise.all([...latePending]); },
    _clearServerList: clearServerState,
    _rememberLate: rememberLate,
    _lateRows: lateRows,
    LATE_TITLES_MAX,
    _serverHealth: (id) => ({ ...health(id) }),
    _serverHealthSet: (id, patch) => { Object.assign(health(id), patch); },
    _setServerList: (ids) => { serverList = { ids: [...ids], at: Date.now() }; },
};
