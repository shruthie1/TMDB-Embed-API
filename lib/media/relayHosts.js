'use strict';
// Master hosts and relays (engine3 SPEC 2.5): a title lists a primary host and
// up to 4 relays that serve the same path. A host that failed is skipped for
// badHostMs; the last host that worked goes first when the title lists it.
// Hosts are only reordered or skipped, never added. Rules moved from
// providers/hubcloud.js (hostOrder, markBad, readMaster, isPlaylist) and the
// `rv` origin rule of test/helpers/hubcloudV2.js, with the state passed in so each
// engine record keeps its own. App twin: engine/RelayHosts.kt.
const { publicBase } = require('../mmhub/publishedSources');

const BAD_HOST_MS = 12 * 3600 * 1000;
const BAD_HOST_MAX = 64;

/** Fresh per-record state: { bad: Map<origin, until>, good: origin | null }. */
const newState = () => ({ bad: new Map(), good: null });

/**
 * The origin of `value` when it is a public https origin by its text alone (SPEC 10 R20):
 * no IP literal, no single-label host, no .localhost .local .internal .lan .home name.
 * The connect guard still checks the address. null otherwise.
 */
function publicHost(value) {
    const origin = publicBase(value);
    if (!origin || !origin.startsWith('https://')) return null;
    return /\.(?:lan|home)$/i.test(new URL(origin).hostname) ? null : origin;
}

/**
 * Relays from an answer (SPEC 10 R19): valid values first (a string equal to its own
 * public https origin, or that origin plus "/"), then duplicates dropped, then the first `max`.
 */
function relayOrigins(list, max = 3) {
    const out = [];
    for (const host of Array.isArray(list) ? list : []) {
        if (out.length >= max) break;
        const origin = typeof host === 'string' ? publicHost(host) : null;
        if (origin && (host === origin || host === `${origin}/`) && !out.includes(origin)) out.push(origin);
    }
    return out;
}

/** Hosts to ask for `url`, in order: primary then relays, bad ones dropped (all if none is left), last good first. */
function hostOrder(state, url, relays, now) {
    const primary = new URL(url).origin;
    const all = [primary, ...(relays || []).filter((h) => h !== primary)];
    for (const [host, until] of state.bad) if (until <= now) state.bad.delete(host);
    let order = all.filter((h) => !state.bad.has(h));
    if (!order.length) order = all;
    if (state.good && order.includes(state.good)) order = [state.good, ...order.filter((h) => h !== state.good)];
    return order;
}

function markBad(state, host, ms, now) {
    if (!state.bad.has(host) && state.bad.size >= BAD_HOST_MAX) state.bad.delete(state.bad.keys().next().value);
    state.bad.set(host, Math.max(state.bad.get(host) || 0, now + ms));
    if (state.good === host) state.good = null;
}

/** A host answered a playlist: unmarked, and last good when the final URL is on it. */
function markGood(state, host, finalUrl) {
    state.bad.delete(host);
    let origin = null;
    try { origin = new URL(finalUrl).origin; } catch { /* no final URL: keep the last good */ }
    if (origin === host) state.good = host;
}

const isPlaylist = (text) => typeof text === 'string' && text.replace(/^\uFEFF/, '').trimStart().startsWith('#EXTM3U');

/** The same path and query of `url` on `host`. */
function onHost(host, url) {
    const u = new URL(url);
    return host + u.pathname + u.search;
}

module.exports = { newState, publicHost, relayOrigins, hostOrder, markBad, markGood, isPlaylist, onHost, BAD_HOST_MS, BAD_HOST_MAX };
