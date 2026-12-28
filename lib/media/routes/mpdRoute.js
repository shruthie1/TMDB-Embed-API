'use strict';
// Neutral entry for the signed-MPD route (`media.route: mpdToHls`). The route
// and its store live in lib/media/mmDash.js and lib/media/mpdHls.js, unchanged;
// engine code requires them only through this file.

const store = require('../mmDash');
const mpdHls = require('../mpdHls');
const hls = require('../hlsManifest');

/**
 * The route row's master text: the route's playlist shape with one untagged
 * "Audio" rendition, so the row builder stamps the plan's language on it the
 * same way as on a read master. `routeUrl`: masterUrl(...) for this MPD.
 */
function routeMaster(parsed, routeUrl) {
    const folder = String(routeUrl).split('?')[0].replace(/master\.m3u8$/, '');
    return mpdHls.masterPlaylist(parsed, (rep) => `${folder}${rep.id}.m3u8`, { language: { code: null, name: 'Audio' } });
}

/** The video codec family the MPD states, or null. */
function statedVideoCodec(parsed) {
    const rep = ((parsed && parsed.reps) || []).find((r) => r.kind === 'video' && r.codecs);
    return hls.videoCodecFamily(rep && rep.codecs) || null;
}

module.exports = {
    masterUrl: store.masterUrlFor,
    publicBase: store.envBase,
    parseSignedUrl: store.parseMpdUrl,
    readMpd: store.getEntry,
    rememberMpd: store.rememberMpd,
    // The MPD a reader already kept (rememberMpd), or null: no request.
    cachedMpd: (mpdUrl) => store._cached(mpdUrl),
    registerRoutes: store.registerMmDashRoutes,
    routeMaster,
    statedVideoCodec,
};
