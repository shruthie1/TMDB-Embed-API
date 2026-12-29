'use strict';
// TEST HARNESS ONLY (2026-12-29). The live vidout record runs on the json-source engine. This file was
// providers/vidout.js: it builds the generic catalogue-hls type from the frozen record beside it, so the
// tests that guard that type's rows keep running. No server code requires it.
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
// Language comes only from the master (lib/media/masterRow.js): RRR's
// untagged track stays unknown.
//
// The code is the generic catalogue-hls type (providers/types/catalogue-hls.js);
// the catalogue address, folders and link rules are in its record
// (lib/providers/records.json). This file keeps the older exports.

const tagged = require('../../../lib/media/masterRow');
const catalogueHls = require('../../../providers/types/catalogue-hls');
// Wave 1: the live record runs on the json-source engine (lib/providers/records.json);
// this file keeps the catalogue-hls record it was built from (test/fixtures/type-harness/vidout.catalogue.json).
const frozen = (r) => (r && r.type === 'catalogue-hls' ? r : { ...(r || { id: 'vidout' }), ...require('./vidout.catalogue.json') });
const RECORD = frozen(require('../../../lib/providers/records').get('vidout'));
// The site's facts: `config` (also served to apps) and `source` (server only).
const SPEC = { ...RECORD.config, ...RECORD.source };

const CATALOGUE = SPEC.catalogue;
const ORIGIN = SPEC.base;
const UA = SPEC.userAgent;
const HEADERS = catalogueHls.masterHeaders({ ...SPEC, base: ORIGIN, userAgent: UA });

const CONFIG_DEFAULTS = { enabled: true, base: ORIGIN, catalogue: CATALOGUE, userAgent: UA, budgetMs: 12000, stepTimeoutMs: 6000 };
const _config = {
    budgetMs: Number(process.env.VIDOUT_BUDGET_MS) || 12000,
    stepTimeoutMs: 6000,
};

const _deps = {
    fetchText: (url, headers, timeoutMs = _config.stepTimeoutMs) => tagged.fetchText(url, headers, timeoutMs),
    runtimeMinutes: (tmdbId) => require('../../../lib/selfheal/proof').runtimeMinutes(tmdbId),
};

// The live record on each call (RECORD is the start-up copy; its source is
// fixed, but an admin edits label, checks and limits).
const live = () => frozen(require('../../../lib/providers/records').get('vidout')) || RECORD;
const resolver = catalogueHls.create(RECORD, { deps: _deps, limits: _config, current: live });

// Canary validation title: Pushpa 2, the tagged Telugu master.
const CANARY_TITLE = { tmdbId: '857598', mediaType: 'movie' };

// The catalogue repo's other stream folders. vidout.pages.dev plays them in
// this order when hls/ has no entry for the title. Measured 2026-12-23:
//   orion   gzip.rousav.tech: tagged masters (GoT S1E2: eng/hin/kan/tam/tel).
//           Playlists 403 to any Referer and to a foreign Origin, 200 to none.
//           Bursts of ~20 requests answer 403 for a while.
//   bigbang maple6.darkbright6.top: master 404 with a foreign Origin, 200 with
//           none. 5 of 6 sampled links were dead (404 with any headers).
//   kisskh  rumble .mp4 files (tv) and one sooplive HLS master (movie).
// Rows from these folders carry only a User-Agent (no Referer, no Origin).
// An `api_key` link (orion movies, img.rousav.tech) is skipped: every child
// playlist is 403 without the key and neither the proxy nor the APK re-appends
// it. A .mp4 link (kisskh tv) is not a master.
const EXTRA_FOLDERS = Object.freeze([...SPEC.extraFolders]);

function catalogueUrl(tmdbId, type, season = null, catalogue = CATALOGUE) {
    return catalogueHls.catalogueUrl(SPEC.entryUrls, tmdbId, type, season, catalogue);
}

/** Pure: the catalogue value if it is a direct master url, else null. */
function usableLink(value) { return catalogueHls.usableLink(value, SPEC.rejectLinkPatterns); }

/** Pure: the catalogue folder next to hls/, or null when the base is not .../hls. */
function folderBase(catalogue, folder) { return catalogueHls.folderBase(catalogue, folder, SPEC.primaryFolder); }

/** Pure: why an extra folder's link is not used (a drop reason), or null. */
function extraDropReason(value) { return catalogueHls.extraDropReason(value, SPEC); }

/** Pure: an extra folder's value if it is an HLS master we can play, else null. */
function extraLink(value) { return extraDropReason(value) ? null : usableLink(value); }

function rowFromMaster(masterText, masterUrl, headers = HEADERS) {
    return catalogueHls.rowFromMaster(live(), masterText, masterUrl, headers);
}

// A catalogue 404 is the upstream saying "no such title", not a failure. The
// marker keeps it out of the breaker: the catalogue holds a few hundred titles,
// so five misses in a row are normal. Prod 2026-11-24 15:07 UTC: five
// not-in-catalogue titles tripped vidout's breaker, and Pushpa 2 (its tagged
// Telugu master) was then skipped for 10 minutes.
function getVidoutStreams(tmdbId, mediaType = 'movie', seasonNum = null, episodeNum = null) {
    return resolver.resolveTitle(tmdbId, mediaType, seasonNum, episodeNum);
}

// resolve(ctx) runs the exported function late-bound, so a caller that
// replaces getVidoutStreams (tests, fixture capture) sees the call; the bridge keeps
// the very same array and marks.
const resolve = require('../../../lib/providers/contract').fromLegacy((...a) => module.exports.getVidoutStreams(...a));

module.exports = {
    getVidoutStreams,
    resolve,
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
