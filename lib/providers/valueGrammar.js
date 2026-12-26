'use strict';
// Value grammar shared by the Node and Kotlin json-source engines
// (framework docs/provider-engine-spec.md section 3). The shared vectors in
// test/fixtures/engine-shared/ are checked against these functions.
// Pure functions: no I/O, no imports from providers/.

const { nestedRepeat } = require('./patternCheck');

const MAX_SAFE = 2 ** 53;
const QUALITY = /\b(2160|1440|1080|720|480|360)p\b/i;
const QUALITY_WORD = /^(2160|1440|1080|720|480|360)$/;

/** Spec 3.2: the string form of a JSON value; null when blank, an object or an array. */
function str(v) {
    if (typeof v === 'string') return v.trim() === '' ? null : v;
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
    if (typeof v === 'boolean') return v ? 'true' : 'false';
    return null;
}

/** Spec 3.2: season and episode compare. Both trimmed, ASCII digits only, equal as integers. */
function seasonMatch(a, b) {
    const x = String(a == null ? '' : a).trim();
    const y = String(b == null ? '' : b).trim();
    return /^[0-9]+$/.test(x) && /^[0-9]+$/.test(y) && Number(x) === Number(y);
}

/** Spec 3.2: row quality. Engine 2 also takes the bare number. */
function quality(v, engine = 2) {
    const s = String(v == null ? '' : v);
    const m = QUALITY.exec(s);
    if (m) return `${m[1]}p`;
    if (engine >= 2 && QUALITY_WORD.test(s)) return `${s}p`;
    return 'Auto';
}

/** An integer: a JSON integer below 2^53 in magnitude, or a string of up to 15 ASCII digits. Else null. */
function int(v) {
    if (typeof v === 'number') return Number.isInteger(v) && Math.abs(v) < MAX_SAFE ? (v === 0 ? 0 : v) : null;
    if (typeof v === 'string' && /^-?[0-9]{1,15}$/.test(v)) { const n = Number(v); return n === 0 ? 0 : n; }
    return null;
}

const ALPHABET = {
    std: 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/',
    url: 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_',
};
/** Spec 3.5: bytes, or null. Padding optional; when present it must make the length a multiple of 4. */
function base64(input, mode = 'std') {
    const abc = ALPHABET[mode];
    if (!abc || typeof input !== 'string') return null;
    let s = input.replace(/[ \t\n\r\f]/g, '');
    const pad = /=*$/.exec(s)[0].length;
    if (pad) {
        if (pad > 2 || s.length % 4 !== 0) return null;
        s = s.slice(0, -pad);
    }
    if (s.length % 4 === 1) return null;
    const out = [];
    let acc = 0; let bits = 0;
    for (const ch of s) {
        const i = abc.indexOf(ch);
        if (i < 0) return null;
        acc = (acc << 6) | i; bits += 6;
        if (bits >= 8) { bits -= 8; out.push((acc >> bits) & 0xff); }
        acc &= (1 << bits) - 1;
    }
    return Buffer.from(out);
}

const daysIn = (y, m) => [31, (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
const ISO = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})?)?$/;
/** Epoch ms from epoch seconds (integer or digit string) or ISO-8601 (no zone = UTC). Else null. No engine 2 key uses dates. */
function date(v) {
    if (typeof v === 'number') return Number.isInteger(v) && Math.abs(v) < MAX_SAFE / 1000 ? v * 1000 : null;
    if (typeof v !== 'string') return null;
    if (/^[0-9]{1,15}$/.test(v)) return Number(v) * 1000;
    const m = ISO.exec(v);
    if (!m) return null;
    const [y, mo, d, h = '0', mi = '0', sec = '0', frac = '', zone = 'Z'] = m.slice(1);
    const Y = +y; const M = +mo; const D = +d;
    if (M < 1 || M > 12 || D < 1 || D > daysIn(Y, M) || +h > 23 || +mi > 59 || +sec > 59) return null;
    let off = 0;
    if (zone !== 'Z') {
        const zh = +zone.slice(1, 3); const zm = +zone.slice(4, 6);
        if (zh > 23 || zm > 59) return null;
        off = (zone[0] === '+' ? 1 : -1) * (zh * 60 + zm) * 60000;
    }
    return Date.UTC(Y, M - 1, D, +h, +mi, +sec, Number(frac.padEnd(3, '0') || 0)) - off;
}

/** WHATWG href of an https address with no user or password; else null. */
function httpsUrl(v) {
    try { const u = new URL(String(v)); return u.protocol === 'https:' && !u.username && !u.password ? u.href : null; } catch { return null; }
}

/** Spec 3.6: the error text for a pattern outside the shared subset, or null. */
function patternError(src) {
    if (typeof src !== 'string' || !src || src.length > 300) return 'a pattern is 1 to 300 characters';
    if (/[^\x20-\x7e]/.test(src)) return 'ASCII characters only';
    for (let i = 0; i < src.length; i++) {
        const ch = src[i];
        if (ch === '\\') {
            const n = src[i + 1] || '';
            if (/[1-9]/.test(n) || (n === 'k' && src[i + 2] === '<')) return 'no back-references';
            if ((n === 'p' || n === 'P') && src[i + 2] === '{') return 'no \\p{...} classes';
            i++;
            continue;
        }
        if (ch === '(' && src[i + 1] === '?') {
            const rest = src.slice(i + 2);
            if (/^<[=!]/.test(rest)) return 'no lookbehind';
            if (rest[0] === '>') return 'no atomic groups';
            if (/^[a-zA-Z-]+[:)]/.test(rest)) return 'no inline flags';
        }
    }
    if (/[*+?}]\+/.test(src.replace(/\\./g, ''))) return 'no possessive repeats';
    if (nestedRepeat(src)) return 'a repeated group holds another repeat';
    try { new RegExp(src, 'i'); } catch (e) { return e.message; }
    return null;
}
const patternValid = (src) => patternError(src) === null;

module.exports = { str, seasonMatch, quality, int, base64, date, httpsUrl, patternError, patternValid };
