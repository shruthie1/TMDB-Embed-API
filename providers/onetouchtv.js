const { createDecipheriv } = require('crypto');
const { getDetails, resolveImdbId } = require('../utils/tmdb');
const { getEpisodesPerSeason } = require('../utils/cinemetaEpisodes');
const { findBestMatch } = require('../utils/titleMatch');
const { tmdbTitleToImdbId } = require('../utils/tmdbTitleToImdb');
const { searchSpellings } = require('../utils/titleMatch');
const urlExpiry = require('../lib/urlExpiry');

const MAIN_URL = 'https://api3.devcorp.me';
const AES_KEY = Buffer.from('im72charPasswordofdInitVectorStm', 'utf8');
const AES_IV = Buffer.from('im72charPassword', 'utf8');
const FETCH_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    'Referer': 'https://onetouchtv.xyz/'
};
// Headers the proxy sends to the stream CDN. No Referer: the hitv.ltd CDN
// returns 403 for any foreign Referer and 200 without one (measured
// 2026-11-15), so a Referer here broke every OneTouchTV row.
const STREAM_HEADERS = { 'User-Agent': 'Mozilla/5.0' };
// Today's values; routes/resolve-config.json carries the same (provider
// self-heal Task 3).
const CONFIG_DEFAULTS = {
    bases: [MAIN_URL], front: 'https://onetouchtv.xyz',
    key: AES_KEY.toString('utf8'), iv: AES_IV.toString('utf8'),
};
const upstream = require('../utils/upstreamBase');
const selfheal = require('../lib/selfheal/config');
// Read per call: a remote config edit or a heal applies without a restart.
const ottSeed = () => selfheal.cfg('onetouchtv', 'bases', CONFIG_DEFAULTS.bases)[0].replace(/\/+$/, '');
const ottFront = () => selfheal.cfg('onetouchtv', 'front', CONFIG_DEFAULTS.front).replace(/\/+$/, '');
// player: the front page whose main.dart.js names the api host (Task 6 scans it).
// verifyTitle: RRR 579974 (onetouchtv has no Inception; review I3/M8).
// healRun: the candidate must find RRR and its detail itself (lib/selfheal/onetouchtv.js).
const UPSTREAM = {
    name: 'onetouchtv', get seed() { return ottSeed(); }, player: () => ottFront(),
    verifyTitle: { tmdbId: '579974', mediaType: 'movie' },
    healRun: () => require('../lib/selfheal/onetouchtv').createRun({
        fetchOnce: (url) => fetchEncryptedOnce(url),
        findBestOttMatch: (...a) => findBestOttMatch(...a),
        bases: () => selfheal.cfg('onetouchtv', 'bases', CONFIG_DEFAULTS.bases),
        front: () => ottFront(),
    }),
};
function mainUrl() { return upstream.getBase('onetouchtv', ottSeed()); }
function fetchHeaders() { return { ...FETCH_HEADERS, Referer: `${ottFront()}/` }; }
function aesKeyIv() {
    // A key under test in a heal run (lib/selfheal/keys.js withTrial) first.
    const keys = require('../lib/selfheal/keys');
    const k = keys.trial('onetouchtv', 'key') || selfheal.cfg('onetouchtv', 'key', CONFIG_DEFAULTS.key);
    const iv = keys.trial('onetouchtv', 'iv') || selfheal.cfg('onetouchtv', 'iv', CONFIG_DEFAULTS.iv);
    if (Buffer.byteLength(k) !== 32 || Buffer.byteLength(iv) !== 16) return [AES_KEY, AES_IV];
    return [Buffer.from(k, 'utf8'), Buffer.from(iv, 'utf8')];
}
const FETCH_TIMEOUT_MS = 15000;
const FETCH_RETRIES = 2;
const FETCH_RETRY_DELAY_MS = 400;
const CACHE_TTL_MS = 5 * 60 * 1000;

const cache = new Map();

