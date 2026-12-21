'use strict';

// In-app updates for the Chitram APK (AGENTS.md "In-app updates").
//
// GET /api/app/latest                 the published release, or 404 NO_RELEASE
// GET /api/app/apk/<version>.apk      the APK, with Content-Length and Range
// GET /api/app/apk/latest(.apk)       the APK the manifest names
//
// Files and manifest: lib/appRelease/releases.js. Published by scripts/publish-apk.sh.

const fs = require('fs');
const { publicBase } = require('../lib/runtime/publicBase');
const rel = require('../lib/appRelease/releases');

const APK_TYPE = 'application/vnd.android.package-archive';

function registerAppUpdateRoutes(app, { dir = () => rel.releasesDir() } = {}) {
    app.get('/api/app/latest', (req, res) => {
        res.set('Cache-Control', 'no-cache');
        const m = rel.readManifest(dir());
        if (!m) return res.status(404).json({ error: 'NO_RELEASE' });
        res.json({ ...m, url: rel.apkUrl(m.versionName, publicBase(req)) });
    });

    app.get('/api/app/apk/:file', (req, res) => {
        const d = dir();
        const file = rel.resolveApk(d, req.params.file, rel.readManifest(d));
        if (!file) return res.status(404).json({ error: 'NO_SUCH_APK' });
        fs.stat(file.path, (err, st) => {
            if (err || !st.isFile()) return res.status(404).json({ error: 'NO_SUCH_APK' });
            // `send` does Content-Length, Range (206/416), ETag and HEAD.
            // no-transform: the gzip filter never touches it (proxy/playlistCompression.js).
            res.sendFile(file.path, {
                dotfiles: 'deny',
                acceptRanges: true,
                cacheControl: false,
                headers: {
                    'Content-Type': APK_TYPE,
                    'Content-Disposition': `attachment; filename="${rel.apkName(file.version)}"`,
                    'Cache-Control': req.params.file.startsWith('latest') ? 'no-cache, no-transform' : 'public, max-age=86400, no-transform',
                },
            }, (e) => {
                if (e && !res.headersSent) res.status(e.status || 500).json({ error: 'SEND_FAILED' });
            });
        });
    });
}

module.exports = { registerAppUpdateRoutes };
