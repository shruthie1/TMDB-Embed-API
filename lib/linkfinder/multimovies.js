'use strict';
// The one entry to the MultiMovies page lookup (docs/provider-architecture.md,
// section 7). It wraps lib/mmhub/page.js, which keeps the search, the title
// proof, the caches and the site-move repair.
//
// Who asks it:
//   GDMirror   to learn its key once, and again after the direct link is refused
//   Cineverse  only after its direct link failed: a moved address or "not listed"
//   Nexus      only after its configured address failed: a moved address
//
// lib/ never imports providers/.

const page = require('../mmhub/page');

// Replaceable for tests and for a provider's own stub.
const _deps = { read: (title, options) => page.read(title, options) };

/**
 * What the page says for one title.
 *   { status: 'listed', servers, path }
 *   { status: 'not_listed', path }          the site has no page for the title
 *   { status: 'unavailable', reason }       the site did not answer (reason from the site)
 * title: { tmdbId, type: 'movie'|'tv', season, episode, imdbId? }
 */
async function lookup(title, { signal, read = _deps.read } = {}) {
    let siteError = null;
    const catalog = await read(title, { signal, onSiteFailure: (e) => { siteError = e; } });
    if (!catalog) return { status: 'unavailable', reason: siteError ? siteError.message : null };
    if (catalog.notListed || !Array.isArray(catalog.servers) || !catalog.servers.length) {
        return { status: 'not_listed', path: catalog.path || null, catalog };
    }
    return { status: 'listed', servers: catalog.servers, path: catalog.path || null, catalog };
}

/**
 * The page's server whose name matches `namePattern` (a regex source, case-insensitive).
 * Adds status 'no_server' when the page lists the title but not that server.
 */
async function server(title, namePattern, options = {}) {
    const found = await lookup(title, options);
    if (found.status !== 'listed') return found;
    let hit;
    if (typeof options.pick === 'function') {
        // An admin (custom) pattern: matched away from the main thread (lib/providers/patternSandbox.js).
        const i = await options.pick(found.servers.map((s) => String(s.name || '')), namePattern);
        hit = i >= 0 ? found.servers[i] : undefined;
    } else {
        let re;
        try { re = new RegExp(namePattern, 'i'); } catch { throw new Error(`link finder: bad server pattern ${namePattern}`); }
        hit = found.servers.find((s) => re.test(String(s.name || '')));
    }
    return hit ? { ...found, status: 'listed', server: hit } : { ...found, status: 'no_server' };
}

module.exports = { lookup, server, _deps };
