'use strict';
// The inline playlist route (`media.route.inlinePlaylist`). Some answers carry the HLS playlist text that
// their player plays in place of the stream url. The text is too long for a url, so the API serves it:
//
//   GET /media/inline/<name>.m3u8    name = <scope>~<movie|tv>-<tmdbId>[-<season>-<episode>]-<variant>
//
// scope is the record id and variant the ask name. The caller sets which variant names it accepts (a
// pattern); every name also passes the safe base rule below. The name holds everything needed to ask again,
// so a row still plays once the kept text is dropped: the route then asks the caller's refetch(where) once.

const KEEP_MS = 30 * 60 * 1000;
const MAX_KEPT = 40; // about 10 MB of text
const MAX_ASKING = 8; // titles asked upstream at once: the route is public
const MAX_BYTES = 4 * 1024 * 1024;
const PATH = '/media/inline';
const SCOPE = /^[a-z][a-z0-9-]{0,39}$/;
const VARIANT = /^[A-Za-z0-9_-]{1,32}$/;
const NAME = /^([a-z][a-z0-9-]{0,39})~(movie|tv)-(\d{1,10})(?:-(\d{1,4})-(\d{1,5}))?-([A-Za-z0-9_-]{1,32})$/;
const PATTERN_MAX = 80;

const kept = new Map(); // name -> { text, until }
const inflight = new Map();
const _deps = { now: () => Date.now() };

/** A media or master playlist whose every uri is absolute https. */
function usable(text) {
    if (typeof text !== 'string' || text.length > MAX_BYTES || !/^\s*#EXTM3U/.test(text)) return false;
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const uris = lines.filter((l) => !l.startsWith('#'));
    const tagUris = [...text.matchAll(/\bURI="([^"]*)"/g)].map((m) => m[1]);
    return uris.length > 0 && [...uris, ...tagUris].every((u) => /^https:\/\//i.test(u));
}

/** The caller's variant pattern as an anchored RegExp, or a thrown Error (a record fault). */
function namesRule(pattern) {
    if (typeof pattern !== 'string' || !pattern || pattern.length > PATTERN_MAX) throw new Error(`inline route: names is a pattern of 1 to ${PATTERN_MAX} characters`);
    return new RegExp(`^(?:${pattern})$`);
}

/** True when the variant passes the safe base rule and the caller's pattern. */
function variantOk(variant, pattern) {
    const v = String(variant || '');
    return VARIANT.test(v) && namesRule(pattern).test(v);
}

function nameOf({ scope, tmdbId, mediaType, season, episode, variant }) {
    const ep = mediaType === 'tv' ? `-${Number(season) || 1}-${Number(episode) || 1}` : '';
    return `${scope}~${mediaType === 'tv' ? 'tv' : 'movie'}-${tmdbId}${ep}-${variant}`;
}

function parseName(name) {
    const m = NAME.exec(String(name || ''));
    if (!m || (m[2] === 'tv') !== (m[4] !== undefined)) return null;
    return { scope: m[1], mediaType: m[2], tmdbId: m[3], season: m[4] ? Number(m[4]) : null, episode: m[5] ? Number(m[5]) : null, variant: m[6] };
}

function keep(name, text) {
    const now = _deps.now();
    kept.delete(name);
    for (const [k, e] of kept) if (e.until <= now) kept.delete(k);
    while (kept.size >= MAX_KEPT) kept.delete(kept.keys().next().value);
    kept.set(name, { text, until: now + KEEP_MS });
}

/**
 * Keep the text and return the url that serves it, or null when it cannot be served (no base, a text that
 * is not a usable playlist, a scope or variant name the rules refuse). `names`: the caller's variant pattern.
 */
function urlFor(where, text, base, { names }) {
    if (!base || !usable(text) || !SCOPE.test(String(where.scope || '')) || !variantOk(where.variant, names)) return null;
    const name = nameOf(where);
    if (!parseName(name)) return null;
    keep(name, text);
    return `${String(base).replace(/\/+$/, '')}${PATH}/${name}.m3u8`;
}

async function textOf(name, refetch) {
    const hit = kept.get(name);
    if (hit && hit.until > _deps.now()) return hit.text;
    if (!refetch) return null;
    if (inflight.has(name)) return inflight.get(name);
    if (inflight.size >= MAX_ASKING) throw Object.assign(new Error('too many playlists asked at once'), { busy: true });
    const p = Promise.resolve().then(() => refetch(parseName(name))).then((text) => {
        if (!usable(text)) return null;
        keep(name, text);
        return text;
    }).finally(() => inflight.delete(name));
    inflight.set(name, p);
    return p;
}

/** The route. `refetch(where)`: optional, gives the text again (a promise) when the kept text is gone. */
function registerRoutes(app, { refetch = null } = {}) {
    app.get(`${PATH}/:name.m3u8`, async (req, res) => {
        const { name } = req.params;
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Cache-Control', 'no-store');
        if (!parseName(name)) return res.status(400).json({ error: 'bad playlist name' });
        try {
            const text = await textOf(name, refetch);
            if (!text) return res.status(404).json({ error: 'no playlist for this title now' });
            res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
            return res.send(text);
        } catch (e) {
            console.warn(`[inline] playlist ${name} failed: ${e.message}`);
            if (e.busy) { res.setHeader('Retry-After', '5'); return res.status(503).json({ error: 'busy, try again' }); }
            return res.status(502).json({ error: 'the source did not answer' });
        }
    });
}

module.exports = { urlFor, usable, nameOf, parseName, namesRule, variantOk, registerRoutes, textOf, PATH, _deps, _clear: () => { kept.clear(); inflight.clear(); } };
