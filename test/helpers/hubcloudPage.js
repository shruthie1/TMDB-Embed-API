'use strict';

// HDPlay4u publishes this data and URL decoder in its own player page.
// Parse data only: never evaluate the page, its guard, or downloaded JavaScript.
const sealed = require('../../lib/media/sealedPage');
const { scriptValue } = require('../../lib/media/pageScript');
const LIMIT = 1024 * 1024;

// The page's own reader rules on the shared reader (lib/media/pageScript.js):
// upper-case names, a 1 MiB page, the first `=` even when it starts `==`, and
// only { } counted toward the depth.
const PAGE_RULES = Object.freeze({ skipComparisons: false, arrays: false, tooDeep: () => new Error('HubCloud page nesting limit') });
function assignment(text, name, object = false) {
    if (!/^[A-Z_]+$/.test(String(name))) return null;
    if (typeof text !== 'string' || text.length > LIMIT) throw new Error('HubCloud page size limit');
    const value = scriptValue(text, name, { ...PAGE_RULES, kind: object ? 'object' : 'string' });
    return value === undefined ? null : value;
}

// The page's sources on the shared sealed-page reader, with the HubCloud
// texts when the caller names none (opts.label empty).
const PAGE_LABEL = 'HubCloud';
const labelled = (opts = {}) => (opts.label ? opts : { ...opts, label: PAGE_LABEL });
const sealedSources = (payload, key, opts) => sealed.sealedSources(payload, key, labelled(opts));
const sealedSourcesYielding = (payload, key, opts) => sealed.sealedSourcesYielding(payload, key, labelled(opts));
const { unseal, publicUrl } = sealed;

// opts: { secrets, signal, deadline } for the v2 seal (lib/media/sealCipher.js).
function parse(html, ctx, opts = {}) {
    const payload = assignment(html, '__PA_PLAY__', true);
    const key = assignment(html, '__PA_SEAL_KEY__');
    if (!payload || payload.ok !== true || !payload.item) throw new Error('HubCloud player data unavailable');
    const item = payload.item;
    if (String(item.tmdb_id) !== String(ctx.tmdbId) || (ctx.imdbId && item.imdb_id && item.imdb_id !== ctx.imdbId))
        throw new Error('HubCloud title identity mismatch');
    if (payload.movie?.tmdb_id != null && String(payload.movie.tmdb_id) !== String(ctx.tmdbId))
        throw new Error('HubCloud contradictory title identity');
    if (ctx.type !== 'movie') {
        if (!(Number(ctx.season) > 0 && Number(ctx.episode) > 0) || Number(item.season) !== Number(ctx.season) || Number(item.episode) !== Number(ctx.episode))
            // otherEpisode: the right series, another of its episodes.
            throw Object.assign(new Error('HubCloud episode identity mismatch'), { otherEpisode: Number(item.season) > 0 && Number(item.episode) > 0 });
    } else if (Number(item.season) > 0 || Number(item.episode) > 0 || (item.type_slug && item.type_slug !== 'movie')) throw new Error('HubCloud media type mismatch');
    const { sources, incomplete, relays } = sealedSources(payload, key, opts);
    const runtime = Number(item.runtime_minutes || payload.movie?.runtime_minutes);
    return { sources, runtimeMinutes: runtime > 0 && runtime < 1440 ? runtime : null, incomplete, relays };
}

module.exports = { assignment, unseal, parse, publicUrl, sealedSources, sealedSourcesYielding };
