'use strict';
// Provider admin routes (docs/provider-architecture.md, section 9). Mounted on
// the /api/admin router (routes/admin.js), after its requireAuth and
// Cache-Control: no-store. Writes have the same request protections as the
// other admin write routes: JSON only (415 otherwise: a cross-site form cannot
// send application/json without a CORS preflight, and the session cookie is
// SameSite=Lax), a small body limit, and checked input.
//
//   GET    /providers                 every record: shipped value, changes, state, revision, last test, health
//   POST   /providers                 create (data types only, starts off)
//   POST   /providers/test            test a draft without saving
//   PATCH  /providers/:id             edit
//   DELETE /providers/:id             soft delete, custom only (409 for shipped)
//   POST   /providers/:id/test        test the saved record
//   POST   /providers/:id/undo        write the latest change's `before` as a new revision
//   GET    /providers/:id/history     audit rows, newest first
//
// Request and answer shapes: docs/api/admin.md is not changed here; see the
// comments on each route.

const express = require('express');
const { createProviderAdmin } = require('../lib/providers/admin');
const ID = /^[a-z0-9]{2,30}$/;

/**
 * The test runner: a child process of its own per test (lib/providers/testChild.js),
 * so a test can never change the live provider. `row` is the admin row the
 * test stands for (the draft, or the saved row; null for a shipped record as shipped).
 */
function defaultTester(record, title, row, opts) {
    return require('../lib/providers/testChild').runInChild(record, title, row || null, opts);
}

// A client that hangs up before its answer cancels its test (waiting or running).
function hangup(res) {
    const ac = new AbortController();
    res.on('close', () => { if (!res.writableFinished) ac.abort(); });
    return { signal: ac.signal };
}

// Health from what the server already keeps (lib/runtime/metrics providerHealth,
// SQLite-backed): last good answer, last error in words, time of the last call.
// The error text is scrubbed like a test step: no full URL, no long token.
function defaultHealth(id) {
    try {
        const registry = require('../providers/registry');
        const p = registry.getProvider(id);
        const h = require('../lib/runtime/metrics').metrics.providerHealth[id];
        const at = Date.now();
        const scrub = require('../lib/providers/adminTest').scrub;
        return {
            serving: Boolean(p && p.enabled), quarantined: Boolean(p && p.quarantined),
            breakerOpen: Boolean(h && ((h.trippedUntil && at < h.trippedUntil) || (h.throttledUntil && at < h.throttledUntil))),
            breakerUntil: h ? Math.max(Number(h.trippedUntil) || 0, Number(h.throttledUntil) || 0) || null : null,
            misses: (h && h.consecutiveMisses) || 0,
            lastOkAt: (h && h.lastOkAt) || null,
            lastError: h && h.lastErr ? scrub(h.lastErr) : null,
            lastMs: h && Number.isFinite(h.lastMs) ? h.lastMs : null,
        };
    } catch { return null; }
}

/** The self-heal state of one provider (utils/upstreamBase document()), read only. */
function defaultHeal(id) {
    try { return require('../utils/upstreamBase').document()[id] || null; } catch { return null; }
}

/** Put back a heal an admin setting replaced (utils/upstreamBase restoreField). */
function defaultHealRestore(id, field, heal) {
    return require('../utils/upstreamBase').restoreField(id, field, heal);
}

function registerProviderAdminRoutes(router, opts = {}) {
    const admin = opts.providerAdmin || createProviderAdmin({
        store: () => opts.providerStore || require('../lib/providers/store').providerStore(),
        tester: opts.tester || defaultTester,
        health: opts.health || defaultHealth,
        heal: opts.heal || defaultHeal,
        healRestore: opts.healRestore || defaultHealRestore,
    });
    const json = express.json({ limit: '32kb' });
    const actor = (req) => (req.session && req.session.u) || 'admin';
    const jsonOnly = (req, res, next) => {
        if (!req.is('application/json')) return res.status(415).json({ success: false, error: 'JSON_REQUIRED' });
        next();
    };
    const idOk = (req, res, next) => {
        if (!ID.test(String(req.params.id || ''))) return res.status(400).json({ success: false, error: 'BAD_ID' });
        next();
    };
    const answer = (res, p, status = 200) => Promise.resolve().then(p).then((v) => res.status(status).json({ success: true, ...v }))
        .catch((e) => {
            if (e && e.status) {
                const { status: s, error, message, errors, revision, contentHash, missing } = e;
                return res.status(s).json({ success: false, error, ...(message && message !== error ? { message } : {}),
                    ...(errors ? { errors } : {}), ...(revision !== undefined ? { revision } : {}), ...(contentHash ? { contentHash } : {}),
                    ...(Array.isArray(missing) ? { missing } : {}) });
            }
            console.error(`[admin] providers: ${e && e.stack || e}`);
            return res.status(500).json({ success: false, error: 'INTERNAL_ERROR' });
        });
    const logWrite = (req, what) => console.warn(`[admin] provider ${what} ${req.params.id || (req.body && req.body.id) || ''} by ${actor(req)}`);

    // -> { success, providers: [describe], storage: {backend, supabase, note}, revision, reasons, types }
    router.get('/providers', (req, res) => answer(res, () => admin.list()));

    // { id, label, type, source, group?, order?, surfaces?, needsProxy?, proxyReason?, limits?, checks?, revision: 0, reason }
    // -> 201 { success, provider: describe }
    router.post('/providers', json, jsonOnly, (req, res) => {
        logWrite(req, 'create');
        answer(res, async () => ({ provider: await admin.create(req.body, actor(req)) }), 201);
    });

    // { draft: {...new provider} | id, changes?, title?: { tmdbId, type, season, episode } } -> { success, test }
    router.post('/providers/test', json, jsonOnly, (req, res) => answer(res, async () => ({ test: await admin.testDraft(req.body, hangup(res)) })));

    // { revision, reason, changes: {...} } -> { success, provider }
    router.patch('/providers/:id', json, jsonOnly, idOk, (req, res) => {
        logWrite(req, 'update');
        answer(res, async () => ({ provider: await admin.patch(req.params.id, req.body, actor(req)) }));
    });

    // { revision, reason } -> { success, provider }
    router.delete('/providers/:id', json, jsonOnly, idOk, (req, res) => {
        logWrite(req, 'delete');
        answer(res, async () => ({ provider: await admin.remove(req.params.id, req.body, actor(req)) }));
    });

    // { title? } -> { success, test }
    router.post('/providers/:id/test', json, jsonOnly, idOk, (req, res) => answer(res, async () => ({ test: await admin.testSaved(req.params.id, req.body, hangup(res)) })));

    // { revision, reason } -> { success, provider, notice?: { code: 'RESTORED_OFF', message, contentHash } }
    router.post('/providers/:id/undo', json, jsonOnly, idOk, (req, res) => {
        logWrite(req, 'undo');
        answer(res, () => admin.undo(req.params.id, req.body, actor(req)));
    });

    // -> { success, id, history: [{ revision, action, actor, reason, before, after, test, at, pushed }] }
    router.get('/providers/:id/history', idOk, (req, res) => answer(res, () => admin.history(req.params.id)));

    return admin;
}

module.exports = { registerProviderAdminRoutes, defaultTester };
