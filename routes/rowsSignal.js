'use strict';

// GET /api/rows-signal: per-title request counts and the audio languages that
// played well (lib/rowsSignal.js). Public and read only; the web /api/rows
// route uses it to rank the top10 row. Rebuilt at most every 10 minutes.

const { createRowsSignal } = require('../lib/rowsSignal');

function registerRowsSignalRoute(app, { signal = createRowsSignal() } = {}) {
    app.get('/api/rows-signal', (req, res) => {
        const body = signal.get();
        // An unavailable answer is retried in 60 s here; a CDN must not keep it 600 s.
        res.set('Cache-Control', body && body.available ? 'public, max-age=300, s-maxage=600' : 'no-store');
        res.json(body);
    });
}

module.exports = { registerRowsSignalRoute };
