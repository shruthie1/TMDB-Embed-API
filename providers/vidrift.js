// vidrift: the server-only heal facts of the Vidrift record. Its rows come from the json-source engine
// (lib/providers/records.json, providers/types/json-source.js); this file keeps only UPSTREAM, which
// providers/registry.js healFactsOf reads for the host heal (utils/upstreamBase.js), and the built-in
// values the record's config block also holds.
const selfheal = require('../lib/selfheal/config');

// Seed only; the heal store (utils/upstreamBase.js) holds the live host.
const CONFIG_DEFAULTS = {
    bases: ['https://embed.vidrift.net', 'https://embed.vidrift.in'],
    moviePath: '/embed/movie/{id}',
    tvPath: '/embed/tv/{id}/{s}/{e}',
};
const strip = (u) => String(u).replace(/\/+$/, '');
const vidriftSeed = () => strip(selfheal.cfg('vidrift', 'bases', CONFIG_DEFAULTS.bases)[0]);

// healRun: the shared title-page trail and validator (lib/selfheal/vidrift.js), one per rediscover, so its
// GET and validation caps are per run. A candidate host is proven by the serving resolve (the engine) of
// RRR 579974 on that host; the registry pins the host (makeVerify). A host found with a new movie path is
// proven by its RRR page and a playable master on that path (lib/selfheal/vidrift.js check), because
// the engine reads the record's own path.
const VERIFY_TITLE = { tmdbId: '579974', mediaType: 'movie' };
const UPSTREAM = {
    name: 'vidrift',
    get seed() { return vidriftSeed(); },
    verifyTitle: VERIFY_TITLE,
    healRun: () => require('../lib/selfheal/vidrift').createRun(),
};

module.exports = { UPSTREAM, CONFIG_DEFAULTS };
