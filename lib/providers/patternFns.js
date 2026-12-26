'use strict';
// Pure pattern helpers that lib/providers/patternSandbox.js runs in its worker.

/** True when `src` (flags `flags`) matches `text`. */
function test(src, flags, text) { return new RegExp(src, flags || '').test(String(text)); }

/** Index of the first name that matches `src`, or -1. */
function pickIndex(names, src, flags) {
    const re = new RegExp(src, flags || '');
    return names.findIndex((n) => re.test(String(n)));
}

// json-source extract.from 'pattern': group 1 of the first match, or null.
function firstGroup(src, flags, text) { const m = new RegExp(src, flags || '').exec(String(text)); return m && m[1] != null ? m[1] : null; }

module.exports = { test, pickIndex, firstGroup };
