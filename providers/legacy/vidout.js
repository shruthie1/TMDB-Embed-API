// Frozen copy of providers/vidout.js at 8bff891, before the shared types. Runs only when the provider's engine is
// `legacy` (providers/registry.js engineOf). Delete once the new path has proven itself in production.
'use strict';
// vidout - MultiMovies' "VIDOUT" server (vidout.pages.dev). Its player reads
// a public GitHub catalogue keyed on the TMDB id:
//   movie: raw.githubusercontent.com/Watchout2025/api/refs/heads/main/hls/movie/<tmdb>
//          -> one line, the HLS master url (.../hls3/.../master.txt)
//   tv:    .../hls/tv/<tmdb>/S<season>.json -> { "<episode>": url }
// A title missing from the catalogue answers 404 (the page then falls back to
// other embeds); that is no rows here, not an error.
//
// Measured 2026-11-24 (multimovies-servers.md, insertunit-vidout.md):
//   - Pushpa 2 (857598): master 200 with 4 tagged renditions hi (DEFAULT),
//     ml, ta, te. RRR (579974): one 1080p variant, audio muxed, no tag.
//   - Master and playlists need Referer vidout.pages.dev (404 without, 200
//     with). Not bound to the IP or User-Agent (VM-resolved url 200 from the
//     Mac). So web goes through /m3u8-proxy, the APK sends the Referer.
//   - Segments are MPEG-TS named .woff2, served as `video/MP2T`.
//   - Only a direct master is used; the catalogue's iframe (`#`) and packed
//     player (/e/<id>) links are skipped.
//
// Language comes only from the master (lib/media/taggedHlsRow.js): RRR's
// untagged track stays unknown.

const tagged = require('../../lib/media/taggedHlsRow');
const { createDropAccount, attach, record: recordDrops } = require('../../lib/selfheal/dropAccount');

const CATALOGUE = 'https://raw.githubusercontent.com/Watchout2025/api/refs/heads/main/hls';
const ORIGIN = 'https://vidout.pages.dev';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const HEADERS = Object.freeze({ 'User-Agent': UA, Referer: `${ORIGIN}/`, Origin: ORIGIN });

const CONFIG_DEFAULTS = { enabled: true, base: ORIGIN, catalogue: CATALOGUE, userAgent: UA, budgetMs: 12000, stepTimeoutMs: 6000 };
const _config = {
    budgetMs: Number(process.env.VIDOUT_BUDGET_MS) || 12000,
    stepTimeoutMs: 6000,
};

const _deps = {
    fetchText: (url, headers, timeoutMs = _config.stepTimeoutMs) => tagged.fetchText(url, headers, timeoutMs),
    runtimeMinutes: (tmdbId) => require('../../lib/selfheal/proof').runtimeMinutes(tmdbId),
};

// Canary validation title: Pushpa 2, the tagged Telugu master.
const CANARY_TITLE = { tmdbId: '857598', mediaType: 'movie' };

function catalogueUrl(tmdbId, type, season = null, catalogue = CATALOGUE) {
    return type === 'tv' ? `${catalogue}/tv/${tmdbId}/S${season}.json` : `${catalogue}/movie/${tmdbId}`;
}

/** Pure: the catalogue value if it is a direct master url, else null. */
function usableLink(value) {
    const link = String(value || '').trim();
    if (!/^https?:\/\/\S+$/.test(link) || link.includes('#')) return null;
    if (/\/(e|v|embed)\/[a-z0-9]+$/i.test(link)) return null;
    return link;
}

// A catalogue 404 is the upstream saying "no such title", not a failure. The
// marker keeps it out of the breaker: the catalogue holds a few hundred titles,
// so five misses in a row are normal. Prod 2026-11-24 15:07 UTC: five
// not-in-catalogue titles tripped vidout's breaker, and Pushpa 2 (its tagged
// Telugu master) was then skipped for 10 minutes.
function notListed() { return Object.assign([], { notListed: true }); }

// The catalogue repo's other stream folders. vidout.pages.dev plays them in
// this order when hls/ has no entry for the title. Measured 2026-12-23:
//   orion   gzip.rousav.tech: tagged masters (GoT S1E2: eng/hin/kan/tam/tel).
//           Playlists 403 to any Referer and to a foreign Origin, 200 to none.
//           Bursts of ~20 requests answer 403 for a while.
//   bigbang maple6.darkbright6.top: master 404 with a foreign Origin, 200 with
//           none. 5 of 6 sampled links were dead (404 with any headers).
//   kisskh  rumble .mp4 files (tv) and one sooplive HLS master (movie).
// Rows from these folders carry only a User-Agent (no Referer, no Origin).
const EXTRA_FOLDERS = Object.freeze(['orion', 'bigbang', 'kisskh']);

