'use strict';
// Switch back for GD mirror (wave 3): the record runs on the json-source engine (delegate);
// PROVIDER_ENGINE_LEGACY=gdmirror or record engine `legacy` runs the code live at abf8f2d,
// providers/gdmirror.js (linked type on providers/legacy/gdmirror.linked.json), unchanged.
// The registry's legacy branch calls getGdMirrorStreams directly. It goes through the file's own
// resolve, as the live contract path did, so the failing child it names (failedProvider) stays.
const code = require('../gdmirror');
const contract = require('../../lib/providers/contract');

async function getGdMirrorStreams(tmdbId, type, season, episode) {
    return contract.toLegacy(await code.resolve({ title: { tmdbId, type, season: season || null, episode: episode || null } }));
}

module.exports = { ...code, getGdMirrorStreams };
