'use strict';
// Part B helper (not a part): the headers a row carries for its media reads.
// A record never writes a Connection header. `playback.keepAliveConnection: true`
// makes the engine add exactly `Connection: keep-alive`, on rows only.

const ROW_HEADERS_MAX = 10;
const KEEP_ALIVE = Object.freeze({ name: 'Connection', value: 'keep-alive' });
const HOP_BY_HOP = /^(connection|keep-alive|proxy-connection|transfer-encoding|upgrade|te|trailer)$/i;

/** A copy of filled row headers with any hop-by-hop name refused (thrown: a record fault the checker also catches). */
function rowHeaders(filled) {
    const out = {};
    for (const [k, v] of Object.entries(filled || {})) {
        if (HOP_BY_HOP.test(k)) throw new Error(`rows headers: ${k} may not be set by a record`);
        out[k] = v;
    }
    if (Object.keys(out).length > ROW_HEADERS_MAX) throw new Error(`rows headers: at most ${ROW_HEADERS_MAX}`);
    return out;
}

/** Row headers with the engine's keep-alive added when the flag is on. */
function withKeepAlive(headers, playback) {
    if (!playback || playback.keepAliveConnection !== true) return headers;
    return { ...headers, [KEEP_ALIVE.name]: KEEP_ALIVE.value };
}

module.exports = { rowHeaders, withKeepAlive, ROW_HEADERS_MAX, KEEP_ALIVE, HOP_BY_HOP };
