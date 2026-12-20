'use strict';
// Main-thread stalls a player saw during a play (2026-12-20, after the APK froze
// 2.4 s on Play on Fire TV). Logged, not stored: one line per play that had one.
//   APK (play event, lib/events/schema.js): freezes, freezeMs, freezeAt - Main gave
//     no frame for 700 ms or more (FreezeMeter.kt); freezeAt is "<Screen>:<Phase>".
//   Web (/api/playback-report): blockMs, longFrames - the worst long frame from
//     Play to the first frame (web/lib/player/longFrames.js).
// The routes are open: every field is bounded, anything else is null.

const MAX_MS = 600000;

function int(v, max) {
    if (v == null || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(0, Math.min(max, Math.round(n))) : null;
}

function where(v) {
    return typeof v === 'string' && /^[A-Za-z0-9:_-]{1,40}$/.test(v) ? v : null;
}

/** The stall fields of a report or event body; every key present, null when not sent. */
function jankOf(b) {
    b = b && typeof b === 'object' ? b : {};
    return {
        freezes: int(b.freezes, 1000),
        freezeMs: int(b.freezeMs, MAX_MS),
        freezeAt: where(b.freezeAt),
        blockMs: int(b.blockMs, MAX_MS),
        longFrames: int(b.longFrames, 10000),
    };
}

/** " freeze=2400ms x2 at Player:Resolving", " block=840ms x2", or "" when there was none. */
function jankLine(j) {
    if (!j) return '';
    let s = '';
    if (j.freezes > 0) s += ` freeze=${j.freezeMs || 0}ms x${j.freezes}${j.freezeAt ? ` at ${j.freezeAt}` : ''}`;
    if (j.blockMs > 0) s += ` block=${j.blockMs}ms x${j.longFrames || 0}`;
    return s;
}

module.exports = { jankOf, jankLine, MAX_MS };
