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

/** The test runner: the record's own code or type, guarded fetches, the shared TMDB lookups. */
function defaultTester(record, title) {
    const registry = require('../providers/registry');
    const records = require('../lib/providers/records');
    const safe = require('../lib/providers/safeFetch');
    const tagged = require('../lib/media/taggedHlsRow');
    const custom = !records.isShipped(record.id);
    const httpsOnly = custom;
    // Unsaved settings of a shipped provider (lib/providers/configFields.js):
    // every one that differs from the live record is visible to the provider's
    // own code inside this run only (lib/selfheal/config withDraft). The live
    // provider, its heals and other requests never see them.
    const draft = custom ? {} : draftSettings(record, records.get(record.id));
    const run = async (t) => {
        if (custom) return registry.customResolver(record, { trial: true }).legacy(t.tmdbId, t.type, t.season || null, t.episode || null);
        const info = registry.providerInfo(record.id);
        const module = info && registry.loadProvider(info.file);
        if (!module) throw new Error(`${record.id}: no code loaded`);
        return require('../lib/selfheal/config').withDraft(record.id, draft,
            () => registry.runEngine(info, module, { type: t.type, tmdbId: t.tmdbId, season: t.season || null, episode: t.episode || null }));
    };
    return require('../lib/providers/adminTest').runTest(record, title, {
        run,
        fetchText: (url, headers, ms) => safe.fetchText(url, headers, ms, { httpsOnly }),
        fetchBytes: (url, headers, ms, max) => safe.fetchBytes(url, headers, ms, max, { httpsOnly }),
        runtimeMinutes: (tmdbId) => require('../lib/selfheal/proof').runtimeMinutes(tmdbId),
        runtimeCheck: tagged.runtimeCheck,
    });
}

/** { field: value } of the settings where `record` (a draft) differs from `live`. */
function draftSettings(record, live) {
    const out = {};
    for (const f of require('../lib/providers/configFields').fieldsOf(record.id)) {
        const v = ((record && record[f.in]) || {})[f.key];
        const l = ((live && live[f.in]) || {})[f.key];
        if (v !== undefined && JSON.stringify(v) !== JSON.stringify(l)) out[f.key] = v;
    }
    return out;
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

function registerProviderAdminRoutes(router, opts = {}) {
    const admin = opts.providerAdmin || createProviderAdmin({
        store: () => opts.providerStore || require('../lib/providers/store').providerStore(),
        tester: opts.tester || defaultTester,
        health: opts.health || defaultHealth,
        heal: opts.heal || defaultHeal,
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
                const { status: s, error, message, errors, revision, contentHash } = e;
                return res.status(s).json({ success: false, error, ...(message && message !== error ? { message } : {}),
                    ...(errors ? { errors } : {}), ...(revision !== undefined ? { revision } : {}), ...(contentHash ? { contentHash } : {}) });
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
    router.post('/providers/test', json, jsonOnly, (req, res) => answer(res, async () => ({ test: await admin.testDraft(req.body) })));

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
    router.post('/providers/:id/test', json, jsonOnly, idOk, (req, res) => answer(res, async () => ({ test: await admin.testSaved(req.params.id, req.body) })));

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
