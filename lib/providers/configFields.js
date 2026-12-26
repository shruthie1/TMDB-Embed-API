'use strict';
// The settings of a shipped provider an admin may edit on the Providers page
// (owner 2026-12-26: addresses of existing providers must be editable).
//
// Only fields the code reads at call time through lib/selfheal/config.js cfg()
// are listed, so an edit changes what the provider fetches with no restart:
//   castletv.js, multimovies.js, vidrift.js, vidrock.js, onetouchtv.js,
//   showsst.js, vaplayer.js, hubcloud.js (all CONFIG_DEFAULTS via cfg), and the
//   data types through lib/mmhub/extractorConfig.js (every default key via cfg).
// `in: 'source'` fields sit in the record's server-only source; they are never
// served. `in: 'config'` fields are served in /api/resolve-config, so each
// kind also obeys what installed apps parse (android ResolveConfig.kt):
//   origins  https origin, no path, query or user (apiBases, hosts); `max` is
//            the number the app keeps (apiBases and showsst take 2)
//   endpoint https URL, no user or # part (endpoint())
//   path     starts with one "/", no "..", only listed placeholders (path(), vidrift template())
//   mirrors  showsst pairs of origins, at most 2 (showsst())
//   ms       a whole number in the app's clamp range
// Not listed, on purpose:
//   netmirror  a test sends requests to NetMirror (CLAUDE.md rule 5)
//   mapple     the server never reads its addresses; only the app does, so a
//              server test cannot prove an edit
//   keys, IVs, seal secrets, user agents and patterns: decode values, not
//              settings; they stay as shipped or as self-heal sets them

const F = (key, kind, label, help, extra = {}) => Object.freeze({ key, kind, label, help, in: 'config', ...extra });

const FIELDS = Object.freeze({
    castletv: [F('bases', 'origins', 'API addresses', 'The first one is used; the rest are tried when it fails.', { max: 10 })],
    hubcloud: [
        F('base', 'endpoint', 'Player site', 'Where the player page and its Referer come from.'),
        F('budgetMs', 'ms', 'Time limit', 'Longest wait for links, in milliseconds.', { min: 1000, max: 12000 }),
    ],
    multimovies: [
        F('bases', 'origins', 'VidBolt addresses', 'The first one is used; the rest are tried when it fails.', { max: 10 }),
        F('resolvePath', 'path', 'Resolve path', 'Path on the VidBolt address that answers with links.', { placeholders: [], rule: 'mmResolvePath' }),
        F('playerPath', 'path', 'Player page path', 'Path of the player page. {id} is the film id.', { placeholders: ['id'], needs: ['id'], rule: 'mmPlayerPath' }),
    ],
    vidrift: [
        F('bases', 'origins', 'Embed addresses', 'The first one is used. Installed apps keep the first 2.', { max: 2 }),
        F('moviePath', 'path', 'Film page path', '{id} is the TMDB id.', { placeholders: ['id'], needs: ['id'] }),
        F('tvPath', 'path', 'Episode page path', '{id} TMDB id, {s} season, {e} episode.', { placeholders: ['id', 's', 'e'], needs: ['id', 's', 'e'] }),
    ],
    vidrock: [F('bases', 'origins', 'API addresses', 'The first one is used; the rest are tried when it fails.', { max: 10 })],
    vidout: [
        F('base', 'endpoint', 'Site address', 'Film pages are read from here.'),
        F('catalogue', 'endpoint', 'Catalogue address', 'The list of titles this source has.'),
    ],
    gdmirror: [F('base', 'endpoint', 'Site address', 'Embed pages are read from here. Server only.', { in: 'source' })],
    cineverse: [F('base', 'endpoint', 'Site address', 'Embed pages are read from here. Server only.', { in: 'source' })],
    onetouchtv: [
        F('bases', 'origins', 'API addresses', 'The first one is used. Installed apps keep the first 2.', { max: 2 }),
        F('front', 'origins', 'Front site', 'Sent as the Referer. One address.', { max: 1, single: true }),
    ],
    showsst: [F('mirrors', 'mirrors', 'Mirrors', 'Each mirror is an API address and its player address. Installed apps keep the first 2.', { max: 2 })],
    vaplayer: [F('wrapperBases', 'origins', 'Wrapper addresses', 'The first one is used; the rest are tried when it fails.', { max: 10 })],
});

const LOCKED = Object.freeze({
    netmirror: 'Addresses are not editable here: a test would send requests to NetMirror, and repeated requests get us blocked.',
    mapple: 'Addresses are not editable here: only the app reads them, so a server test cannot prove a change.',
});

const PATH_CHARS = /^[A-Za-z0-9/{}_.?=&-]+$/;

// Path rules a provider applies itself (review 2026-12-26, finding 7): the
// provider calls the same function, so the form saves exactly what the code
// uses; a value it would ignore cannot be saved and then pass a test on the
// default. Installed apps read multimovies.resolvePath only (ResolveConfig.kt
// o.path: starts with "/"), which every value here does; they never read playerPath.
const RULES = Object.freeze({
    mmResolvePath: Object.freeze({ test: (v) => typeof v === 'string' && v.length <= 200 && /^\/[\w./-]*$/.test(v),
        text: 'starts with /; letters, digits and / _ . - only (no ? or { })' }),
    mmPlayerPath: Object.freeze({ test: (v) => typeof v === 'string' && v.length <= 200 && /^\/[\w./-]*\{id\}[\w./-]*$/.test(v),
        text: 'starts with /, has {id} once; letters, digits and / _ . - only' }),
});
/** The shared check of a path rule: v => true when the provider uses v. */
function pathRule(name) { return RULES[name].test; }

