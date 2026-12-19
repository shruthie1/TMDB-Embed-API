'use strict';
// POST /api/events: batched device events v1 (docs/api/events.md).
// Parsing in lib/events/schema.js, folding into state in lib/events/ingest.js.

const { parseBatch, MAX_BYTES } = require('../lib/events/schema');

function bodyBytes(req) {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > 0) return declared;
    try { return Buffer.byteLength(JSON.stringify(req.body || null)); } catch { return Infinity; }
}

/**
 * opts.rateLimit  per-IP middleware (lib/runtime/rateLimit createRateLimit)
 * opts.ingest     createEventIngest() result
 * opts.cfgRev     () => current resolve-config revision, or null
 */
function registerEventRoutes(app, { rateLimit, ingest, cfgRev = () => null }) {
    app.post('/api/events', rateLimit, (req, res) => {
        // express.json() upstream caps at 100 KB; the contract is 32 KB.
        if (bodyBytes(req) > MAX_BYTES) return res.status(413).json({ ok: false, error: 'too_large' });
        const parsed = parseBatch(req.body);
        if (parsed.error) return res.status(parsed.status).json({ ok: false, error: parsed.error });
        let out;
        try {
            // Vercel-rewrite traffic shares a few egress IPs: a larger per-IP play budget (lib/events/ingest.js).
            out = ingest(parsed, { ip: req.ip || 'unknown', shared: Boolean(req.headers && req.headers['x-vercel-id']) });
        } catch (e) {
            console.error(`[events] batch failed: ${e.message}`);
            return res.status(500).json({ ok: false, error: 'STORE_WRITE_FAILED' });
        }
        let rev = null;
        try { rev = cfgRev(); } catch (e) { console.warn(`[events] cfgRev unavailable: ${e.message}`); }
        res.json({ ok: true, v: parsed.envelope.v, ...out, cfgRev: rev });
    });
}

module.exports = { registerEventRoutes };
