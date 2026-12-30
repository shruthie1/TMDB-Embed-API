'use strict';
// C7 clean-up (2026-12-30): three served config fields no server, web or app 1.2.115+ code uses for streams
// leave the admin page. They stay in the served document, because apps 1.2.112 and older read them.
//   vidout.catalogue   the engine reads the catalogue address in the record's own request
//   hubcloud.budgetMs  the engine takes the time limit from record.limits.budgetMs
//   vidrift.tvPath     the engine reads the episode path in the record's own request
// vidout.base (app DNS warm-up, ResolveConfig.hosts) and vidrift.moviePath (the host heal probes it)
// are still read, so they stay on the admin page.
const test = require('node:test');
const assert = require('node:assert/strict');

const HIDDEN = [['vidout', 'catalogue'], ['hubcloud', 'budgetMs'], ['vidrift', 'tvPath']];
const KEPT = [['vidout', 'base'], ['vidrift', 'moviePath'], ['hubcloud', 'base'], ['vidrift', 'bases']];

test('C7: the unused fields are off the admin page; the used ones stay', () => {
    const cf = require('../lib/providers/configFields');
    for (const [id, key] of HIDDEN) assert.ok(!cf.fieldsOf(id).some((f) => f.key === key), `${id}.${key} is not an admin field`);
    for (const [id, key] of KEPT) assert.ok(cf.fieldsOf(id).some((f) => f.key === key), `${id}.${key} stays an admin field`);
});

test('C7: the hidden fields stay in the served document with their shipped values', () => {
    const doc = require('../routes/resolveConfig')._servedDoc();
    const records = require('../lib/providers/records');
    for (const [id, key] of HIDDEN) {
        const shipped = records.shippedOf(id).config[key];
        assert.notEqual(shipped, undefined, `${id}.${key} is shipped`);
        assert.deepEqual(doc[id][key], shipped, `${id}.${key} is served`);
    }
});

test('C7: a changed value of a hidden field changes no engine request, limit or result', async () => {
    const cfgMod = require('../lib/selfheal/config');
    const records = require('../lib/providers/records');
    const jsonSource = require('../providers/types/json-source');
    const MASTER = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720\nv.m3u8\n';
    const CHANGED = { 'vidout.catalogue': 'https://changed.example/cat', 'hubcloud.budgetMs': 1000, 'vidrift.tvPath': '/changed/{id}/{s}/{e}' };
    const realCfg = cfgMod.shared.cfg;
    const reads = [];
    async function run(changed) {
        cfgMod.shared.cfg = function (p, f, ...rest) {
            const k = `${p}.${f}`;
            if (k in CHANGED) reads.push(k);
            return changed && k in CHANGED ? CHANGED[k] : realCfg.call(this, p, f, ...rest);
        };
        const out = [];
        const log = console.log; const warn = console.warn; console.log = () => {}; console.warn = () => {};
        try {
            for (const [id] of HIDDEN) for (const [tid, type, s, e] of [['579974', 'movie'], ['1399', 'tv', 1, 2]]) {
                const seen = [];
                const read = async (url, o = {}) => {
                    seen.push({ url, headers: o.headers || {}, timeoutMs: o.timeoutMs || null });
                    return /m3u8|master/.test(url) ? { status: 200, text: MASTER, retryAfter: null, url } : { status: 404, text: 'not found', retryAfter: null, url };
                };
                read.fetch = async (url, o = {}) => { seen.push({ fetch: url, headers: o.headers || {} }); return new Response('not found', { status: 404 }); };
                const deps = { read, fetch: read.fetch, imdbOf: async () => 'tt8178634', runtimeMinutes: async () => null, now: () => 1767000000000,
                    cachedTags: () => undefined, probeLater: () => {}, verifyBytes: async () => ({ ok: true }), titleDetails: async () => ({ title: 'RRR', release_date: '2022-03-24' }) };
                let result;
                try { result = await jsonSource.create(records.get(id), { deps }).resolveTitle(tid, type, s, e); } catch (err) { result = { error: err.message }; }
                out.push({ id, type, seen, result });
            }
        } finally { console.log = log; console.warn = warn; cfgMod.shared.cfg = realCfg; }
        return out;
    }
    const before = await run(false);
    const after = await run(true);
    assert.ok(before.every((r) => r.seen.length > 0), 'each run made requests');
    assert.deepEqual(after, before);
    assert.deepEqual(reads, [], 'the engine never asks for these fields');
});
