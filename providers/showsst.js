// showsst: the server-only heal facts of the ShowsSt record. Its rows come from the json-source engine
// (lib/providers/records.json, providers/types/json-source.js). This file keeps what the engine does not do:
//   - UPSTREAM: the host heal (utils/upstreamBase.js), read through providers/registry.js healFactsOf.
//   - exploreVariants: the canary's explore (every source once), also read through healFactsOf.
//   - fetchManifest: the inline playlist again for /showsst/m (lib/media/showsstManifest.js).
//
// HOST HISTORY. The routes (/movie?id=&mode=json, /tv?id=&season=&episode=)
// never changed; only the host did.
//   - api.shows.st until 2026-09-11 (Cloudflare blocked the zone for ToS).
//   - api.vidlove.cc until 2026-11-05: its NS was reset to the registrar's
//     default (ns1.dnsserv.nu/.se), which answer REFUSED, so every resolver
//     returns SERVFAIL. Cloudflare also blocked the HLS CDN phantomflix.net.
//   - api.vidqueen.st and api.vidmario.net since. Found 2026-11-16 in the
//     network's own site 67movies.st, which now embeds player.vidqueen.st.
// SHOWSST_API_BASE + SHOWSST_ORIGIN put one more mirror in front.
//
// THE API GATES ON BROWSER HEADERS. Measured 2026-11-16: with a bare UA +
// Referer it answers 200 {"source":null} for every title (even 155). Dropping
// any one of Accept-Language, Referer, Sec-Fetch-Site/Mode/Dest, sec-ch-ua,
// sec-ch-ua-platform, priority or compression brings the null back. An Origin
// that is not one of its players gets 403 "forbidden". /vphint returns
// {"dc":false} from a residential IP, so a datacenter IP may also be gated.
//
// WHAT IT SERVED ON 2026-11-16. Only the default source answered (s1..s7
// were null then; on 2026-12-19 the default is null and s4/s1 answer, see
// SOURCES): MovieBox MP4 files, one URL per quality, up to
// 2160p, with byte-range support. The old 1080p HLS ladder ("VidAPI") died
// with phantomflix.net. HLS is still handled in case it returns.
//
// NO SELECTABLE AUDIO. One muxed track in the release language. The api names
// no language, but the MP4 does: ffprobe reads the audio track's own tag
// (mdhd/elng). Measured 2026-11-24: Jailer 937020 MovieBox file tagged `tam`,
// shipped as languages []. Only that tag is used; `und` stays unknown.

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 '
    + '(KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';
const TIMEOUT_MS = Number(process.env.SHOWSST_TIMEOUT_MS) || 12000;
const PROBE_TIMEOUT_MS = 4000;

const MIRRORS = [
    ...(process.env.SHOWSST_API_BASE ? [{
        api: process.env.SHOWSST_API_BASE,
        player: process.env.SHOWSST_ORIGIN || process.env.SHOWSST_API_BASE.replace('//api.', '//player.'),
    }] : []),
    { api: 'https://q.vidgold.vip', player: 'https://vidqueen.st' },
    { api: 'https://m.vidgold.vip', player: 'https://player.vidmario.net' },
].map((m) => ({ api: String(m.api).replace(/\/+$/, ''), player: String(m.player).replace(/\/+$/, '') }));
function validOrigin(value) {
    try { const u = new URL(value); return u.protocol === 'https:' && !u.username && !u.password && u.pathname === '/' && !u.search && !u.hash; }
    catch { return false; }
}
// Today's static mirrors (env mirror excluded); routes/resolve-config.json
// carries the same (provider self-heal Task 3).
const CONFIG_DEFAULTS = {
    mirrors: [
        { api: 'https://q.vidgold.vip', player: 'https://vidqueen.st' },
        { api: 'https://m.vidgold.vip', player: 'https://player.vidmario.net' },
    ],
};

