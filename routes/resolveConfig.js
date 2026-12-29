'use strict';
// GET /api/resolve-config: the override config the Android app's
// ResolveConfigStore fetches (android/.../resolve/ResolveConfig.kt). It lets a
// provider-site change (host, path, front list, token regex, timeout) reach the
// app as a server edit instead of an app update.
//
// Since 2026-11-21 (provider self-heal) it serves the merged view from
// lib/selfheal/config.js: built-in routes/resolve-config.json < remote
// RESOLVE_CONFIG_URL < verified heals (data/provider-heals.json). The built-in
// file is still re-read when it changes, so an edit on the VM takes effect
// without a restart.
//
// The app treats any missing or invalid field as its built-in default and
// ignores unknown keys, so a broken file degrades to defaults, never to a
// crash. The built-in JSON ships with the app's own defaults exactly
// (test/resolveConfig.test.js checks it).

// Short: the app keeps its own copy for ttlSec, and the Vercel edge in front of
// /api/resolve-config must not pin a stale config for long.
const CACHE_CONTROL = 'public, max-age=300';

// `revision`: a content hash of the served config (built-in, remote, cloud
// and heals together), so the APK can tell whether its copy is current and
// report which config it resolved with (cfgRev, docs/api/events.md). The
// Supabase revision alone misses local heals and built-in edits.
const crypto = require('crypto');
function revisionOf(doc) {
    const { revision, ...rest } = doc || {};
    return crypto.createHash('sha256').update(JSON.stringify(rest)).digest('hex').slice(0, 16);
}
function sourceOf(source) { return source || require('../lib/selfheal/config'); }

// `tmdb.apiKey` (2026-12-19, user decision): lets the APK ask TMDB for an
// IMDb id itself when this server is down (OnDevice.imdbFor). Added at serve
// time only: never written to routes/resolve-config.json or the web copy.
// The first configured key, not getTmdbApiKey()'s random pick, so the
// revision and ETag stay stable between requests. No key: no block.
function tmdbKey() {
    const { config } = require('../utils/config');
    const keys = Array.isArray(config.tmdbApiKeys) ? config.tmdbApiKeys : [];
    const k = String(keys[0] || process.env.TMDB_API_KEY || '').trim();
    return k || null;
}
// `routes` (centralised routes, 2026-12-19): the effective per-provider
// proxy/direct table from lib/routing/providerRoutes.js after remote overrides
// (routesTable), replacing the raw remote `routes` block. The APK's
// DirectRoute reads it; older APKs read only `routes.<p>.apk`, which keeps its
// words (off/device/direct/proxy). Serve-time only, like tmdb: the static
// files never carry it, because a built-in `routes` block would feed
// cfg('routes', p) as an override of every provider.
function routesOf(doc, source) {
    const raw = doc && doc.routes && typeof doc.routes === 'object' && !Array.isArray(doc.routes) ? Object.keys(doc.routes) : [];
    return require('../lib/routing/providerRoutes').routesTable(raw, source);
}
/** This server's own on/off flag (utils/user-config.json); no flag means on. */
function serverFlag(id) {
    const { config } = require('../utils/config');
    return config[`enable${id.charAt(0).toUpperCase()}${id.slice(1)}Provider`] !== false;
}
// `deviceRepair` (client self-heal 2026-12-26, lib/selfheal/deviceRepair.js):
// { enabled, mode, providers }. The APK repairs paths of `providers` on its own
// and reports them while enabled; enabled:false stops attempts and drops its
// local repairs. Serve-time only, from DEVICE_REPAIRS (default review).
/** The served document without `revision`: snapshot plus the serve-time providers, routes, deviceRepair and tmdb blocks. */
function servedDoc(source) {
    const doc = require('../lib/providers/clientDoc').withProviders(sourceOf(source).snapshot(), serverFlag);
    doc.routes = routesOf(doc, sourceOf(source));
    doc.deviceRepair = require('../lib/selfheal/deviceRepair').servedBlock();
    // Only when an admin changed a record's address, host routes or limits (web host, recheck N3).
    // Installed apps read named keys only and skip this one.
    const changes = require('../lib/providers/clientDoc').recordChanges();
    if (Object.keys(changes).length) doc.recordChanges = changes;
    const key = tmdbKey();
    return key ? { ...doc, tmdb: { apiKey: key } } : doc;
}
/** The revision currently served. Throws when the snapshot fails. */
function currentRevision(source = null) { return revisionOf(servedDoc(source)); }
function matches(header, etag) {
    if (!header) return false;
    return String(header).split(',').map((t) => t.trim().replace(/^W\//, '')).some((t) => t === '*' || t === etag);
}

function registerResolveConfigRoute(app, source = null) {
    app.get('/api/resolve-config', (req, res) => {
        let text;
        let etag;
        try {
            const doc = servedDoc(source);
            const revision = revisionOf(doc);
            etag = `"${revision}"`;
            text = JSON.stringify({ ...doc, revision });
        } catch (e) {
            console.error(`[resolve-config] snapshot failed: ${e.message}`);
            return res.status(500).json({ error: 'resolve-config unavailable' });
        }
        res.set('Content-Type', 'application/json; charset=utf-8');
        res.set('Cache-Control', CACHE_CONTROL);
        res.set('ETag', etag);
        if (matches(req.headers['if-none-match'], etag)) return res.status(304).end();
        res.send(text);
    });
}

module.exports = { registerResolveConfigRoute, currentRevision, revisionOf, _servedDoc: servedDoc };
