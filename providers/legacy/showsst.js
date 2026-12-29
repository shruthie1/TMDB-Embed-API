'use strict';
// Switch back (wave 4): the old server code, run when the record says engine 'legacy'
// or env PROVIDER_ENGINE_LEGACY lists showsst. Also the heal facts (UPSTREAM) for the registry.
// providers/showsst.js stays the code live at dae6da1; the inline route's refetch and the canary's
// explore are still read from it.
module.exports = require('../showsst');