/** Pure: the catalogue folder next to hls/, or null when the base is not .../hls. */
function folderBase(catalogue, folder) {
    return /\/hls\/?$/.test(catalogue) ? catalogue.replace(/\/hls\/?$/, `/${folder}`) : null;
}

/**
 * Pure: why an extra folder's link is not used (a drop reason), or null when
 * it is a playable HLS master. api_key -> policy, .mp4 -> unsupported-kind,
 * an embed/iframe link -> shape.
 */
function extraDropReason(value) {
    const link = usableLink(value);
    if (!link) return 'shape';
    let u;
    try { u = new URL(link); } catch { return 'shape'; }
    if (/[?&]api_key=/i.test(u.search)) return 'policy';
    if (!/\.m3u8$/i.test(u.pathname)) return 'unsupported-kind';
    return null;
}

/**
 * Pure: an extra folder's value if it is an HLS master we can play, else null.
 * An `api_key` link (orion movies, img.rousav.tech) is skipped: every child
 * playlist is 403 without the key and neither the proxy nor the APK re-appends
 * it. A .mp4 link (kisskh tv) is not a master.
 */
function extraLink(value) {
    return extraDropReason(value) ? null : usableLink(value);
}

function entryOf(text, type, episodeNum) {
    if (type !== 'tv') return text;
    let map = null;
    try { map = JSON.parse(text); } catch { map = null; }
    return map && typeof map === 'object' ? map[String(episodeNum)] : null;
}

// Runtime gate for films: 'mismatch' drops the row (wrong cut).
async function runtimeVerdict(tmdbId, masterText, masterUrl, get) {
    const runtime = await _deps.runtimeMinutes(tmdbId).catch(() => null);
    const rc = await tagged.runtimeCheck(masterText, masterUrl, runtime, get);
    const mins = rc.seconds ? Math.round(rc.seconds / 60) : '-';
    return { verdict: rc.verdict, note: `${mins}m vs ${runtime || '-'}m` };
}

// hls/ has no usable link: try orion, bigbang, kisskh in that order. The
// catalogue reads run in parallel. A failed read or a dead master is kept: if
// no folder gives a row, any failure makes this an outage (throw), never
// "not listed". A link that is there but we cannot play is a drop
// (lib/selfheal/dropAccount.js): no row ends as dropped-all, not notListed.
// notListed only when no folder has a value for the title.
async function fromExtraFolders({ tmdbId, type, seasonNum, episodeNum, config, left, t0 }) {
    const ua = { 'User-Agent': config.userAgent };
    const headers = Object.freeze({ 'User-Agent': config.userAgent });
    const folders = EXTRA_FOLDERS.map((f) => ({ folder: f, base: folderBase(config.catalogue, f) })).filter((f) => f.base);
    const reads = await Promise.allSettled(folders.map(({ base }) => _deps.fetchText(catalogueUrl(tmdbId, type, seasonNum, base), ua, left())));
    const failures = [];
    const label = `${type} ${tmdbId}${type === 'tv' ? ` S${seasonNum}E${episodeNum}` : ''}`;
    const acct = createDropAccount('vidout', { tmdbId });
    const finish = (rows) => attach(rows, recordDrops(acct.summary(rows)));
    for (let i = 0; i < folders.length; i++) {
        const { folder } = folders[i];
        const r = reads[i];
        if (r.status === 'rejected') { failures.push(`${folder} catalogue ${r.reason && r.reason.message}`); continue; }
        const cat = r.value;
        if (cat.status === 404) continue;
        if (!(cat.status >= 200 && cat.status < 300)) { failures.push(`${folder} catalogue HTTP ${cat.status}`); continue; }
        const value = entryOf(cat.text, type, episodeNum);
        if (!String(value || '').trim()) continue;
        acct.found(1, folder);
        const why = extraDropReason(value);
        if (why) {
            console.log(`[vidout] ${folder} link not playable for ${label} (${why}) - dropped`);
            acct.drop(why, folder);
            continue;
        }
        const masterUrl = usableLink(value);
        let master;
        try { master = await _deps.fetchText(masterUrl, headers, left()); } catch (e) { failures.push(`${folder} master ${e.message}`); acct.drop('network', folder); continue; }
        if (!(master.status >= 200 && master.status < 300)) { failures.push(`${folder} master HTTP ${master.status}`); acct.drop('master-http', folder); continue; }
        const row = rowFromMaster(master.text, masterUrl, headers);
        if (!row) { failures.push(`${folder} master without variants`); acct.drop('no-variants', folder); continue; }
        if (type === 'movie') {
            const rv = await runtimeVerdict(tmdbId, master.text, masterUrl, (u) => _deps.fetchText(u, headers, left()));
            if (rv.verdict === 'mismatch') { console.log(`[vidout] ${folder} runtime mismatch ${tmdbId}: ${rv.note} - dropped`); acct.drop('policy', folder); continue; }
        }
        acct.keep(row, folder);
        console.log(`[vidout] ok ${tmdbId} via ${folder} in ${Date.now() - t0}ms rows=1 langs=[${row.languages.join(',')}] ${row.quality}`);
        return finish([row]);
    }
    if (failures.length) {
        finish([]);
        throw new Error(`vidout: no hls/ link and extra sources failed for ${label}: ${failures.join('; ')}`);
    }
    if (acct.summary([]).found > 0) return finish([]);
    console.log(`[vidout] not-in-catalogue ${label} (hls, ${folders.map((f) => f.folder).join(', ')})`);
    return notListed();
}

