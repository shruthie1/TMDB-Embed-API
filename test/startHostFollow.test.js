'use strict';
// heal.startHost on the moved servers: a changed host (remote, cloud, admin, field heal, env, heal store, verify pin)
// is followed as the old server code followed it, a stored redirect move is the next start host when the record
// reads its field, and the apps never receive the key. No request leaves the process.

const test = require('node:test');
const assert = require('node:assert/strict');

const jsonSource = require('../providers/types/json-source');
const B = require('../providers/types/jsonSource3');
const K = require('../providers/types/jsonSourceKeys');
const { builtBlocks } = require('../providers/types/jsonSource3Check');
const records = require('../lib/providers/records');
const { publicRecord } = require('../lib/providers/clientDoc');

const errorOf = (record) => { try { jsonSource.assertRunnable(record); return null; } catch (e) { return e.message; } };
const copy = (id) => JSON.parse(JSON.stringify(records.get(id)));
const OWN = 'https://own.example';
const rec = (startHost, config = {}) => ({ id: 'fxstart', config, source: { base: OWN, ...(startHost ? { heal: { startHost } } : {}) } });

test('startHost: the four records carry it and pass the record check', () => {
    const want = { vidrock: { seedField: 'bases' }, onetouchtv: { seedField: 'bases' },
        hubcloud: { seedField: 'base', hostStore: false }, vidrift: { seedField: 'bases', envFirst: 'VIDRIFT_BASE' } };
    for (const [id, v] of Object.entries(want)) {
        const r = copy(id);
        assert.deepEqual(r.source.heal.startHost, v, id);
        assert.equal(errorOf(r), null, id);
        assert.deepEqual(builtBlocks(r.source, { side: 'server' }).heal.startHost,
            { seedField: v.seedField, hostStore: v.hostStore !== false, envFirst: v.envFirst || null }, id);
    }
});

test('startHost: the record check refuses a bad value', () => {
    for (const [v, want] of [[true, 'source.heal.startHost: an object'], [{ seedField: 'a b' }, 'source.heal.startHost.seedField: a config field name'],
        [{ seed: 'bases' }, 'source.heal.startHost.seed: unknown field'], [{ hostStore: true }, 'source.heal.startHost.hostStore: false or absent'],
        [{ envFirst: 'PROVIDER_SECRET_X' }, 'source.heal.startHost.envFirst: an env variable name ending in _BASE'],
        [{ envFirst: 'lower_BASE' }, 'source.heal.startHost.envFirst: an env variable name ending in _BASE']]) {
        const bad = copy('vidrock'); bad.source.heal.startHost = v;
        assert.ok(String(errorOf(bad)).includes(want), `${JSON.stringify(v)}: ${errorOf(bad)}`);
    }
});

test('startHost: the seed is the config field first https address, a list or one string; else source.base', () => {
    const asked = [];
    const d = (value) => ({ healValue: (id, field, fallback) => { asked.push([id, field, fallback]); if (value instanceof Error) throw value; return value; } });
    assert.equal(B.seedOf(rec({ seedField: 'bases' }), d(['https://remote.example', 'https://two.example']), { seedField: 'bases' }), 'https://remote.example');
    assert.deepEqual(asked[0], ['fxstart', 'bases', [OWN]]);
    // A field the record holds as one string is read with a string fallback (lib/selfheal/config keeps the type).
    assert.equal(B.seedOf(rec({ seedField: 'base' }, { base: OWN }), d('https://moved.example'), { seedField: 'base' }), 'https://moved.example');
    assert.deepEqual(asked[1], ['fxstart', 'base', OWN]);
    for (const v of [[], ['http://plain.example'], ['https://a.example/?q=1'], 'https://u:p@x.example', [7], new Error('read failed')]) {
        assert.equal(B.seedOf(rec({ seedField: 'bases' }), d(v), { seedField: 'bases' }), OWN, JSON.stringify(String(v)));
    }
    assert.equal(B.seedOf(rec(null), d(['https://remote.example']), undefined), OWN);
    assert.deepEqual(B.fieldHosts(rec({ seedField: 'bases' }), d(['https://a.example', 'http://b.example', 'https://c.example']), { seedField: 'bases' }),
        ['https://a.example', 'https://c.example']);
    assert.deepEqual(B.fieldHosts(rec(null), d(['https://a.example']), null), []);
});

test('startHost: the start host reads the heal store over the seed, unless hostStore is false', () => {
    const seen = [];
    const d = { healValue: () => ['https://seed.example/'], baseOf: (id, seed) => { seen.push([id, seed]); return 'https://healed.example/'; } };
    assert.equal(B.runState(rec({ seedField: 'bases' }), { startHost: { seedField: 'bases' } }, d).base, 'https://healed.example');
    assert.deepEqual(seen, [['fxstart', 'https://seed.example/']]);
    assert.equal(B.runState(rec({ seedField: 'bases' }), { startHost: { seedField: 'bases' } }, { ...d, baseOf: () => { throw new Error('store'); } }).base, 'https://seed.example');
    seen.length = 0;
    assert.equal(B.runState(rec({ seedField: 'bases', hostStore: false }), { startHost: { seedField: 'bases', hostStore: false } }, d).base, 'https://seed.example');
    assert.equal(seen.length, 0, 'hostStore false: no heal store read');
    // Without the key: the record base over the heal store only with heal.redirectMove, as before.
    assert.equal(B.runState(rec(null), { healMove: true }, d).base, 'https://healed.example');
    assert.deepEqual(seen, [['fxstart', OWN]]);
    assert.equal(B.runState(rec(null), {}, d).base, OWN);
});