// A healed api host (utils/upstreamBase.js) goes in front of the static list,
// read per call. Its player is the same name with `api.` -> `player.`, the
// pairing every mirror so far has used.
const upstream = require('../utils/upstreamBase');
const { probeAudioTracks, cachedAudioTracks } = require('../lib/media/mp4AudioProbe');
const languagesLater = require('../lib/media/languagesLater');
const inlineManifest = require('../lib/media/showsstManifest');
const { envBase } = require('../lib/media/mmDash');
const { canonicalLanguage } = require('../utils/streamSchema');
const { heightToTier } = require('../lib/media/hlsManifest');
const playerFor = (api) => upstream.getPlayer('showsst', api)
    || staticMirrors().find((m) => m.api === api)?.player
    || (/^https:\/\/api\./.test(api) ? api.replace('//api.', '//player.') : null);
const selfheal = require('../lib/selfheal/config');
// Env mirror first (as today), then the config list (remote, else built-in =
// today's static list). Read per call.
function staticMirrors() {
    const list = selfheal.cfg('showsst', 'mirrors', CONFIG_DEFAULTS.mirrors)
        .filter((m) => m && validOrigin(m.api) && validOrigin(m.player))
        .map((m) => ({ api: m.api.replace(/\/+$/, ''), player: m.player.replace(/\/+$/, '') }));
    const env = process.env.SHOWSST_API_BASE ? [MIRRORS[0]] : [];
    const out = [...env, ...list.filter((m) => !env.some((e) => e.api === m.api))];
    return out.length ? out : MIRRORS;
}
const UPSTREAM = { name: 'showsst', get seed() { return staticMirrors()[0].api; }, player: (api) => { const p = playerFor(api); return p ? `${p}/embed/movie/27205` : undefined; } };
function mirrors() {
    const base = staticMirrors();
    const api = upstream.getBase('showsst', base[0].api);
    if (upstream.pinned('showsst')) { const player = playerFor(api); return player ? [{ api, player }] : []; }
    const player = playerFor(api);
    if (!player) return base;
    return [{ api, player }, ...base.filter((m) => m.api !== api)];
}

// Headers for the stream host. The MP4 hosts answer 206 with or without a
// Referer; the player's own Referer is kept as the safe default.
function streamHeaders(player = MIRRORS[0].player) {
    return { 'User-Agent': UA, Referer: `${player}/`, Origin: player };
}

// What Chrome sends on the player's cross-origin fetch. Each one is needed.
function apiHeaders(player) {
    return {
        'User-Agent': UA,
        Accept: 'application/json',
        'Accept-Language': 'en-US,en;q=0.9',
        'Accept-Encoding': 'gzip, deflate, br',
        Origin: player,
        Referer: `${player}/`,
        'Sec-Fetch-Site': 'same-site',
        'Sec-Fetch-Mode': 'cors',
        'Sec-Fetch-Dest': 'empty',
        'sec-ch-ua': '"Chromium";v="142", "Google Chrome";v="142", "Not_A Brand";v="99"',
        'sec-ch-ua-mobile': '?0',
        'sec-ch-ua-platform': '"macOS"',
        priority: 'u=1, i',
    };
}

// MovieBox URLs are `.../api?d=<blob>` with no extension, and the proxy sends
// anything without `.mp4`/`.mkv` to /m3u8-proxy, which would read an 8 GB file
// as playlist text. Ask the host what the URL is.
async function probeContainer(url, headers, fallback) {
    if (/\.m3u8(\?|$)/i.test(url)) return 'hls';
    if (/\.(mp4|mkv)(\?|$)/i.test(url)) return 'mp4';
    try {
        const res = await fetch(url, {
            headers: { ...headers, Range: 'bytes=0-15' },
            signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
        });
        const type = String(res.headers.get('content-type') || '').toLowerCase();
        const head = Buffer.from(await res.arrayBuffer()).subarray(0, 16);
        if (head.toString('latin1').startsWith('#EXTM3U') || /mpegurl/.test(type)) return 'hls';
        if (head.subarray(4, 8).toString('latin1') === 'ftyp' || /video\/mp4/.test(type)) return 'mp4';
        if (/matroska|x-mkv/.test(type)) return 'mkv';
    } catch (e) {
        console.log(`[showsst] container probe failed: ${e.message}; assuming ${fallback}`);
    }
    return fallback;
}