function rowFromMaster(masterText, masterUrl, headers = HEADERS) {
    return tagged.rowFromMaster(masterText, masterUrl, { provider: 'vidout', display: 'VIDOUT', headers });
}

async function getVidoutStreams(tmdbId, mediaType = 'movie', seasonNum = null, episodeNum = null) {
    const type = mediaType === 'tv' ? 'tv' : 'movie';
    if (type === 'tv' && !(seasonNum && episodeNum)) {
        console.log(`[vidout] tv ${tmdbId} without season/episode - no rows (never guess S1E1)`);
        return [];
    }
    const config = require('../../lib/mmhub/extractorConfig').current('vidout', CONFIG_DEFAULTS, _config);
    if (!config.enabled) return notListed();
    const headers = Object.freeze({ 'User-Agent': config.userAgent, Referer: `${config.base}/`, Origin: new URL(config.base).origin });
    const t0 = Date.now();
    const deadline = t0 + config.budgetMs;
    const left = () => require('../../lib/mmhub/extractorConfig').remaining(deadline, config.stepTimeoutMs);
    const cat = await _deps.fetchText(catalogueUrl(tmdbId, type, seasonNum, config.catalogue), { 'User-Agent': config.userAgent }, left());
    if (cat.status === 404) {
        console.log(`[vidout] not-in-catalogue hls/ ${type} ${tmdbId} - trying ${EXTRA_FOLDERS.join(', ')}`);
        return fromExtraFolders({ tmdbId, type, seasonNum, episodeNum, config, left, t0 });
    }
    if (!(cat.status >= 200 && cat.status < 300)) throw new Error(`vidout: catalogue HTTP ${cat.status} for ${tmdbId}`);
    const value = entryOf(cat.text, type, episodeNum);
    const masterUrl = usableLink(value);
    if (!masterUrl) {
        console.log(`[vidout] no direct master in hls/ for ${type} ${tmdbId}${type === 'tv' ? ` S${seasonNum}E${episodeNum}` : ''} - trying ${EXTRA_FOLDERS.join(', ')}`);
        return fromExtraFolders({ tmdbId, type, seasonNum, episodeNum, config, left, t0 });
    }
    const master = await _deps.fetchText(masterUrl, headers, left());
    if (!(master.status >= 200 && master.status < 300)) throw new Error(`vidout: master HTTP ${master.status} for ${tmdbId}`);
    const row = rowFromMaster(master.text, masterUrl, headers);
    if (!row) throw new Error(`vidout: master without variants for ${tmdbId}`);
    if (type === 'movie') {
        const rv = await runtimeVerdict(tmdbId, master.text, masterUrl, (u) => _deps.fetchText(u, headers, left()));
        if (rv.verdict === 'mismatch') {
            console.log(`[vidout] runtime mismatch ${tmdbId}: ${rv.note} - row dropped`);
            return notListed();
        }
        console.log(`[vidout] runtime ${rv.verdict} ${tmdbId}: ${rv.note}`);
    }
    console.log(`[vidout] ok ${tmdbId} in ${Date.now() - t0}ms rows=1 langs=[${row.languages.join(',')}] ${row.quality}`);
    return [row];
}

module.exports = {
    getVidoutStreams,
    CANARY_TITLE,
    HEADERS,
    CONFIG_DEFAULTS,
    catalogueUrl,
    usableLink,
    extraLink,
    extraDropReason,
    folderBase,
    EXTRA_FOLDERS,
    rowFromMaster,
    _config,
    _deps,
};