// Last good answer per title. api3.devcorp.me answers 200 for a title, then
// 404 on the same detail/episode URL minutes later (prod audit 2026-11-20).
// That 404 is the API, not the stream: the rows it gave are still playable
// until their own URL expires. So a 404 serves the last good rows (a hit, no
// breaker miss), and only a title with no good answer yet is asked again once.
const LAST_GOOD_TTL_MS = 30 * 60 * 1000;
const LAST_GOOD_MAX = 500;
const lastGood = new Map();
const timing = { notFoundRetryMs: 1000 };

function cacheIdentity() {
    return require('crypto').createHash('sha256').update(JSON.stringify([mainUrl(), ottFront(),
        selfheal.cfg('onetouchtv','key',CONFIG_DEFAULTS.key),selfheal.cfg('onetouchtv','iv',CONFIG_DEFAULTS.iv)])).digest('hex');
}
function lastGoodKey(tmdbId, mediaType, season, episode) {
    return `${cacheIdentity()}:${mediaType}:${tmdbId}:${season ?? ''}:${episode ?? ''}`;
}

function getLastGood(key) {
    const entry = lastGood.get(key);
    if (!entry) return null;
    if (Date.now() > entry.until || urlExpiry.anyStreamExpired(entry.streams)) {
        lastGood.delete(key);
        return null;
    }
    return entry.streams;
}

function setLastGood(key, streams) {
    if (!Array.isArray(streams) || streams.length === 0) return;
    lastGood.delete(key);
    if (lastGood.size >= LAST_GOOD_MAX) lastGood.delete(lastGood.keys().next().value);
    lastGood.set(key, { streams, until: Date.now() + urlExpiry.cappedTtlMs(LAST_GOOD_TTL_MS, streams) });
}

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

function fromCache(key) {
    const entry = cache.get(key);
    if (!entry) return null;
    if (Date.now() - entry.ts > CACHE_TTL_MS) {
        cache.delete(key);
        return null;
    }
    return entry.data;
}

function toCache(key, data) {
    cache.set(key, { data, ts: Date.now() });
}

function decrypt(encoded) {
    let s = encoded
        .replace(/-_\./g, '/')
        .replace(/@/g, '+')
        .replace(/\s+/g, '');
    const pad = s.length % 4;
    if (pad !== 0) s += '='.repeat(4 - pad);

    const buf = Buffer.from(s, 'base64');
    // Review I1: a moved host often answers 200 with HTML (parked page, SPA
    // catch-all). That is not a key failure: throw a plain error the
    // classifier calls `drift`, so the host streak counts and a rediscover
    // can run. Ciphertext = base64 alphabet only, AES blocks after decode.
    if (!/^[A-Za-z0-9+/=_.@-]+$/.test(s) || buf.length === 0 || buf.length % 16 !== 0) {
        const head = String(encoded).trim().slice(0, 1) === '<' ? 'html' : 'other';
        const err = new Error(`onetouchtv: upstream body is not ciphertext (${head}, ${String(encoded).length} chars)`);
        err.notCiphertext = true;
        throw err;
    }
    const [key, iv] = aesKeyIv();
    // A wrong key gives bad padding or garbage: one message the classifier
    // calls `key` (Task 6), and no retry (the same key fails again).
    try {
        const decipher = createDecipheriv('aes-256-cbc', key, iv);
        const dec = Buffer.concat([decipher.update(buf), decipher.final()]);
        return JSON.parse(dec.toString('utf8'));
    } catch (e) {
        const err = new Error(`onetouchtv: decrypt to JSON failed: ${e.message}`);
        err.keyError = true;
        throw err;
    }
}

async function fetchEncryptedOnce(url) {
    const res = await fetch(url, {
        headers: fetchHeaders(),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
    });
    if (!res.ok) {
        const err = new Error(`HTTP ${res.status} from ${url}`);
        err.status = res.status;
        throw err;
    }
    const text = await res.text();
    const parsed = decrypt(text);
    return parsed.result;
}

