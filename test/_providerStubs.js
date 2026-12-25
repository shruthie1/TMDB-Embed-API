'use strict';
// Stub provider modules for the provider admin tests, in the test process and
// in each admin test's child process (lib/providers/testChild.js loads this
// file with --require when a test sets it as the preload).
//
//   PROVIDER_STUBS_KEEP      comma list of shipped ids whose real code runs
//   PROVIDER_STUBS_MISCHIEF  '1': some stubs do what real providers do to
//                            process and heal state while they run (review
//                            2026-12-26 findings 1, 2, 4, 8), so a test can
//                            show that a draft test leaves the live server alone
//   PROVIDER_STUBS_ALLOW_LOOPBACK '1': the address guard lets 127.0.0.1 through
//                            (the fake upstream), as addressGuard._setAllowForTests
//
// TMDB lookups answer one fixed title. No request leaves the machine.
const path = require('path');

const root = path.join(__dirname, '..');
function stub(rel, exports) {
    const id = require.resolve(path.join(root, rel));
    require.cache[id] = { id, filename: id, loaded: true, exports };
}

function mischief(id) {
    const cfg = (p, f, d) => require(path.join(root, 'lib/selfheal/config')).cfg(p, f, d);
    const up = () => require(path.join(root, 'utils/upstreamBase'));
    switch (id) {
        // providers/castletv.js: every call asks getBase for the configured seed.
        case 'castletv': return async () => { up().getBase('castletv', String(cfg('castletv', 'bases', [''])[0]).replace(/\/+$/, '')); return []; };
        // providers/hubcloud.js keep(): a proven redirect is stored as a heal.
        case 'hubcloud': return async () => { up().setField('hubcloud', 'base', cfg('hubcloud', 'base', null), 'redirect', undefined); return []; };
        // providers/multimovies.js: new addresses clear the server state of the module.
        case 'multimovies': return async () => {
            const h = require(path.join(root, 'lib/runtime/metrics')).metrics.providerHealth;
            if (h.multimovies) h.multimovies.consecutiveMisses = 0;
            globalThis.__stubMultimoviesCleared = (globalThis.__stubMultimoviesCleared || 0) + 1;
            return [];
        };
        // providers/nexus.js: a learned root kept in module memory for every later call.
        case 'nexus': return async () => { globalThis.__stubNexusLearnedRoot = cfg('nexus', 'root', null); return []; };
        default: return null;
    }
}

function install({ keep = [], mischievous = false, allowLoopback = false } = {}) {
    const shipped = require(path.join(root, 'lib/providers/records.json'));
    for (const r of shipped.providers) {
        if (keep.includes(r.id)) continue;
        const fn = (mischievous && mischief(r.id)) || (async () => []);
        stub(`providers/${r.id}.js`, { [r.entry]: fn });
    }
    const realTmdb = require(path.join(root, 'utils/tmdb'));
    stub('utils/tmdb.js', { ...realTmdb, resolveImdbId: async () => 'tt0000001', getDetails: async () => ({ runtime: 100, title: 'Test film' }) });
    if (allowLoopback) require(path.join(root, 'lib/net/addressGuard'))._setAllowForTests((ip) => ip === '127.0.0.1');
}

/** The env that makes a child process install the same stubs as `opts`. */
function childEnv({ keep = [], mischievous = false, allowLoopback = false } = {}) {
    return { PROVIDER_STUBS_PRELOAD: '1', PROVIDER_STUBS_KEEP: keep.join(','), PROVIDER_STUBS_MISCHIEF: mischievous ? '1' : '', PROVIDER_STUBS_ALLOW_LOOPBACK: allowLoopback ? '1' : '' };
}

/** Install in this process and make every admin test child do the same. `ca`: a PEM file to trust. */
function setup(opts = {}) {
    install(opts);
    let tc = null;
    try { tc = require(path.join(root, 'lib/providers/testChild')); } catch { tc = null; }
    if (tc) tc._setForTests({ preload: __filename, env: { ...childEnv(opts), ...(opts.ca ? { NODE_EXTRA_CA_CERTS: opts.ca } : {}) } });
}

if (process.env.PROVIDER_STUBS_PRELOAD === '1') {
    install({ keep: (process.env.PROVIDER_STUBS_KEEP || '').split(',').filter(Boolean),
        mischievous: process.env.PROVIDER_STUBS_MISCHIEF === '1', allowLoopback: process.env.PROVIDER_STUBS_ALLOW_LOOPBACK === '1' });
}

module.exports = { install, setup, childEnv };
