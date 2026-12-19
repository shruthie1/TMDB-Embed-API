'use strict';
// A MultiMovies run that returned partial only because some VidBolt servers
// had not answered yet reports here when every one of them later answered 2xx
// and its masters built (providers/multimovies.js). apiServer listens and
// drops the partial label on the cached answer of that run, or caches the
// late rows of a 0-row run. A 429, a timeout or a master blip never reports.
//
// heal: { provider, tmdbId, type, season, episode, anchors, rows }
// anchors: urls of the rows the run returned ([] for a 0-row run).
// rows: rows built from the late answers (raw provider rows).

const { EventEmitter } = require('events');

const events = new EventEmitter();

function healed(heal) { events.emit('healed', heal); }

/** Subscribe; returns an unsubscribe function. */
function onHealed(fn) {
    events.on('healed', fn);
    return () => events.off('healed', fn);
}

module.exports = { healed, onHealed };