// The MP4's own audio tags, or nothing. ffprobe reads the moov (a few hundred
// KB) and caches per file for 30 min (lib/media/mp4AudioProbe.js, 12 s
// timeout). The answer never waits for it (owner 2026-11-24: ShowsSt went
// from ~2.0 s to 3.0 s average, 5.5 s max, and J2's ?full=1 to 7.5 s): a
// cached tag labels the row now, a cold file is probed in the background and
// the next read carries the tag (lib/media/languagesLater.js).
function shapeAudio(tracks) {
    if (!Array.isArray(tracks) || !tracks.length) return null;
    const audio = tracks.map((t) => ({ ...t, language: (t.language && canonicalLanguage(t.language)) || t.language || null }));
    const languages = [...new Set(audio.map((t) => t.language).filter(Boolean))];
    return { audio, languages };
}

/** Cached tags only: undefined = never probed (probe later), null = probed, nothing usable. */
function fileAudioNow(url, { cached = cachedAudioTracks } = {}) {
    const tracks = cached(url);
    return tracks === undefined ? undefined : shapeAudio(tracks);
}

async function fileAudio(url, headers, { probe = probeAudioTracks } = {}) {
    return shapeAudio(await Promise.resolve().then(() => probe(url, headers)).catch(() => null));
}

// A fragment never leaves the client, so `#.mp4` changes nothing upstream but
// makes processStreamsForProxy pick /ts-proxy (it matches /\.(mp4|mkv)$/).
function forProxy(url, container) {
    return container === 'mp4' || container === 'mkv' ? `${url}#.${container}` : url;
}

// A Cloudflare challenge (or Turnstile) where the JSON answer belongs is a
// gate, not a moved host: the message carries `cf-mitigated` so
// lib/selfheal/classify.js reads it as blocked (wait), never html (rediscover).
// Detection only; nothing here answers or evades the challenge.
// 2026-12-19 check: no such page seen; every prod null was HTTP 200 JSON.
const CHALLENGE_RE = /Just a moment|cf-turnstile|challenges\.cloudflare\.com|challenge-platform|cf_chl_/i;

async function callMirror(mirror, path, signal = null) {
    const res = await fetch(`${mirror.api}${path}`, {
        headers: apiHeaders(mirror.player),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) : AbortSignal.timeout(TIMEOUT_MS),
    });
    const mitigated = typeof res.headers?.get === 'function' ? res.headers.get('cf-mitigated') : null;
    if (!res.ok) {
        throw Object.assign(new Error(`HTTP ${res.status}${mitigated ? ` cf-mitigated=${mitigated}` : ''}`), { status: res.status, api: mirror.api });
    }
    if (typeof res.text !== 'function') return res.json();
    const text = await res.text();
    try { return JSON.parse(text); } catch (e) {
        if (mitigated || CHALLENGE_RE.test(text.slice(0, 16384))) {
            throw Object.assign(new Error(`HTTP ${res.status} challenge page (cf-mitigated${mitigated ? `=${mitigated}` : ''})`), { status: res.status, api: mirror.api, blocked: true });
        }
        throw e;
    }
}

// The player asks named sources (`&sources=s1..s9`), never the bare route.
// Measured 2026-12-19 16:40Z, laptop: the bare route answered {"source":null}
// for 27205 and 579974 (prod logged the same all afternoon), while s4
// "Obsidian" (HLS on cdn2.ngcloud.app; first segment 200, 5.6 MB MPEG-TS) and
// s1 "Bloodstone" (HLS on v3.infinix.st) answered for both. s1's first
// segment gave 403 from the laptop, so s4 goes first. s3 (`&vh=1`) answered
// Bloodstone for 27205; s2 (`&vh=1`) was null. Both are asked after s1 now
// (false-dead review 2026-12-19): a source that is null today may be the
// only one tomorrow. The bare route stays last: it was the only answer that
// worked until 2026-12-19.
//
const SOURCES = ['s4', 's1', 's3', 's2', null];
const VH_SOURCES = new Set(['s2', 's3']);
const variantOf = (src) => (src == null ? 'default' : src);

function basePath(tmdbId, mediaType, seasonNum, episodeNum) {
    // `season`/`episode` spelled out in full: `s`/`e` get {"error":"missing parameters"}.
    return mediaType === 'tv'
        ? `/tv?id=${tmdbId}&season=${seasonNum || 1}&episode=${episodeNum || 1}&mode=json`
        : `/movie?id=${tmdbId}&mode=json`;
}
const pathOf = (base, src) => (src ? `${base}&sources=${src}${VH_SOURCES.has(src) ? '&vh=1' : ''}` : base);

