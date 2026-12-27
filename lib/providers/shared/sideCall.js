'use strict';
// Shared provider part: a side request asked beside the main call (subtitles
// from a second endpoint), started at most once, then waited for a bounded
// time. Moved from providers/vidrock.js and providers/showsst.js, 2026-12-26.
// `ask` owns its own error handling (a failure is its own fallback value).

/** `promise`'s value, or null when it has not settled within `ms`. */
function waitWithin(promise, ms) {
    let timer;
    return Promise.race([promise, new Promise((r) => { timer = setTimeout(() => r(null), ms); })])
        .finally(() => clearTimeout(timer));
}

/**
 * { start(...args), started(), within(ms), answer() }: `ask` runs on the first
 * start only. answer() is the started promise (null before start), for a
 * caller that keeps a late answer (languagesLater.subtitlesWithin).
 */
function sideCall(ask) {
    let p = null;
    return {
        start: (...args) => (p = p || ask(...args)),
        started: () => p !== null,
        within: (ms) => waitWithin(p, ms),
        answer: () => p,
    };
}

module.exports = { sideCall, waitWithin };
