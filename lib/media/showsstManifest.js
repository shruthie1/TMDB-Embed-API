// ShowsSt inline playlists. Its answer can carry `source.manifest`, the HLS
// playlist text its own player plays in place of `source.url`. Measured
// 2026-12-23, Srimathi 1737773 s1: segments listed by `url` answer 403 on
// VM, web and APK; a segment from `manifest` answers 200, 1233656 bytes.
// The text is 217-257 KB, too long for a url, so the API serves it:
//
//   GET /showsst/m/<movie|tv>-<tmdbId>[-<season>-<episode>]-<source>.m3u8
//
// The name holds everything needed to ask upstream again, so a row still
// plays after an API restart or once the kept text is dropped. Segment urls
// are absolute and need the player's Referer: the row's headers carry it.

const KEEP_MS = 30 * 60 * 1000;
const MAX_KEPT = 40; // about 10 MB of text
const MAX_ASKING = 8; // titles asked upstream at once: the route is public
const MAX_BYTES = 4 * 1024 * 1024;
const NAME_RE = /^(movie|tv)-(\d{1,10})(?:-(\d{1,4})-(\d{1,5}))?-(s\d|default)$/;

const kept = new Map(); // name -> { text, until }
const inflight = new Map();
const _deps = { now: () => Date.now(), refetch: null };

/** A media or master playlist whose every uri is absolute https. */
function usable(text) {
    if (typeof text !== 'string' || text.length > MAX_BYTES || !/^\s*#EXTM3U/.test(text)) return false;
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const uris = lines.filter((l) => !l.startsWith('#'));
    const tagUris = [...text.matchAll(/\bURI="([^"]*)"/g)].map((m) => m[1]);
    return uris.length > 0 && [...uris, ...tagUris].every((u) => /^https:\/\//i.test(u));
}

function nameOf({ tmdbId, mediaType, season, episode, variant }) {
    const ep = mediaType === 'tv' ? `-${Number(season) || 1}-${Number(episode) || 1}` : '';
    return `${mediaType === 'tv' ? 'tv' : 'movie'}-${tmdbId}${ep}-${variant}`;
}

function parseName(name) {
    const m = NAME_RE.exec(String(name || ''));
    if (!m || (m[1] === 'tv') !== (m[3] !== undefined)) return null;
    return { mediaType: m[1], tmdbId: m[2], season: m[3] ? Number(m[3]) : null, episode: m[4] ? Number(m[4]) : null, variant: m[5] };
}

function keep(name, text) {
    const now = _deps.now();
    kept.delete(name);
    for (const [k, e] of kept) if (e.until <= now) kept.delete(k);
    while (kept.size >= MAX_KEPT) kept.delete(kept.keys().next().value);
    kept.set(name, { text, until: now + KEEP_MS });
}

/** Keep the text and return the url that serves it, or null when it cannot be served. */
function urlFor(where, text, base) {
    const name = nameOf(where);
    if (!base || !usable(text) || !parseName(name)) return null;
    keep(name, text);
    return `${String(base).replace(/\/+$/, '')}/showsst/m/${name}.m3u8`;
}

async function textOf(name) {
    const hit = kept.get(name);
    if (hit && hit.until > _deps.now()) return hit.text;
    if (inflight.has(name)) return inflight.get(name);
    if (inflight.size >= MAX_ASKING) throw Object.assign(new Error('too many playlists asked at once'), { busy: true });
    const refetch = _deps.refetch || require('../../providers/showsst').fetchManifest;
    const p = Promise.resolve().then(() => refetch(parseName(name))).then((text) => {
        if (!usable(text)) return null;
        keep(name, text);
        return text;
    }).finally(() => inflight.delete(name));
    inflight.set(name, p);
    return p;
}

function registerShowsstManifestRoutes(app) {
    app.get('/showsst/m/:name.m3u8', async (req, res) => {
        const { name } = req.params;
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Cache-Control', 'no-store');
        if (!parseName(name)) return res.status(400).json({ error: 'bad playlist name' });
        const wasKept = kept.has(name);
        try {
            const text = await textOf(name);
            console.log(`[showsst] playlist ${name} ${wasKept ? 'kept' : 'asked again'} ${text ? `${text.length}b` : 'none'}`);
            if (!text) return res.status(404).json({ error: 'no playlist for this title now' });
            res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
            return res.send(text);
        } catch (e) {
            console.warn(`[showsst] playlist ${name} failed: ${e.message}`);
            if (e.busy) { res.setHeader('Retry-After', '5'); return res.status(503).json({ error: 'busy, try again' }); }
            return res.status(502).json({ error: 'showsst did not answer' });
        }
    });
}

module.exports = { registerShowsstManifestRoutes, urlFor, usable, parseName, nameOf, _deps, _clear: () => { kept.clear(); inflight.clear(); } };
