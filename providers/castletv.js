// castletv: the server-only facts of the CastleTV record. Its rows come from the json-source engine
// (lib/providers/records.json, providers/types/json-source.js); this file keeps only what the engine
// does not hold:
//   - UPSTREAM: the host heal (utils/upstreamBase.js) reads it through providers/registry.js healFactsOf.
//   - PRIVATE_CONFIG: the app's sign value, server only (lib/providers/privateConfig.js). It never goes
//     into a record, a log, a report or the served config.
const selfheal = require('../lib/selfheal/config');

// Seed only; the heal store (utils/upstreamBase.js) holds the live host.
const CONFIG_DEFAULTS = { bases: ['https://api.hlowb.com'] };
// Read per call: a remote config edit or a heal applies without a restart.
const castleSeed = () => selfheal.cfg('castletv', 'bases', CONFIG_DEFAULTS.bases)[0];
const UPSTREAM = {
    name: 'castletv',
    get seed() { return castleSeed(); },
    get extra() { return selfheal.cfg('castletv', 'bases', CONFIG_DEFAULTS.bases).slice(1); },
};

// The app's sign value. The engine record names it as a private field ({private.apkSignKey}); this server
// code supplies it (lib/providers/privateConfig.js), and env PROVIDER_PRIVATE_CASTLETV_APKSIGNKEY overrides it.
const PRIVATE_CONFIG = Object.freeze({ apkSignKey: 'ED0955EB04E67A1D9F3305B95454FED485261475' });

module.exports = { UPSTREAM, PRIVATE_CONFIG };
