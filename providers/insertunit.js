'use strict';
// insertunit - the first server inside MultiMovies' "GD mirror" embed
// (api.insertunit.ws/embed/imdb/<imdb>), keyed on the IMDb id.
//
// Measured 2026-11-24 (multimovies-servers.md, insertunit-vidout.md):
//   - ONE page GET: plain HTML whose player opts carry the master as a JS
//     literal `hls: "https://<x>.interkh.com/.../master.m3u8?<signed>"`.
//     A series page carries `seasons: [{season, episodes: [{episode, hls}]}]`.
//   - The master tags each audio rendition: RRR has rus0-5 `ru` (DEFAULT=YES),
//     tel6 `te`, hin7 `hi`; Pushpa 2 has ru/hi/ta and no Telugu. The page's
//     own labels ("Original", "Hindi Original") are NOT used: "Original" is
//     te on RRR and hi on Pushpa 2.
//   - Signed segments are bound to the User-Agent that fetched the page:
//     same UA 200 (Mac fetching a VM-resolved master), another UA 410. Not
//     bound to the IP. A Referer from insertunit answered 400. So the row
//     carries the page UA only; web goes through /m3u8-proxy (a browser
//     cannot set User-Agent), the APK sends it direct.
//   - VM1 cannot getaddrinfo the *.interkh.com rendition hosts (DNAME,
//     utils/dnsFallback.js), so every fetch here uses the fallback lookup.
//   - Max 720p. Signed for 10 days (`t`).
//
// The code is the generic embed-hls type (providers/types/embed-hls.js); the
// site's address, patterns and subtitle rules are in its record
// (lib/providers/records.json). This file keeps the older exports.

const tagged = require('../lib/media/taggedHlsRow');
const embedHls = require('./types/embed-hls');
const RECORD = require('../lib/providers/records').get('insertunit');
// The site's facts: `config` (also served to apps) and `source` (server only).
const SPEC = { ...RECORD.config, ...RECORD.source };

const ORIGIN = SPEC.base;
const UA = SPEC.userAgent;

const _config = {
    budgetMs: Number(process.env.INSERTUNIT_BUDGET_MS) || 12000,
    stepTimeoutMs: 6000,
};

// Replaceable for tests.
const _deps = {
    fetchText: (url, headers, timeoutMs = _config.stepTimeoutMs) => tagged.fetchText(url, headers, timeoutMs),
    imdbOf: (type, tmdbId) => require('../utils/tmdb').resolveImdbId(type, tmdbId),
    runtimeMinutes: (tmdbId) => require('../lib/selfheal/proof').runtimeMinutes(tmdbId),
};

// Page patterns (Part B item 3): read from resolve-config `insertunit` at call
// time, tried in order; the record's values stand in when the config has none.
const CONFIG_DEFAULTS = {
    enabled: true, base: ORIGIN, userAgent: UA, budgetMs: 12000, stepTimeoutMs: 6000,
    hlsPatterns: [...SPEC.hlsPatterns],
    seasonsPatterns: [...SPEC.seasonsPatterns],
};

// The live record on each call (RECORD is the start-up copy; its source is
// fixed, but an admin edits label, checks and limits).
const live = () => require('../lib/providers/records').get('insertunit') || RECORD;
const resolver = embedHls.create(RECORD, { deps: _deps, limits: _config, current: live });
const pats = (override) => embedHls.patterns('insertunit', CONFIG_DEFAULTS, override);

// The canary's validation title (providers/registry.js verifyTitleOf): RRR,
// where the Telugu rendition was found. No heal: this provider has one host.
const CANARY_TITLE = { tmdbId: '579974', mediaType: 'movie' };

function embedUrl(imdbId, base = ORIGIN) {
    return require('./types/template').fill(SPEC.pageUrls.movie, { base, imdb: imdbId });
}

/** Pure: the page's HLS master for a movie, or for one episode; null when none. */
function masterFromPage(html, type, season = null, episode = null, override = null) {
    return embedHls.masterFromPage(html, type, season, episode, pats(override), { ...embedHls.SEASON_FIELDS, ...SPEC.seasons });
}

/** Pure: the page's subtitle files ([] when none). Rules from the record. */
function subtitlesFromPage(html, type, season = null, episode = null, override = null) {
    return embedHls.subtitlesFromPage(html, type, season, episode, pats(override), SPEC.subtitles, { ...embedHls.SEASON_FIELDS, ...SPEC.seasons });
}

/** Pure: the row for a fetched master. */
function rowFromMaster(masterText, masterUrl, agent = UA, subtitles = []) {
    return embedHls.rowFromMaster(live(), masterText, masterUrl, agent, subtitles);
}

function getInsertunitStreams(tmdbId, mediaType = 'movie', seasonNum = null, episodeNum = null) {
    return resolver.legacy(tmdbId, mediaType, seasonNum, episodeNum);
}

// resolve(ctx) runs the exported function late-bound, so a caller that
// replaces getInsertunitStreams (tests, fixture capture) sees the call; the bridge keeps
// the very same array and marks.
const resolve = require('../lib/providers/contract').fromLegacy((...a) => module.exports.getInsertunitStreams(...a));

module.exports = {
    getInsertunitStreams,
    resolve,
    CONFIG_DEFAULTS,
    CANARY_TITLE,
    UA,
    embedUrl,
    masterFromPage,
    subtitlesFromPage,
    rowFromMaster,
    _config,
    _deps,
};
