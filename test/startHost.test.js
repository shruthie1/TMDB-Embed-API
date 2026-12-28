'use strict';
// heal.startHost (engine key, opt-in): a title starts on the host the heal store serves, over the seed the old
// server code used (the first host of a config field). And the switch back: a heal verify runs the code that
// serves (providers/registry.js servingFunction). No request leaves the process.

const test = require('node:test');
const assert = require('node:assert/strict');

const jsonSource = require('../providers/types/json-source');
const B = require('../providers/types/jsonSource3');
const { builtBlocks } = require('../providers/types/jsonSource3Check');
const records = require('../lib/providers/records');

const errorOf = (record) => { try { jsonSource.assertRunnable(record); return null; } catch (e) { return e.message; } };
const castle = () => JSON.parse(JSON.stringify(records.get('castletv')));
const OWN = 'https://own.example';
const rec = (startHost) => ({ id: 'fxstart', source: { base: OWN, ...(startHost ? { heal: { startHost } } : {}) } });

test('startHost: castletv carries { seedField: bases } and the record check refuses a bad value', () => {
    const r = castle();
    assert.equal(errorOf(r), null);
    assert.deepEqual(builtBlocks(r.source, { side: 'server' }).heal.startHost, { seedField: 'bases', hostStore: true, envFirst: null });
    for (const [v, want] of [[true, 'source.heal.startHost: an object { seedField?, hostStore?, envFirst? }'], [{ seedField: 'a b' }, 'source.heal.startHost.seedField: a config field name'],
        [{ seed: 'bases' }, 'source.heal.startHost.seed: unknown field']]) {
        const bad = castle(); bad.source.heal.startHost = v;
        assert.ok(String(errorOf(bad)).includes(want), `${JSON.stringify(v)}: ${errorOf(bad)}`);
    }
    const plain = castle(); plain.source.heal.startHost = {};
    assert.equal(errorOf(plain), null);
    assert.deepEqual(builtBlocks(plain.source, { side: 'server' }).heal.startHost, { seedField: null, hostStore: true, envFirst: null });
});

test('startHost: the seed is the config field first https address, else source.base', () => {
    const asked = [];
    const d = (value) => ({ healValue: (id, field, fallback) => { asked.push([id, field, fallback]); if (value instanceof Error) throw value; return value; } });
    assert.equal(B.seedOf(rec({ seedField: 'bases' }), d(['https://remote.example', 'https://two.example']), { seedField: 'bases' }), 'https://remote.example');
    // A record with no string field reads with a list fallback: lib/selfheal/config skips a string in any layer
    // (type check), as the old castletv cfg('castletv', 'bases', [base])[0] did. Only a stub can hand back a string,
    // and then it is its own first entry (one shared rule, hubcloud shape: test/startHostFollow.test.js).
    assert.deepEqual(asked[0], ['fxstart', 'bases', [OWN]]);
    assert.equal(B.seedOf(rec({ seedField: 'bases' }), d('https://text.example'), { seedField: 'bases' }), 'https://text.example');
    for (const v of [[], ['http://plain.example'], ['https://a.example/?q=1'], [7], new Error('read failed')]) {
        assert.equal(B.seedOf(rec({ seedField: 'bases' }), d(v), { seedField: 'bases' }), OWN, JSON.stringify(String(v)));
    }
    assert.equal(B.seedOf(rec({}), d(['https://remote.example']), { seedField: null }), OWN);
    assert.equal(B.seedOf(rec(null), d(['https://remote.example']), undefined), OWN);
});

test('startHost: a title starts where the heal store says, over that seed; without it the record base', () => {
    const seen = [];
    const d = { healValue: () => ['https://seed.example/'], baseOf: (id, seed) => { seen.push([id, seed]); return 'https://healed.example/'; } };
    const on = B.runState(rec({ seedField: 'bases' }), { startHost: { seedField: 'bases' } }, d);
    assert.equal(on.base, 'https://healed.example');
    assert.deepEqual(seen, [['fxstart', 'https://seed.example/']]);
    const thrown = B.runState(rec({ seedField: 'bases' }), { startHost: { seedField: 'bases' } }, { ...d, baseOf: () => { throw new Error('store'); } });
    assert.equal(thrown.base, 'https://seed.example');
    seen.length = 0;
    const off = B.runState(rec(null), {}, d);
    assert.equal(off.base, OWN);
    assert.equal(seen.length, 0, 'no heal store read without the key');
});

test('switch back: a heal verify runs the code that serves (the kept function under PROVIDER_ENGINE_LEGACY)', () => {
    const registry = require('../providers/registry');
    const info = registry.providerInfo('castletv');
    const module = registry.loadProvider(info.file);
    const kept = require('../providers/legacy/castletv').getCastletvStreams;
    const was = process.env.PROVIDER_ENGINE_LEGACY;
    try {
        delete process.env.PROVIDER_ENGINE_LEGACY;
        assert.equal(registry._servingFunction(info, module), module.resolveTitle);
        process.env.PROVIDER_ENGINE_LEGACY = 'castletv';
        assert.equal(registry._servingFunction(info, module), kept);
        assert.equal(module.UPSTREAM, require('../providers/legacy/castletv').UPSTREAM, 'heal facts come from the kept file');
    } finally { if (was === undefined) delete process.env.PROVIDER_ENGINE_LEGACY; else process.env.PROVIDER_ENGINE_LEGACY = was; }
});