/** The editable fields of a shipped provider (empty for others). */
// A shipped record of a data type with no entry above gets its type's fields:
// json-source reads its address from the record's server-only source.
const TYPE_FIELDS = Object.freeze({
    'json-source': [F('base', 'endpoint', 'Site address', 'Answers are read from here. Server only.', { in: 'source' })],
});
function fieldsOf(id) {
    if (FIELDS[id]) return FIELDS[id];
    const r = require('./records').shippedOf(id);
    return (r && TYPE_FIELDS[r.type]) || [];
}
function lockedWhy(id) { return LOCKED[id] || null; }

function originError(v) {
    if (typeof v !== 'string' || !v || v.length > 300) return 'an https address up to 300 characters';
    let u;
    try { u = new URL(v); } catch { return 'not an address'; }
    if (u.protocol !== 'https:') return 'https only';
    if (u.username || u.password) return 'no user or password in an address';
    if (u.search || u.hash || (u.pathname && u.pathname !== '/')) return 'the site address only, like https://example.com, with no path';
    if (!/^https:\/\/[^/]+\/?$/.test(v)) return 'the site address only, like https://example.com, with no path';
    return null;
}
function endpointError(v) {
    if (typeof v !== 'string' || !v || v.length > 300) return 'an https address up to 300 characters';
    let u;
    try { u = new URL(v); } catch { return 'not an address'; }
    if (u.protocol !== 'https:') return 'https only';
    if (u.username || u.password) return 'no user or password in an address';
    if (u.hash) return 'no # part in an address';
    return null;
}
function pathError(v, f) {
    if (typeof v !== 'string' || !v || v.length > 200) return 'a path up to 200 characters';
    if (!v.startsWith('/') || v.startsWith('//')) return 'must start with one /';
    if (v.includes('..')) return 'no .. in a path';
    if (!PATH_CHARS.test(v)) return 'letters, digits and / _ . ? = & - { } only';
    const used = [...v.matchAll(/\{([^}]*)\}/g)].map((m) => m[1]);
    const bad = used.filter((p) => !(f.placeholders || []).includes(p));
    if (bad.length || /[{}]/.test(v.replace(/\{[^}]*\}/g, ''))) {
        return (f.placeholders || []).length ? `only ${(f.placeholders).map((p) => `{${p}}`).join(', ')} may be used` : 'no { } placeholders here';
    }
    const missing = (f.needs || []).filter((p) => !used.includes(p));
    if (missing.length) return `needs ${missing.map((p) => `{${p}}`).join(', ')}`;
    return null;
}
const trimSlash = (v) => v.replace(/\/+$/, '');

/**
 * Check one value. Returns { value } (normalised: trailing / removed from
 * origins, as the apps do) or { error, at? } with at = the list index.
 * The caller also runs the public-address guard on every URL in `urls`.
 */
function check(f, v) {
    const urls = [];
    switch (f.kind) {
        case 'origins': {
            if (f.single) {
                const e = originError(v);
                if (e) return { error: e };
                urls.push(trimSlash(v));
                return { value: trimSlash(v), urls };
            }
            if (!Array.isArray(v) || !v.length) return { error: 'at least one address' };
            if (v.length > f.max) return { error: `at most ${f.max} address${f.max === 1 ? '' : 'es'}` };
            const out = [];
            for (let i = 0; i < v.length; i++) {
                const e = originError(v[i]);
                if (e) return { error: e, at: i };
                const x = trimSlash(v[i]);
                if (out.includes(x)) return { error: 'listed twice', at: i };
                out.push(x);
            }
            return { value: out, urls: out };
        }
        case 'endpoint': {
            const e = endpointError(v);
            if (e) return { error: e };
            return { value: trimSlash(v), urls: [trimSlash(v)] };
        }
        case 'path': {
            if (f.rule) return RULES[f.rule].test(v) ? { value: v, urls } : { error: RULES[f.rule].text };
            const e = pathError(v, f);
            return e ? { error: e } : { value: v, urls };
        }
        case 'mirrors': {
            if (!Array.isArray(v) || !v.length) return { error: 'at least one mirror' };
            if (v.length > f.max) return { error: `at most ${f.max} mirrors` };
            const out = [];
            for (let i = 0; i < v.length; i++) {
                const m = v[i];
                if (!m || typeof m !== 'object' || Array.isArray(m) || Object.keys(m).some((k) => k !== 'api' && k !== 'player')) return { error: 'each mirror has api and player', at: i };
                const ea = originError(m.api); if (ea) return { error: `api: ${ea}`, at: i };
                const ep = originError(m.player); if (ep) return { error: `player: ${ep}`, at: i };
                const pair = { api: trimSlash(m.api), player: trimSlash(m.player) };
                if (out.some((x) => x.api === pair.api)) return { error: 'api listed twice', at: i };
                out.push(pair);
                urls.push(pair.api, pair.player);
            }
            return { value: out, urls };
        }
        case 'ms':
            if (!Number.isInteger(v) || v < f.min || v > f.max) return { error: `a whole number of milliseconds, ${f.min} to ${f.max}` };
            return { value: v, urls };
        default:
            return { error: 'unknown field' };
    }
}

/** The shipped value of a field. */
function shippedValue(record, f) {
    const sec = (record && record[f.in]) || {};
    return sec[f.key];
}

module.exports = { fieldsOf, lockedWhy, check, shippedValue, pathRule, FIELDS, LOCKED };
