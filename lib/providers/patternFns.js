'use strict';
// Pure pattern helpers that lib/providers/patternSandbox.js runs in its worker.

/** True when `src` (flags `flags`) matches `text`. */
function test(src, flags, text) { return new RegExp(src, flags || '').test(String(text)); }

/** Index of the first name that matches `src`, or -1. */
function pickIndex(names, src, flags) {
    const re = new RegExp(src, flags || '');
    return names.findIndex((n) => re.test(String(n)));
}

module.exports = { test, pickIndex };