// Retry only what can change on a second try: network errors, timeouts and
// 5xx. A 4xx is the origin's answer; asking again three times only added
// ~1.2s before the same 404 (prod 2026-11-19 08:28 UTC, episode endpoint).
function isRetryable(err) {
    if (err && (err.keyError || err.notCiphertext)) return false;
    return !err || err.status === undefined || err.status >= 500;
}

async function fetchEncrypted(path, cacheTtlMs = CACHE_TTL_MS) {
    const url = path.startsWith('https://') ? path : `${mainUrl()}${path}`;
    const key = `${cacheIdentity()}:${url}`;

    if (cacheTtlMs > 0) {
        const cached = upstream.pinned('onetouchtv') ? null : fromCache(key);
        if (cached !== null) return cached;
    }

    let lastErr;
    for (let attempt = 0; attempt <= FETCH_RETRIES; attempt++) {
        try {
            const data = await fetchEncryptedOnce(url);
            if (cacheTtlMs > 0 && !upstream.pinned('onetouchtv')) toCache(key, data);
            return data;
        } catch (err) {
            lastErr = err;
            if (!isRetryable(err)) break;
            if (attempt < FETCH_RETRIES) {
                console.warn(`[OneTouchTV] fetch failed (attempt ${attempt + 1}): ${err.message}`);
                await sleep(FETCH_RETRY_DELAY_MS * (attempt + 1));
            }
        }
    }
    throw lastErr;
}

const TYPE_MAP = {
    movie: new Set(['movie']),
    series: new Set(['drama', 'variety', 'anime'])
};

function isTypeCompatible(stremioType, onetouchType) {
    const allowed = TYPE_MAP[stremioType];
    if (!allowed) return true;
    return allowed.has(onetouchType.toLowerCase());
}

/** "RRR (2022)" -> { title: 'RRR', year: 2022 }; no trailing "(YYYY)" -> { title, year: null }. */
function splitTitleYear(value) {
    const t = String(value || '');
    const m = /^(.*\S)\s+\((\d{4})\)\s*$/.exec(t);
    return m ? { title: m[1], year: parseInt(m[2], 10) } : { title: t, year: null };
}

function findBestOttMatch(results, title, year, stremioType, targetSeason) {
    if (results.length === 0) return null;

    const filtered = results.filter((r) => isTypeCompatible(stremioType, r.type));

    if (filtered.length === 0) return null;

    // "RRR (2022)": the trailing year is not part of the title (a title under
    // four letters must match exactly). It is stripped for comparison, and a
    // stated year more than one off the wanted year rejects the row.
    const candidates = filtered.map((r) => ({ r, split: splitTitleYear(r.title) }))
        .filter(({ split }) => !split.year || !year || Math.abs(split.year - Number(year)) <= 1)
        .map(({ r, split }) => ({
        title: split.title,
        year: parseInt(r.year, 10) || undefined,
        type: stremioType,
        season: targetSeason ?? undefined,
        raw: r
    }));

    const { best } = findBestMatch(
        {
            title,
            year: year ?? undefined,
            type: stremioType,
            season: targetSeason ?? undefined
        },
        candidates,
        { provider: 'OneTouchTV' }
    );

    return best ? best.raw : null;
}

// A search 404 means "no such keyword": the endpoint answers 404 for some
// spellings (see the macron note below), so it is an empty result and the
// next spelling is tried. Any other failure is the upstream being down and
// is thrown, so the fan-out records an error instead of caching an empty.
async function searchContent(keyword) {
    const path = `/vod/search?keyword=${encodeURIComponent(keyword)}`;
    try {
        const results = await fetchEncrypted(path);
        return Array.isArray(results) ? results : [];
    } catch (err) {
        if (err && err.status === 404) return [];
        console.error(`[OneTouchTV] search failed for "${keyword}": ${err.message}`);
        throw err;
    }
}