// Fail over on transport errors and non-2xx only. A null source is the
// shared backend's real answer; asking the next mirror repeats it.
async function firstAnswer(tmdbId, path, signal = null) {
    const order = mirrors();
    const failures = [];
    for (const m of order) {
        try {
            return { body: await callMirror(m, path, signal), mirror: m };
        } catch (e) {
            failures.push(e);
            console.log(`[showsst] ${m.api} failed for ${tmdbId}: ${e.message}`);
        }
    }
    // Every mirror failed (transport error or non-2xx): unknown, not empty.
    const status = failures.some((e) => e.status === 403) ? 403
        : failures.some((e) => e.status === 429) ? 429
        : failures.length && failures.every((e) => e.status === failures[0].status) ? failures[0].status : undefined;
    // A gone title path alone is not a moved host. Confirm that each API
    // root is gone too before allowing the canary's host-repair branch.
    let hostFailure = false;
    if (status === 410) {
        const roots = await Promise.all(failures.map(async (e) => {
            try {
                const r = await fetch(`${e.api}/`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
                await r.body?.cancel();
                return r.status === 410;
            } catch { return false; }
        }));
        hostFailure = roots.every(Boolean);
    }
    throw Object.assign(new AggregateError(failures, `showsst: all ${order.length} mirrors failed for ${tmdbId}${status ? ` (HTTP ${status})` : ''}: ${failures.map((e) => [e.message, e.code, e.cause?.code, e.cause?.message].filter(Boolean).join(' ')).join('; ')}`), { status, hostFailure });
}

// Subtitle entries as the player reads them: `label || display`, `file || url`.
function parseSubtitles(list, idPrefix) {
    return Array.isArray(list)
        ? list.filter((s) => s && (s.file || s.url)).map((s, i) => ({
            url: s.file || s.url, lang: s.label || s.display || s.lang || `Subtitle ${i + 1}`, id: `${idPrefix}-${i}`,
        }))
        : [];
}

// One answer with a source url -> rows. No segment read: the canary's explore reads media bytes itself.
async function rowsFrom(body, mirror, tmdbId, variant, { where = {} } = {}) {
    // The player plays `manifest` in place of `url` when the answer has one
    // (Srimathi: url's segments 403, manifest's play). It covers the single
    // stream only; a qualities list names its own urls.
    const inline = body.source.manifest && !(Array.isArray(body.source.qualities) && body.source.qualities.length)
        ? inlineManifest.urlFor({ ...where, tmdbId, variant }, body.source.manifest, envBase()) : null;
    if (body.source.manifest && !inline && typeof body.source.manifest === 'string') {
        console.warn(`[showsst] inline playlist not usable for ${tmdbId} (sources=${variant}); playing source.url`);
    }
    const source = inline ? { ...body.source, url: inline } : body.source;
    const subtitles = parseSubtitles(body.subtitles, 'sst');

    const headers = streamHeaders(mirror.player);
    // HEVC is dropped the way the player drops it when the browser cannot decode it.
    const listed = Array.isArray(source.qualities) ? source.qualities.filter((q) => q && q.url) : [];
    const hevc = listed.filter((q) => q.codec === 'hevc').length;
    const variants_ = listed.length
        ? listed.filter((q) => q.codec !== 'hevc').map((q) => ({ url: q.url, quality: q.quality || 'Auto' }))
        : [{ url: source.url, quality: typeof source.manifest === 'string' ? 'Auto' : '1080p' }];
    if (!variants_.length) variants_.push({ url: source.url, quality: 'Auto' });
    // The answer states the video height as `h` (the player reads it).
    // Measured 2026-12-23, RRR s4: h=1012, first segment ffprobe 1920x1012,
    // quality listed "Auto". One stream only: a list of qualities names its own.
    const stated = Number(source.h);
    if (variants_.length === 1 && variants_[0].quality === 'Auto' && stated > 0) {
        variants_[0].quality = heightToTier(stated) || 'Auto';
    }

    // One probe: every variant of a source is served by the same host and kind.
    // When the probe cannot answer (lens.surrealviews.com took >4s for 16 bytes
    // on 1376856), a per-quality URL list means separate progressive files;
    // an HLS source carries its ladder inside one master instead.
    const hasQualities = Array.isArray(source.qualities) && source.qualities.length > 0;
    const container = inline ? 'hls' : await probeContainer(variants_[0].url, headers, hasQualities ? 'mp4' : 'hls');
    const label = source.label || 'source';
    // Each quality is its own file: each is read for its own tags.
    const isFile = container === 'mp4' || container === 'mkv';
    const found = isFile ? variants_.map((v) => fileAudioNow(v.url)) : variants_.map(() => null);
    const coldIdx = found.map((f, i) => (f === undefined ? i : -1)).filter((i) => i >= 0);
    console.log(`[showsst] Got ${variants_.length} stream(s) for ${tmdbId} (${label}, ${container}, ${mirror.api}, sources=${variant}) `
        + `lang=${found.map((f) => (f === undefined ? 'probing' : (f && f.languages.join('/')) || 'und')).join(',')}`);
    const rows = variants_.map((v, i) => ({
        url: forProxy(v.url, container),
        provider: 'showsst',
        languages: found[i] ? found[i].languages : [],
        ...(found[i] ? { audio: found[i].audio } : {}),
        ...(found[i] && found[i].languages.length ? { languageSource: 'mp4-tag' } : {}),
        selectableAudio: false,
        quality: v.quality,
        container,
        subtitles,
        headers,
        title: `showsst · ${label}`,
        variant,
    }));
    if (coldIdx.length) languagesLater.later('showsst', tmdbId, probeColdFiles(coldIdx.map((i) => ({ row: rows[i], url: variants_[i].url })), headers));
    return { rows, hevc };
}

/**
 * Canary explore (lib/selfheal/canary.js): every source once on the first
 * mirror that answers, no early stop, no segment read. Rows carry `variant`.
 * Budget: SOURCES.length API calls plus one 16-byte probe per answering source.
 */
async function exploreVariants(tmdbId, mediaType = 'movie', seasonNum = null, episodeNum = null) {
    const base = basePath(tmdbId, mediaType, seasonNum, episodeNum);
    const first = await firstAnswer(tmdbId, pathOf(base, SOURCES[0]));
    const out = [];
    for (let i = 0; i < SOURCES.length; i++) {
        const v = variantOf(SOURCES[i]);
        let body = first.body;
        if (i > 0) {
            try { body = await callMirror(first.mirror, pathOf(base, SOURCES[i])); } catch (e) {
                console.log(`[showsst] explore sources=${v} failed for ${tmdbId}: ${e.message}`);
                continue;
            }
        }
        if (!body || !body.source || !body.source.url) continue;
        const r = await rowsFrom(body, first.mirror, tmdbId, v, { where: { mediaType, season: seasonNum, episode: episodeNum } });
        if (r.rows && r.rows.length) out.push(r.rows[0]);
    }
    console.log(`[showsst] explore ${tmdbId}: ${out.length} source(s) answered (${out.map((r) => r.variant).join(',') || '-'})`);
    return out;
}

/** The inline playlist again, for a row whose kept text is gone (lib/media/showsstManifest.js). */
// The resolver's API budget, kept for this one ask.
const BUDGET_MS = 15000;
async function fetchManifest({ tmdbId, mediaType, season, episode, variant }) {
    const src = variant === 'default' ? null : variant;
    const signal = AbortSignal.timeout(Number(process.env.SHOWSST_BUDGET_MS) || BUDGET_MS);
    const { body } = await firstAnswer(tmdbId, pathOf(basePath(tmdbId, mediaType, season, episode), src), signal);
    return (body && body.source && body.source.manifest) || null;
}

// Background: ffprobe each cold file, label its row in place, return the changed rows.
function probeColdFiles(cold, headers, { probe = probeAudioTracks } = {}) {
    return async () => {
        const changed = [];
        await Promise.all(cold.map(async ({ row, url }) => {
            const f = await fileAudio(url, headers, { probe });
            if (!f) return;
            row.audio = f.audio;
            if (f.languages.length) { row.languages = f.languages; row.languageSource = 'mp4-tag'; }
            changed.push(row);
        }));
        return changed;
    };
}

module.exports = { UPSTREAM, exploreVariants, fetchManifest, _mirrors: mirrors };
