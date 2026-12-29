// multimovies: the server-only heal facts of the MultiMovies (VidBolt) record. Its rows come from the
// json-source engine (lib/providers/records.json, providers/types/json-source.js); this file keeps only
// UPSTREAM, which providers/registry.js healFactsOf reads for the host heal (utils/upstreamBase.js).
const selfheal = require('../lib/selfheal/config');

// Seed only; the heal store (utils/upstreamBase.js) holds the live host.
const CONFIG_DEFAULTS = { bases: ['https://vidbolt.xyz', 'https://vidbolt.pro'] };
const strip = (u) => String(u).replace(/\/+$/, '');
const mmSeed = () => strip(selfheal.cfg('multimovies', 'bases', CONFIG_DEFAULTS.bases)[0]);

// healRun: the VidBolt discovery chain (lib/selfheal/vidbolt.js), one per rediscover, so its GET and
// validation caps are per run. A host found with a new player path is proven by the serving resolve
// (the engine, `fn`) on that host; the registry pins the host (makeVerify).
const UPSTREAM = {
    name: 'multimovies',
    get seed() { return mmSeed(); },
    healRun: () => require('../lib/selfheal/vidbolt').createRun({
        ownResolvePath: (_path, fn, t) => fn(t.tmdbId, t.mediaType, t.season, t.episode),
    }),
};

module.exports = { UPSTREAM };
