'use strict';
// Switch back for Cineverse (wave 3): the record runs on the json-source engine (delegate);
// PROVIDER_ENGINE_LEGACY=cineverse or record engine `legacy` runs the code live at abf8f2d,
// providers/cineverse.js (linked type on providers/legacy/cineverse.linked.json), unchanged.
// The registry's legacy branch calls getCineverseStreams directly. It goes through the file's own
// resolve, as the live contract path did, so the failing child it names (failedProvider) stays.
const code = require('../cineverse');
const contract = require('../../lib/providers/contract');

async function getCineverseStreams(tmdbId, type, season, episode) {
    return contract.toLegacy(await code.resolve({ title: { tmdbId, type, season: season || null, episode: episode || null } }));
}

module.exports = { ...code, getCineverseStreams };
