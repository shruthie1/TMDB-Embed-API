'use strict';
// Rate-limit state shared between the live server and an admin test child
// (review 2026-12-26, round 4, item A).
//
// WHY: a test child starts with fresh module memory and a throwaway NetMirror
// state file, so it would ask a site that the live server is holding off
// (NetMirror cool-down or newtv block, the MultiMovies VidBolt 429, a HubCloud
// quota, the Nexus quota). The parent sends the live limits in; the child
// sends back the limits it ends with, and the live server keeps the later of
// each. A provider the live server holds off as a whole is not tested at all.

const SOURCES = {
    netmirror: { file: '../../utils/netmirrorGuard', always: true, api: (m) => ({ get: m.guard.snapshot, absorb: m.guard.absorb }) },
    multimovies: { file: '../../providers/multimovies', api: (m) => m.throttle },
    hubcloud: { file: '../../providers/hubcloud', api: (m) => m.throttle },
    nexus: { file: '../../providers/nexus', api: (m) => m.throttle },
};

// A provider's state lives in its module memory: one not loaded has none.
function api(src, load) {
    const p = require.resolve(src.file);
    if (!(require.cache[p] || load || src.always)) return null;
    const a = src.api(require(p)); // a test stub of the module may have none
    return a && typeof a.get === 'function' ? a : null;
}

/** The limits in force in this process: { netmirror, multimovies, hubcloud, nexus }. */
function snapshot() {
    const out = {};
    for (const [k, src] of Object.entries(SOURCES)) {
        const a = api(src, false);
        if (a) out[k] = a.get();
    }
    return out;
}

/** Keep the later of each limit in `snap` and this process's own. */
function absorb(snap, now = Date.now()) {
    for (const [k, v] of Object.entries(snap || {})) {
        const src = SOURCES[k];
        if (!src || !v) continue;
        // A module with no limit in force is not loaded just to be told so.
        if (!src.always && !Object.values(v).some((t) => Number(t) > now)) continue;
        const a = api(src, true);
        if (a) a.absorb(v);
    }
}

/** When the live server holds off provider `id` as a whole: ms epoch, or 0. */
function blockedUntil(id, now = Date.now()) {
    const s = snapshot();
    const t = [Number(require('../runtime/metrics').throttledUntil(id)) || 0];
    if (id === 'netmirror' && s.netmirror) t.push(Number(s.netmirror.throttle && s.netmirror.throttle.until) || 0);
    if (id === 'nexus' && s.nexus) t.push(Number(s.nexus.until) || 0);
    const until = Math.max(...t);
    return until > now ? until : 0;
}

module.exports = { snapshot, absorb, blockedUntil };
