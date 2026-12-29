'use strict';
// The shipped hubcloud record on the engine (providers/types/json-source.js), as providers/registry.js
// builds it, with a stub reader: no request leaves the process. `read(url, options)` answers
// { status, text, location? } like lib/providers/safeFetch read().
const jsonSource = require('../../providers/types/json-source');
const records = require('../../lib/providers/records');

const KEY = 'public-page-key';
const seal = (v) => 'pa!~' + Buffer.from(v).map((b, i) => b ^ KEY.charCodeAt(i % KEY.length)).toString('base64url');
/** A v1 player page for one film (or episode), its stream sealed with the page key. */
function playerPage({ tmdbId = 579974, imdbId = 'tt8178634', runtime = 150, master = 'https://cdn.example/master.m3u8', extra = {} } = {}) {
    const item = { tmdb_id: tmdbId, imdb_id: imdbId, runtime_minutes: runtime, ...extra };
    return `<script>window.__PA_SEAL_KEY__=${JSON.stringify(KEY)};window.__PA_PLAY__=${JSON.stringify({ ok: true, item, streams: [{ m3u8_url: seal(master) }] })};</script>`;
}
const MASTER = '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",LANGUAGE="te",NAME="Telugu",URI="te.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720,AUDIO="a"\n720.m3u8\n';
const MEDIA = '#EXTM3U\n#EXTINF:9000,\ns.ts\n#EXT-X-ENDLIST\n';

/** resolve(tmdbId, type, season, episode): the engine's rows for the hubcloud record. */
function hubcloudEngine(read, { imdbId = 'tt8178634', runtime = 150, deps = {}, trial = false } = {}) {
    const all = { read: async (url, o = {}) => ({ url, retryAfter: null, ...(await read(url, o)) }), imdbOf: async () => imdbId, runtimeMinutes: async () => runtime,
        now: () => Date.now(), cachedTags: () => undefined, probeLater: () => {}, ...deps };
    const engine = jsonSource.create(records.get('hubcloud'), { deps: all, trial, current: () => records.get('hubcloud') });
    return { resolve: (tmdbId, type = 'movie', season = null, episode = null) => engine.resolveTitle(String(tmdbId), type, season, episode) };
}

/** Clears the engine's per-record memory (cool-downs, bad hosts, kept moves). */
const resetEngine = () => require('../../providers/types/jsonSourceBlocks')._reset();

module.exports = { hubcloudEngine, playerPage, resetEngine, MASTER, MEDIA };