// Detail and episode run only after a search hit, so the title exists. A
// failure here, 404 included, is an upstream fault and is thrown. Prod
// 2026-11-19 08:28 UTC: the episode endpoint answered 404 for ~40s, the old
// `return null` made that an empty, and the fan-out cached it for 3 minutes.
async function getDetail(id) {
    const result = await fetchEncrypted(`/vod/${id}/detail`);
    return result ?? null;
}

async function getEpisodeStreams(id, playId) {
    try {
        const result = await fetchEncrypted(`/vod/${id}/episode/${playId}`, 0);
        return result ?? null;
    } catch (err) {
        // Marks where the 404 came from: getOnetouchtvStreams reads it after its retry.
        if (err && err.status === 404) err.episode404 = true;
        throw err;
    }
}

function resolveQuality(quality) {
    if (!quality) return 'Auto';
    const q = quality.toLowerCase();
    if (q === 'auto') return 'Auto';
    if (q.includes('2160') || q.includes('4k') || q.includes('uhd')) return '2160p';
    if (q.includes('1440')) return '1440p';
    if (q.includes('1080')) return '1080p';
    if (q.includes('720')) return '720p';
    if (q.includes('480')) return '480p';
    if (q.includes('360')) return '360p';
    return 'Auto';
}

async function resolveAbsoluteEpisode(imdbId, season, episode) {
    if (season <= 1) return episode;

    const episodesPerSeason = await getEpisodesPerSeason(imdbId);
    if (episodesPerSeason.length < season - 1) return null;

    let offset = 0;
    for (let s = 0; s < season - 1; s++) {
        const count = episodesPerSeason[s] ?? 0;
        if (count === 0) return null;
        offset += count;
    }
    return offset + episode;
}

// "Not in this catalogue" (no search match, wrong film by IMDb id, no such
// season/episode). The fan-out keeps it out of the breaker count; 11-24 7 of
// 10 onetouchtv trips came from plain "not found" empties.
function notListed() { return Object.assign([], { notListed: true }); }

// Search swallows its own 404 (a spelling miss), so a 404 that reaches here
// came from detail or episode, after a search hit.
async function getOnetouchtvStreams(tmdbId, mediaType = 'movie', seasonNum = null, episodeNum = null) {
    const key = lastGoodKey(tmdbId, mediaType, seasonNum, episodeNum);
    try {
        const streams = await resolveStreams(tmdbId, mediaType, seasonNum, episodeNum);
        if (!upstream.pinned('onetouchtv')) setLastGood(key, streams);
        return streams;
    } catch (err) {
        if (!err || err.status !== 404 || upstream.pinned('onetouchtv')) throw err;
        const prev = getLastGood(key);
        if (prev) {
            console.log(`[OneTouchTV] last-good served for ${key} after HTTP 404 (${prev.length} rows)`);
            return prev.map((s) => ({ ...s }));
        }
        console.log(`[OneTouchTV] HTTP 404 for ${key}, no last-good; retrying once in ${timing.notFoundRetryMs}ms`);
        await sleep(timing.notFoundRetryMs);
        let streams;
        try {
            streams = await resolveStreams(tmdbId, mediaType, seasonNum, episodeNum);
        } catch (again) {
            // Review 2026-12-20: the episode URL of one matched title gave
            // 404 on the try and the retry (656908, logged drift
            // rule=unexpected four times). A title miss: still an error, so
            // it is never cached as empty, but titleEmpty keeps it out of the
            // host streak and the breaker (registry noteUpstream).
            if (again && again.status === 404 && again.episode404) {
                again.titleEmpty = true;
                console.log(`[OneTouchTV] episode HTTP 404 for ${key} after retry: title miss`);
            }
            throw again;
        }
        if (!upstream.pinned('onetouchtv')) setLastGood(key, streams);
        return streams;
    }
}