test('startHost envFirst: the env address goes first; unset, not an address or with credentials: none', () => {
    const was = process.env.FX_HOST_BASE;
    try {
        delete process.env.FX_HOST_BASE;
        assert.equal(B.envHost({ envFirst: 'FX_HOST_BASE' }), null);
        for (const [v, want] of [['https://env.example/', 'https://env.example'], ['http://env.example', 'http://env.example'],
            ['ftp://env.example', null], ['https://u:p@env.example', null], ['not a url', null]]) {
            process.env.FX_HOST_BASE = v;
            assert.equal(B.envHost({ envFirst: 'FX_HOST_BASE' }), want, v);
        }
        assert.equal(B.envHost({}), null);
        assert.equal(B.envHost(null), null);
    } finally { if (was === undefined) delete process.env.FX_HOST_BASE; else process.env.FX_HOST_BASE = was; }
});

test('startHost on a host walk: env, start, the config field, then the list, as the old code; a verify pin alone', () => {
    // The order walkHosts builds (jsonSourceFlow.js): walkOrder(pin, env || start, [start, ...fieldHosts, ...list]).
    const order = (pin, env, start, field, list) => K.walkOrder(pin, env || start, [start, ...field, ...list]);
    const list = ['https://embed.one', 'https://embed.two'];
    assert.deepEqual(order(null, 'https://env.x', 'https://healed.x', ['https://cfg.x', 'https://embed.one'], list),
        ['https://env.x', 'https://healed.x', 'https://cfg.x', 'https://embed.one', 'https://embed.two']);
    assert.deepEqual(order('https://pin.x/', null, 'https://healed.x', ['https://cfg.x'], list), ['https://pin.x']);
});

test('startHost: a redirect move kept in the field the record reads is the next start host (hubcloud shape)', () => {
    const fields = {};
    const r = copy('hubcloud');
    const blocks = B.blocksOf(r.source);
    assert.ok(blocks.healMove && blocks.startHost && blocks.startHost.hostStore === false);
    const d = { healValue: (id, field, fallback) => (fields[field] !== undefined ? fields[field] : fallback), baseOf: () => 'https://store.example',
        storeBase: (id, field, value) => { fields[field] = value; return true; } };
    const run = B.runState(r, blocks, d);
    assert.equal(run.base, 'https://hdplay4u.net');
    run.moved = { from: 'https://hdplay4u.net', to: 'https://hdplay4u.org' };
    const rows = [{ url: 'https://hdplay4u.org/a.m3u8' }]; rows.evidence = [{ moved: 'https://hdplay4u.org', id: true }];
    B.keepMove({ rec: r, source: r.source, d, run, tag: '[t]', label: 'hubcloud', title: { tmdbId: '1' } }, rows);
    assert.deepEqual(fields, { base: 'https://hdplay4u.org' });
    assert.equal(B.runState(r, blocks, d).base, 'https://hdplay4u.org');
});

test('startHost never reaches an app: the served vidrift record is the source without it', () => {
    const r = records.get('vidrift');
    assert.ok(r.source.heal && r.source.heal.startHost);
    const pub = publicRecord(r);
    const { heal, ...rest } = JSON.parse(JSON.stringify(r.source));
    assert.deepEqual(Object.keys(heal), ['startHost']);
    assert.deepEqual(pub.source, rest);
    assert.equal(JSON.stringify(pub).includes('startHost'), false);
    const other = JSON.parse(JSON.stringify(r)); other.source.heal = { ...other.source.heal, redirectMove: {} };
    assert.deepEqual(publicRecord(other).source.heal, { redirectMove: {} });
});

test('switch back: a heal verify runs the code that serves (the kept function under PROVIDER_ENGINE_LEGACY)', () => {
    const registry = require('../providers/registry');
    const was = process.env.PROVIDER_ENGINE_LEGACY;
    try {
        for (const [id, fn] of [['vidrock', 'getVidrockStreams'], ['onetouchtv', 'getOnetouchtvStreams'], ['vidrift', 'getVidriftStreams'], ['hubcloud', 'getHubcloudStreams']]) {
            const info = registry.providerInfo(id);
            const module = registry.loadProvider(info.file);
            delete process.env.PROVIDER_ENGINE_LEGACY;
            assert.equal(registry._servingFunction(info, module), module.resolveTitle, id);
            process.env.PROVIDER_ENGINE_LEGACY = id;
            assert.equal(registry._servingFunction(info, module), require(`../providers/legacy/${id}`)[fn], id);
        }
    } finally { if (was === undefined) delete process.env.PROVIDER_ENGINE_LEGACY; else process.env.PROVIDER_ENGINE_LEGACY = was; }
});
