'use strict';
// Switch back (wave 4): the old server code, run when the record says engine 'legacy'
// or env PROVIDER_ENGINE_LEGACY lists castletv. Also the upstream facts for the registry
// and the private config values the engine record names (PRIVATE_CONFIG).
module.exports = require('../castletv');