async function resolveStreams(tmdbId, mediaType, seasonNum, episodeNum) {
    console.log(`[OneTouchTV] Fetching streams for TMDB ID: ${tmdbId}, Type: ${mediaType}`);

    try {
        const type = mediaType === 'tv' ? 'series' : 'movie';
        const tmdbType = mediaType === 'tv' ? 'tv' : 'movie';
        const details = await getDetails(tmdbType, tmdbId);
        const title = (details && (details.title || details.name)) || '';
        const year = (details && (details.release_date || details.first_air_date || '').slice(0, 4)) || null;
        if (!title) {
            console.log(`[OneTouchTV] No TMDB title resolved for ${tmdbId}`);
            return [];
        }
        const imdbId = await resolveImdbId(tmdbType, tmdbId);

        const season = seasonNum || 1;
        const episode = episodeNum || 1;

        // A macron is not merely a bad match here, it is a bad REQUEST: the
        // search endpoint answers HTTP 404 for "Bāhubali: The Beginning" and
        // HTTP 200 for the same title without the accent. TMDB spells several
        // of this catalogue's films that way, so the deaccented form has to be
        // tried too. findBestOttMatch still scores the result and the IMDB
        // cross-check below still runs, so a looser query cannot smuggle in a
        // different film.
        // searchSpellings (utils/titleMatch.js) is the shared ladder: accented,
        // deaccented, depunctuated, head-only and doubled-vowel. It collapses
        // to a single entry for a plain ASCII title, so the common case still
        // costs one request.
        const searchKeywords = searchSpellings(title);
        if (type === 'series' && season > 1) {
            searchKeywords.unshift(`${title} Season ${season}`);
        }

        let matchResult = null;
        for (const keyword of searchKeywords) {
            const results = await searchContent(keyword);
            const searchYear = keyword !== title && season > 1 ? null : year;
            const match = findBestOttMatch(results, keyword, searchYear, type, season);
            if (match) {
                matchResult = match;
                break;
            }
        }

        // No other-name search here (review 2026-12-25): the search and detail
        // fields this file reads give no runtime or original language to prove
        // an other-name hit is this film, and a year alone is not proof.
        if (!matchResult) {
            console.log(`[OneTouchTV] "${title}" not found`);
            return notListed();
        }

        if (imdbId && imdbId.startsWith('tt')) {
            const split = splitTitleYear(matchResult.title);
            const matchedYear = matchResult.year ? parseInt(matchResult.year, 10) : (split.year || undefined);
            const resolvedId = await tmdbTitleToImdbId(
                split.title,
                Number.isFinite(matchedYear) ? matchedYear : undefined,
                type
            ).catch(() => null);
            if (resolvedId && resolvedId !== imdbId) {
                console.log(`[OneTouchTV] IMDB ID mismatch — rejecting match: expected ${imdbId}, resolved ${resolvedId}`);
                return notListed();
            }
        }

        const detail = await getDetail(matchResult.id);
        if (!detail || !detail.episodes || detail.episodes.length === 0) {
            console.log(`[OneTouchTV] no episodes in detail for "${matchResult.title}"`);
            return notListed();
        }

        let targetEpisode = null;

        if (type === 'movie') {
            targetEpisode = detail.episodes[0] ?? null;
        } else {
            const targetSeasonInTitle = new RegExp(`\\bseason\\s+${season}\\b`, 'i');
            const anySeasonInTitle = /\bseason\s+(\d+)\b/i;
            const matchedSeasonNum = anySeasonInTitle.exec(matchResult.title);
            const entryIsForTargetSeason =
                season === 1 || targetSeasonInTitle.test(matchResult.title);

            if (
                season > 1 &&
                matchedSeasonNum !== null &&
                parseInt(matchedSeasonNum[1], 10) !== season
            ) {
                console.warn(`[OneTouchTV] matched title names a different season — aborting`);
                return notListed();
            }

            if (entryIsForTargetSeason) {
                targetEpisode = detail.episodes.find((e) => parseInt(e.episode, 10) === episode) ?? null;
            } else {
                let absEp = null;
                if (imdbId) {
                    absEp = await resolveAbsoluteEpisode(imdbId, season, episode);
                }

                if (absEp !== null) {
                    targetEpisode = detail.episodes.find((e) => parseInt(e.episode, 10) === absEp) ?? null;
                }

                if (!targetEpisode && season === 1) {
                    targetEpisode = detail.episodes.find((e) => parseInt(e.episode, 10) === episode) ?? null;
                }
            }
        }

        if (!targetEpisode) {
            console.log(`[OneTouchTV] episode not found (S${season}E${episode})`);
            return notListed();
        }

        const streamData = await getEpisodeStreams(matchResult.id, targetEpisode.playId);
        if (!streamData) return [];

        const sources = streamData.sources ?? [];
        if (sources.length === 0) {
            console.log(`[OneTouchTV] no sources in episode for "${matchResult.title}"`);
            return [];
        }

        const subtitles = [];
        for (const track of streamData.track ?? []) {
            if (track.file && track.name) {
                subtitles.push({ url: track.file, lang: track.name });
            }
        }

        // The upstream source object never exposes per-track audio/language
        // metadata (no EXT-X-MEDIA:TYPE=AUDIO renditions, no audio array —
        // confirmed by fetching the actual .m3u8: it is a single flat media
        // playlist with #EXT-X-ENDLIST and no EXT-X-STREAM-INF variants
        // either). `track[]` is subtitles only (kind: "captions"). So
        // `languages`/`audio` are genuinely unknown here — left empty rather
        // than guessed, and `quality` stays whatever the manifest reports
        // since there is no second rendition to compare against.
        const out = [];
        for (const src of sources) {
            if (!src.url) continue;
            const quality = resolveQuality(src.quality);
            const sourceName = src.name ? ` | ${src.name}` : '';
            const container = (src.type || 'hls').toLowerCase() === 'hls' ? 'hls' : (src.type || null);
            out.push({
                name: `OneTouchTV${sourceName}`,
                title: `${matchResult.title}\n${quality} · ${(src.type ?? 'HLS').toUpperCase()}`,
                url: src.url,
                quality,
                provider: 'OneTouchTV',
                container,
                languages: [],
                audio: [],
                size: null,
                headers: { ...STREAM_HEADERS },
                ...(subtitles.length ? { subtitles } : {})
            });
        }

        const seen = new Set();
        const streams = out.filter((s) => {
            if (seen.has(s.url)) return false;
            seen.add(s.url);
            return true;
        });
        console.log(`[OneTouchTV] Got ${streams.length} stream(s) for "${matchResult.title}"`);
        return streams;
    } catch (err) {
        // Rethrow: an upstream failure is an error, not "no streams".
        console.error(`[OneTouchTV] Error: ${err.message}`);
        throw err;
    }
}

