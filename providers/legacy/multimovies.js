'use strict';
// Switch back (wave 4): the old server code, run when the record says engine 'legacy' or env
// PROVIDER_ENGINE_LEGACY lists multimovies. Also the heal facts (UPSTREAM) for the registry.
// providers/multimovies.js stays the code live at dae6da1; lib/providers/throttles.js and the tests still read it.
module.exports = require('../multimovies');