// Task 6: what the key heal run needs from onetouchtv. One api GET for a
// fresh ciphertext (search "RRR"), then lib/selfheal/keys.js reads
// <front>/main.dart.js (1 GET). The registry adds verify and the trigger.
function keyHeal(fetchFn) {
    const keys = require('../lib/selfheal/keys');
    return {
        current: () => { const [k, iv] = aesKeyIv(); return { key: k.toString('utf8'), iv: iv.toString('utf8') }; },
        extract: async () => {
            const r = await fetchFn(`${mainUrl()}/vod/search?keyword=RRR`, { headers: fetchHeaders(), signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
            if (!r || !r.ok) throw new Error(`api HTTP ${r && r.status}`);
            const sample = (await r.text()).trim();
            const out = await keys.extractOnetouchKey({ fetch: fetchFn, front: ottFront(), sample, headers: fetchHeaders() });
            return out && out.key ? { key: out.key, iv: out.iv } : null;
        },
    };
}

module.exports = { getOnetouchtvStreams, STREAM_HEADERS, CONFIG_DEFAULTS, UPSTREAM, keyHeal, _internal: { mainUrl, decrypt, fetchHeaders, aesKeyIv, fetchEncryptedOnce, isRetryable, cache, lastGood, timing, findBestOttMatch, splitTitleYear } };