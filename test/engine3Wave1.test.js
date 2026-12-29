'use strict';
// Wave 1 (2026-12-27): server-side keys with no shared case (K7 error fields, K8, K9, K10),
// the switch back for the four moved servers, and the moved records themselves.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const jsonSource = require('../providers/types/json-source');
const P = require('../providers/types/jsonSourceParts');
const records = require('../lib/providers/records');
const quiet = async (fn) => { const log = console.log; console.log = () => {}; try { return await fn(); } finally { console.log = log; } };

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);

// ---- K7: the host 429 error carries status, retryAfter and host, never throttleScope ----
test('K7: master 1 host 429, master 2 on that host asks nothing, master 3 404: the host 429 is thrown', async () => {
    const seen = [];
    const answers = {
        'https://api.example/m/9040': { status: 200, text: JSON.stringify({ data: { id: '9040', masters: [
            { url: 'https://h1.example.com/a/1.m3u8' }, { url: 'https://h1.example.com/a/2.m3u8' }, { url: 'https://h2.example.com/a/3.m3u8' }] } }) },
        'https://h1.example.com/a/1.m3u8': { status: 429, text: '', retryAfter: '30' },
        'https://h2.example.com/a/3.m3u8': { status: 404, text: '' },
    };
    const deps = { read: async (url) => { seen.push(url); const a = answers[url]; if (!a) throw new Error(`unexpected ${url}`); return { url, retryAfter: null, ...a }; },
        imdbOf: async () => null, runtimeMinutes: async () => null, now: () => 1798250000000, cachedTags: () => undefined, probeLater: () => {} };
    const rec = { id: 'fx3-h4', label: 'Fx3H4', type: 'json-source', state: 'on', checks: { runtime: false }, hostRoutes: [],
        source: { engine: 3, accepts: { movie: true, tv: false, id: 'tmdb' }, base: 'https://api.example', playbackHeaders: {}, requestUrls: { movie: '{base}/m/{tmdb}' },
            pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'masters', url: 'url' },
            hosts: { relays: { list: ['https://h1.example.com'] } }, sources: { mode: 'inTurn' } } };
    require('../providers/types/jsonSource3')._reset();
    const err = await quiet(() => jsonSource.create(rec, { deps, trial: true }).resolveTitle('9040', 'movie').then(() => null, (e) => e));
    assert.ok(err, 'throws');
    assert.equal(err.status, 429);
    assert.equal(err.retryAfter, 30);
    assert.equal(err.host, 'https://h1.example.com');
    assert.equal(err.throttleScope, undefined);
    assert.deepEqual(seen, ['https://api.example/m/9040', 'https://h1.example.com/a/1.m3u8', 'https://h2.example.com/a/3.m3u8']);
});

// ---- K8: secrets object form { from: 'healField', field, index, env } ----
const hcRec = (config) => ({ id: 'fx3-sk', config, source: {} });
test('K8: a heal field value at its index, else the env secret, else missing', () => {
    const entry = (index) => ({ from: 'healField', field: 'sealSecrets', index, env: 'FX3_SK_SEAL' });
    const healed = { healValue: (id, field, fb) => (field === 'sealSecrets' ? [A, B] : fb), secret: (ref) => (ref === 'FX3_SK_SEAL' ? 'e'.repeat(64) : undefined) };
    assert.equal(P.secretValue(hcRec({}), entry(1), healed), B);
    const none = { healValue: (id, field, fb) => fb, secret: (ref) => (ref === 'FX3_SK_SEAL' ? 'e'.repeat(64) : undefined) };
    assert.equal(P.secretValue(hcRec({}), entry(0), none), 'e'.repeat(64));
    assert.equal(P.secretValue(hcRec({}), { from: 'healField', field: 'sealSecrets', index: 3 }, { healValue: (id, f, fb) => fb, secret: () => undefined }), null);
    // A string config value counts at index 0 only.
    assert.equal(P.secretValue(hcRec({ seal: A }), { from: 'healField', field: 'seal', index: 0 }, { healValue: (id, f, fb) => fb, secret: () => undefined }), A);
    assert.equal(P.secretValue(hcRec({ seal: A }), { from: 'healField', field: 'seal', index: 1 }, { healValue: (id, f, fb) => fb, secret: () => undefined }), null);
});

test('K8: a heal value is a secret value, so the scrub masks it', () => {
    const { scrubError } = require('../lib/providers/secretScrub');
    const rec = { id: 'fx3-sk', config: { sealSecrets: [A] }, source: { secrets: { seal: { from: 'healField', field: 'sealSecrets', index: 0 } } } };
    const values = P.secretValuesOf(rec, { healValue: (id, f, fb) => fb, secret: () => undefined });
    assert.deepEqual(values, [A]);
    const e = scrubError(new Error(`decode failed with ${A}`), values, { record: rec });
    assert.ok(!e.message.includes(A), e.message);
});

test('K8: shape errors name the key', () => {
    const errs = (secrets) => { try { jsonSource.assertRunnable({ ...records.get('hubcloud'), source: { ...records.get('hubcloud').source, secrets } }); return ''; } catch (e) { return e.message; } };
    assert.match(errs({ seal0: { from: 'env', field: 'sealSecrets', index: 0 } }), /source\.secrets\.seal0\.from: only 'healField'/);
    assert.match(errs({ seal0: { from: 'healField', field: 'seal-secrets', index: 0 } }), /source\.secrets\.seal0\.field: a config field name/);
    assert.match(errs({ seal0: { from: 'healField', field: 'sealSecrets', index: 8 } }), /source\.secrets\.seal0\.index: 0 to 7/);
    assert.match(errs({ seal0: { from: 'healField', field: 'sealSecrets', index: 0, env: 'OTHER_SEAL' } }), /source\.secrets\.seal0\.env/);
});

// ---- K9: resolveOn both with secrets is valid; device only is refused; apps never get the source ----
test('K9: secrets run on resolveOn both, never on device only, and the app list carries no source', () => {
    const hc = records.get('hubcloud');
    assert.equal(hc.resolveOn, 'both');
    assert.doesNotThrow(() => jsonSource.assertRunnable(hc));
    assert.throws(() => jsonSource.assertRunnable({ ...hc, resolveOn: 'device' }), /a record with secrets cannot run on the device only \(resolveOn device\)/);
    // Public-secret rule: every hubcloud secret reads sealSecrets, already in /api/resolve-config, so the
    // source is served; installed apps (1.2.112) still skip it ("server only (secrets)").
    const pub = require('../lib/providers/clientDoc').providerList().find((p) => p.id === 'hubcloud');
    assert.equal(pub.type, 'json-source');
    // Served without the server's env names (rev-app recheck 1); the server record keeps them.
    const noEnv = Object.fromEntries(Object.entries(hc.source.secrets).map(([n, { env, ...e }]) => [n, e]));
    assert.deepEqual(pub.source.secrets, noEnv);
    assert.equal(hc.source.secrets.seal0.env, 'HUBCLOUD_SEAL');
    const env = { ...hc, source: { ...hc.source, secrets: { seal0: 'HUBCLOUD_SEAL' } } };
    assert.equal(require('../lib/providers/clientDoc').publicRecord(env).source, undefined, 'an env-only secret stays server only');
});

test('the hubcloud record tries every value the heal list can hold (8, the list cap)', () => {
    const src = records.get('hubcloud').source;
    assert.equal(Object.keys(src.secrets).length, 8);
    assert.deepEqual(Object.values(src.secrets).map((s) => s.index), [0, 1, 2, 3, 4, 5, 6, 7]);
    assert.deepEqual(src.decode.secrets, Object.keys(src.secrets));
});

// ---- K10: record heal.servedFields gives the served config the old hubcloud branch gave ----
function oldServed(heals, out) {
    // The removed branch (lib/selfheal/config.js before wave 1), kept here as the reference.
    const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
    const HEX64 = /^[a-f0-9]{64}$/i;
    const f = (k) => heals.hubcloud && heals.hubcloud.fields && heals.hubcloud.fields[k];
    const moved = f('base');
    if (moved && typeof moved.value === 'string' && require('../lib/mmhub/publishedSources').publicBase(moved.value) === moved.value) {
        out.hubcloud = isObj(out.hubcloud) ? out.hubcloud : {};
        out.hubcloud.base = moved.value;
    }
    const h = f('sealSecrets');
    const healed = h && Array.isArray(h.value) ? h.value.filter((x) => typeof x === 'string' && HEX64.test(x)).map((x) => x.toLowerCase()) : [];
    if (healed.length) {
        out.hubcloud = isObj(out.hubcloud) ? out.hubcloud : {};
        const served = Array.isArray(out.hubcloud.sealSecrets) ? out.hubcloud.sealSecrets.filter((x) => typeof x === 'string' && HEX64.test(x)).map((x) => x.toLowerCase()) : [];
        out.hubcloud.sealSecrets = [...new Set([...healed, ...served])].slice(0, 8);
    }
    return out;
}
test('K10: heal.servedFields serves byte-for-byte what the hubcloud branch served', () => {
    const { createConfig } = require('../lib/selfheal/config');
    const builtin = { version: 1, ttlSec: 21600, hubcloud: { base: 'https://hdplay4u.net', sealSecrets: [B] } };
    const many = Array.from({ length: 10 }, (_, i) => i.toString(16).repeat(64));
    const inputs = [
        {},
        { hubcloud: { fields: { base: { value: 'https://example.net', over: null }, sealSecrets: { value: [A.toUpperCase(), B], over: null } } } },
        { hubcloud: { fields: { base: { value: 'https://example.net/x', over: null }, sealSecrets: { value: ['bad'], over: null } } } },
        { hubcloud: { fields: { sealSecrets: { value: ['nothex', 42, ...many], over: null }, bases: { value: ['https://evil.test'], over: null } } } },
    ];
    for (const heals of inputs) {
        const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'w1sf-')), 'resolve-config.remote.json');
        const c = createConfig({ builtin, url: null, fetch: async () => { throw new Error('no fetch'); }, file });
        c.setHeals(heals);
        const want = oldServed(heals, JSON.parse(JSON.stringify(builtin)));
        assert.equal(JSON.stringify(c.snapshot().hubcloud), JSON.stringify(want.hubcloud), JSON.stringify(heals));
    }
});

test('K10: heal.servedFields shape errors', () => {
    const { servedFieldsError } = require('../lib/selfheal/config');
    assert.equal(servedFieldsError(records.get('hubcloud').heal.servedFields), null);
    assert.match(servedFieldsError([]), /1 to 4 entries/);
    assert.match(servedFieldsError([{ field: 'base', shape: 'url' }]), /shape: one of 'origin', 'hex64List'/);
    assert.match(servedFieldsError([{ field: 'base', shape: 'origin', max: 2 }]), /max: 1 to 8, only with hex64List/);
    assert.match(servedFieldsError([{ field: 'sealSecrets', shape: 'hex64List', max: 9 }]), /max: 1 to 8/);
});

// ---- the moved records ----
test('the four moved records run on engine 3, keep their config block, and keep their own length rule', () => {
    const rule = require('../lib/media/masterRow').lengthRuleOf;
    const want = { silverline: 'oneLevel', atlantic: 'oneLevel', vidout: 'oneLevel', hubcloud: 'oneLevel' };
    for (const [id, r] of Object.entries(want)) {
        const rec = records.get(id);
        assert.equal(rec.type, 'json-source', id);
        assert.equal(rec.source.engine, 3, id);
        assert.ok(rec.config && rec.config.enabled === true, `${id} keeps config for installed apps`);
        assert.equal(rule(rec), r, id);
        assert.doesNotThrow(() => jsonSource.assertRunnable(rec), id);
    }
});

test('silverline and atlantic: the engine 3 source is the engine 1 source plus the two wave 1 keys', () => {
    for (const id of ['silverline', 'atlantic']) {
        const { engine, pageProof, lengthProof, ...rest } = records.get(id).source;
        const { engine: e1, ...old } = require(`../providers/legacy/${id}.source.json`);
        assert.equal(engine, 3); assert.equal(e1, 1);
        assert.deepEqual(pageProof, { idInAddress: {} });
        assert.deepEqual(lengthProof, { rule: 'oneLevel' });
        assert.deepEqual(rest, old, id);
    }
});

// ---- switch back ----
const registry = require('../providers/registry');
const TITLE = { tmdbId: '579974', type: 'movie', season: null, episode: null };
async function withEnv(v, fn) {
    const old = process.env.PROVIDER_ENGINE_LEGACY;
    if (v == null) delete process.env.PROVIDER_ENGINE_LEGACY; else process.env.PROVIDER_ENGINE_LEGACY = v;
    try { return await fn(); } finally { if (old === undefined) delete process.env.PROVIDER_ENGINE_LEGACY; else process.env.PROVIDER_ENGINE_LEGACY = old; }
}
for (const [id, fn] of [['silverline', 'resolveTitle'], ['atlantic', 'resolveTitle'], ['hubcloud', 'getHubcloudStreams'], ['vidout', 'getVidoutStreams']]) {
    test(`switch back ${id}: the env switch runs the kept file (${fn}); unset runs the engine`, async () => {
        const info = registry.providerInfo(id);
        assert.ok(String(info.file).startsWith('custom:'), info.file);
        const kept = require(`../providers/legacy/${id}.js`);
        const real = kept[fn];
        const legacyRows = Object.assign([], { from: 'legacy' });
        const engineRows = [{ url: 'https://media.example/e.m3u8', provider: id }];
        kept[fn] = async () => legacyRows;
        const module = { resolveTitle: async () => engineRows, resolve: async () => ({ status: 'ok', streams: engineRows, notListed: false }) };
        try {
            await withEnv(id, async () => assert.equal(await registry.runEngine(info, module, TITLE), legacyRows));
            await withEnv('all', async () => assert.equal(await registry.runEngine(info, module, TITLE), legacyRows));
            await withEnv(null, async () => assert.notEqual(await registry.runEngine(info, module, TITLE), legacyRows));
        } finally { kept[fn] = real; }
    });
}

test('switch back: silverline and atlantic kept files run their engine 1 source', async () => {
    const seen = [];
    const realCustom = registry.customResolver;
    for (const id of ['silverline', 'atlantic']) {
        const file = require.resolve(`../providers/legacy/${id}.js`);
        delete require.cache[file];
        registry.customResolver = (rec) => { seen.push([rec.id, rec.source.engine]); return { resolveTitle: async () => [] }; };
        try { await require(file).resolveTitle('1', 'movie'); } finally { registry.customResolver = realCustom; delete require.cache[file]; }
    }
    assert.deepEqual(seen, [['silverline', 1], ['atlantic', 1]]);
});

test('switch back: a fileless record with no kept file logs one line and runs the engine', async () => {
    const info = registry.providerInfo('silverline');
    const file = path.join(__dirname, '..', 'providers', 'legacy', 'silverline.js');
    // The real file stays in place: other test files read this folder at the same time.
    const realExists = fs.existsSync;
    fs.existsSync = (f) => (f === file ? false : realExists(f));
    const lines = [];
    const warn = console.warn; console.warn = (m) => lines.push(String(m));
    try {
        const rows = [{ url: 'https://media.example/e.m3u8', provider: 'silverline' }];
        const module = { resolveTitle: async () => rows };
        await withEnv('silverline', async () => {
            assert.deepEqual([...await registry.runEngine(info, module, TITLE)].map((r) => r.url), ['https://media.example/e.m3u8']);
            await registry.runEngine(info, module, TITLE);
        });
    } finally { console.warn = warn; fs.existsSync = realExists; }
    assert.deepEqual(lines.filter((l) => /^legacy silverline: no kept file$/.test(l)), ['legacy silverline: no kept file']);
});

// The other switch: a record whose `engine` is 'legacy' (set in the store) runs the kept file too.
test('switch back: a record with engine legacy runs the kept file for all four', async () => {
    const records = require('../lib/providers/records');
    const realGet = records.get;
    for (const [id, fn] of [['silverline', 'resolveTitle'], ['atlantic', 'resolveTitle'], ['hubcloud', 'getHubcloudStreams'], ['vidout', 'getVidoutStreams']]) {
        const info = registry.providerInfo(id);
        const kept = require(`../providers/legacy/${id}.js`);
        const real = kept[fn];
        const legacyRows = Object.assign([], { from: 'legacy' });
        kept[fn] = async () => legacyRows;
        const module = { resolveTitle: async () => [], resolve: async () => ({ status: 'ok', streams: [], notListed: false }) };
        records.get = (name) => { const r = realGet.call(records, name); return name === id ? { ...r, engine: 'legacy' } : r; };
        try {
            await withEnv(null, async () => {
                assert.equal(registry.engineOf(id), 'legacy', id);
                assert.equal(await registry.runEngine(info, module, TITLE), legacyRows, id);
            });
        } finally { kept[fn] = real; records.get = realGet; }
        await withEnv(null, async () => assert.equal(registry.engineOf(id), 'contract', id));
    }
});

// ---- K14 lengthProof.onDevice: described and validated; the server ignores it ----
test('K14: onDevice defaults to true, vidout sets false, a bad value is refused, the server length rule is unchanged', () => {
    const C = require('../providers/types/jsonSource3Check');
    const vid = records.get('vidout').source;
    assert.equal(vid.lengthProof.onDevice, false);
    assert.equal(C.builtBlocks(vid).lengthProof.onDevice, false);
    assert.equal(C.builtBlocks(vid, { side: 'device' }).lengthProof.onDevice, false);
    assert.equal(C.builtBlocks(records.get('silverline').source).lengthProof.onDevice, true);
    const { onDevice, ...rest } = vid.lengthProof;
    assert.equal(onDevice, false);
    // onDevice alone does not count as built, like rule (K2).
    assert.equal(C.anyBuilt({ ...vid, lengthProof: rest }), C.anyBuilt(vid));
    assert.throws(() => jsonSource.assertRunnable({ ...records.get('vidout'), source: { ...vid, lengthProof: { ...rest, onDevice: 'no' } } }),
        /source\.lengthProof\.onDevice: true or false/);
    assert.doesNotThrow(() => jsonSource.assertRunnable({ ...records.get('vidout'), source: { ...vid, lengthProof: { ...rest, onDevice: true } } }));
});

// Wave 1 review fault 6: the vidout switch back runs the code live at 76c71ec
// (providers/vidout.js on its catalogue-hls record), not the 8bff891 copy.
test('fault 6: switch back vidout runs providers/vidout.js on the catalogue-hls record', async () => {
    const live = require('../providers/vidout');
    assert.equal(require('../providers/legacy/vidout.js'), live);
    const info = registry.providerInfo('vidout');
    const real = live._deps.fetchText;
    const asked = [];
    live._deps.fetchText = async (url) => { asked.push(url); return { status: 404, text: '' }; };
    const module = { resolveTitle: async () => [], resolve: async () => ({ status: 'ok', streams: [], notListed: false }) };
    try {
        const rows = await quiet(() => withEnv('vidout', () => registry.runEngine(info, module, TITLE)));
        assert.equal(rows.notListed, true);
    } finally { live._deps.fetchText = real; }
    const folders = require('../providers/legacy/vidout.catalogue.json').source.extraFolders;
    assert.equal(asked.length, 1 + folders.length);
    assert.match(asked[0], /\/hls\/movie\/579974$/);
});

// Wave 1 review fault 3: a slow TMDB runtime never holds back the master read (old engine 1 and
// catalogue-hls read the master first and asked the runtime only for the length check).
for (const perSource of [false, true]) {
    test(`fault 3: the master is read while the TMDB runtime is still pending (perSource ${perSource})`, async () => {
        const seen = [];
        const MASTER = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=1280x720\nv/720.m3u8\n';
        const VARIANT = '#EXTM3U\n#EXT-X-TARGETDURATION:10\n' + '#EXTINF:600,\ns.ts\n'.repeat(18) + '#EXT-X-ENDLIST\n';
        const answers = {
            'https://api.example/m/9041': { status: 200, text: JSON.stringify({ data: { id: '9041', masters: [{ url: 'https://h1.example.com/a/1.m3u8' }] } }) },
            'https://h1.example.com/a/1.m3u8': { status: 200, text: MASTER },
            'https://h1.example.com/a/v/720.m3u8': { status: 200, text: VARIANT },
        };
        let release;
        const runtime = new Promise((r) => { release = r; setTimeout(() => r(180), 300); });
        const deps = { read: async (url) => { seen.push(url); const a = answers[url]; if (!a) throw new Error(`unexpected ${url}`); if (url.endsWith('1.m3u8')) setTimeout(() => release(180), 20); return { url, retryAfter: null, ...a }; },
            imdbOf: async () => null, runtimeMinutes: () => runtime.then((m) => { seen.push('runtime'); return m; }), now: () => 1798250000000, cachedTags: () => undefined, probeLater: () => {} };
        const rec = { id: 'fx3-rt', label: 'Fx3Rt', type: 'json-source', state: 'on', checks: { runtime: true }, hostRoutes: [],
            source: { engine: 3, accepts: { movie: true, tv: false, id: 'tmdb' }, base: 'https://api.example', playbackHeaders: {}, requestUrls: { movie: '{base}/m/{tmdb}' },
                pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'masters', url: 'url' },
                lengthProof: { rule: 'oneLevel', ...(perSource ? { perSource: true } : {}) }, pageProof: { idInAddress: {} } } };
        require('../providers/types/jsonSource3')._reset();
        const rows = await quiet(() => jsonSource.create(rec, { deps, trial: true }).resolveTitle('9041', 'movie'));
        assert.equal(rows.length, 1);
        assert.ok(seen.indexOf('https://h1.example.com/a/1.m3u8') < seen.indexOf('runtime'), seen.join(' '));
    });
}

// Wave 1 review fault 4: an unreadable series catalogue (empty body) is "not listed" there, as the
// old catalogue-hls entryOf read it, so the other folders are still asked (trace vidout-got-s1e2~empty@2).
const VID_CAT = 'https://raw.githubusercontent.com/Watchout2025/api/refs/heads/main';
async function vidoutTv(answers) {
    const seen = [];
    const deps = { read: async (url) => { seen.push(url); const a = answers[url] || { status: 404, text: '' }; return { url, retryAfter: null, ...a }; },
        imdbOf: async () => null, runtimeMinutes: async () => null, now: () => 1798250000000, cachedTags: () => undefined, probeLater: () => {} };
    require('../providers/types/jsonSource3')._reset();
    const out = await quiet(() => jsonSource.create(records.get('vidout'), { deps, trial: true }).resolveTitle('1399', 'tv', 1, 2).then((rows) => ({ rows }), (e) => ({ e })));
    return { ...out, seen };
}
test('fault 4: an empty first catalogue answer for a series reads as not listed; the other folders are asked', async () => {
    const MASTER = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=1280x720\nhttps://cdn.example.com/v/720.m3u8\n';
    const r = await vidoutTv({
        [`${VID_CAT}/hls/tv/1399/S1.json`]: { status: 200, text: '' },
        [`${VID_CAT}/kisskh/tv/1399/S1.json`]: { status: 200, text: JSON.stringify({ 2: 'https://cdn.example.com/m/index.m3u8' }) },
        'https://cdn.example.com/m/index.m3u8': { status: 200, text: MASTER },
    });
    assert.equal(r.e, undefined, r.e && r.e.message);
    assert.ok(r.seen.includes(`${VID_CAT}/orion/tv/1399/S1.json`), r.seen.join(' '));
    assert.equal(r.rows.length, 1);
});
test('fault 4: an empty catalogue answer in every folder is not listed, not a changed answer', async () => {
    const answers = {};
    for (const f of ['hls', 'orion', 'bigbang', 'kisskh']) answers[`${VID_CAT}/${f}/tv/1399/S1.json`] = { status: 200, text: f === 'kisskh' ? '' : '{}' };
    const r = await vidoutTv(answers);
    assert.equal(r.e, undefined, r.e && r.e.message);
    assert.equal(r.rows.length, 0);
    assert.equal(r.rows.notListed, true);
});

// Wave 1 review fault 7: old vidout asked its other folders only after a 404 or no usable link in hls/.
// A wrong film or a step timeout on the first folder ends the title there (traces vidout-rrr~runtime267, ~hang@3).
async function vidoutMovie(answers, { runtime = null, fail = {} } = {}) {
    const seen = [];
    const deps = { read: async (url) => {
        seen.push(url);
        if (fail[url]) throw Object.assign(new Error('The operation was aborted due to timeout'), { name: fail[url] });
        const a = answers[url] || { status: 404, text: '' }; return { url, retryAfter: null, ...a };
    }, imdbOf: async () => null, runtimeMinutes: async () => runtime, now: () => 1798250000000, cachedTags: () => undefined, probeLater: () => {} };
    require('../providers/types/jsonSource3')._reset();
    const out = await quiet(() => jsonSource.create(records.get('vidout'), { deps, trial: true }).resolveTitle('579974', 'movie').then((rows) => ({ rows }), (e) => ({ e })));
    return { ...out, seen };
}
const extrasAsked = (seen) => seen.filter((u) => /\/(orion|bigbang|kisskh)\//.test(u));
test('fault 7: a wrong film from the first folder ends the title; the other folders are not asked', async () => {
    const VARIANT = '#EXTM3U\n#EXT-X-TARGETDURATION:10\n' + '#EXTINF:600,\ns.ts\n'.repeat(18) + '#EXTINF:300,\ns.ts\n#EXT-X-ENDLIST\n';
    const r = await vidoutMovie({
        [`${VID_CAT}/hls/movie/579974`]: { status: 200, text: 'https://cdn.example.com/m/master.m3u8\n' },
        'https://cdn.example.com/m/master.m3u8': { status: 200, text: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=1280x720\nv.m3u8\n' },
        'https://cdn.example.com/m/v.m3u8': { status: 200, text: VARIANT },
    }, { runtime: 267 });
    assert.equal(r.e, undefined, r.e && r.e.message);
    assert.equal(r.rows.length, 0);
    assert.deepEqual(extrasAsked(r.seen), []);
});
test('fault 7: a step timeout on the first folder ends the title with that error; the other folders are not asked', async () => {
    const r = await vidoutMovie({}, { fail: { [`${VID_CAT}/hls/movie/579974`]: 'TimeoutError' } });
    assert.ok(r.e, 'throws');
    assert.deepEqual(extrasAsked(r.seen), []);
});

// Wave 1 review fault 2: the cool-down after a throttle with no Retry-After is the record's
// gate.coolDown.defaultSec (old HubCloud 900 s), and a daily plan limit (Cloudflare 1027) waits to
// 00:00 UTC with gate.coolDown.dailyLimit (old lib/mmhub/upstreamFailure.js quotaError). Both for the
// provider's own origin and for a relay host's 429.
function coolRec(coolDown, extra = {}) {
    return { id: 'fx3-cd2', label: 'Fx3Cd2', type: 'json-source', state: 'on', checks: { runtime: false }, hostRoutes: [],
        source: { engine: 3, accepts: { movie: true, tv: false, id: 'tmdb' }, base: 'https://api.example', playbackHeaders: {}, requestUrls: { movie: '{base}/m/{tmdb}' },
            pick: { item: 'data', titleId: 'id' }, output: 'master', fields: { list: 'masters', url: 'url' }, gate: { coolDown }, ...extra } };
}
async function coolRun(rec, answers, now, id = '9050') {
    const seen = [];
    const deps = { read: async (url) => { seen.push(url); const a = answers[url]; if (!a) throw new Error(`unexpected ${url}`); return { url, retryAfter: null, ...a }; },
        imdbOf: async () => null, runtimeMinutes: async () => null, now: () => now, cachedTags: () => undefined, probeLater: () => {} };
    const out = await quiet(() => jsonSource.create(rec, { deps, trial: true }).resolveTitle(id, 'movie').then((rows) => ({ rows }), (e) => ({ e })));
    return { ...out, seen };
}
const T0 = 1798250000000;
test('fault 2: own-origin 429 with no Retry-After cools down for defaultSec', async () => {
    require('../providers/types/jsonSource3')._reset();
    const rec = coolRec({ defaultSec: 900 });
    const a = await coolRun(rec, { 'https://api.example/m/9050': { status: 429, text: '' } }, T0);
    assert.equal(a.e.status, 429);
    assert.equal(a.e.retryAfter, 900);
    const b = await coolRun(rec, {}, T0 + 600000, '9051');
    assert.match(b.e.message, /upstream cooldown/);
    assert.equal(b.e.retryAfter, 300);
    assert.deepEqual(b.seen, []);
});
test('fault 2: a daily plan limit (1027) cools down until 00:00 UTC', async () => {
    require('../providers/types/jsonSource3')._reset();
    const rec = coolRec({ defaultSec: 900, dailyLimit: true });
    const midnight = Date.UTC(new Date(T0).getUTCFullYear(), new Date(T0).getUTCMonth(), new Date(T0).getUTCDate() + 1);
    const a = await coolRun(rec, { 'https://api.example/m/9050': { status: 429, text: '<html>error code: 1027</html>' } }, T0);
    assert.equal(a.e.retryAfter, Math.ceil((midnight - T0) / 1000));
    const b = await coolRun(rec, {}, midnight - 1000, '9051');
    assert.match(b.e.message, /upstream cooldown/);
});
test('fault 2: a relay host 429 with no Retry-After keeps that host last for defaultSec', async () => {
    require('../providers/types/jsonSource3')._reset();
    const rec = coolRec({ defaultSec: 900 }, { hosts: { relays: { list: ['https://h2.example.com'] } } });
    const page = (id) => ({ status: 200, text: JSON.stringify({ data: { id, masters: [{ url: `https://h1.example.com/a/${id}.m3u8` }] } }) });
    const a = await coolRun(rec, { 'https://api.example/m/9050': page('9050'), 'https://h1.example.com/a/9050.m3u8': { status: 429, text: '' } }, T0);
    assert.equal(a.e.retryAfter, 900);
    const MASTER = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=1280x720\nv.m3u8\n';
    // 600 s later h1 is still marked (old 900 s; the engine default was 60 s): the relay is asked first.
    const b = await coolRun(rec, { 'https://api.example/m/9051': page('9051'), 'https://h2.example.com/a/9051.m3u8': { status: 200, text: MASTER } }, T0 + 600000, '9051');
    assert.equal(b.seen[1], 'https://h2.example.com/a/9051.m3u8', b.seen.join(' '));
    assert.equal(b.rows.length, 1);
});
test('fault 2: hubcloud keeps the old cool-down: 900 s and 00:00 UTC on a daily limit', () => {
    assert.deepEqual(records.get('hubcloud').source.gate.coolDown, { defaultSec: 900, dailyLimit: true, quotaSec: 3600, fromBody: true });
});

// Wave 1 follow-up item 5: with gate.coolDown, a non-daily quota answer waits quotaSec (old
// upstreamFailure quotaError: 3600 s) and a Retry-After HTTP date is read as seconds.
test('follow-up 5: a non-daily quota answer cools down for quotaSec', async () => {
    require('../providers/types/jsonSource3')._reset();
    const rec = coolRec({ defaultSec: 900, dailyLimit: true, quotaSec: 3600 });
    const a = await coolRun(rec, { 'https://api.example/m/9050': { status: 429, text: 'API quota exceeded' } }, T0);
    assert.equal(a.e.retryAfter, 3600);
    require('../providers/types/jsonSource3')._reset();
    const b = await coolRun(rec, { 'https://api.example/m/9050': { status: 429, text: 'slow down' } }, T0);
    assert.equal(b.e.retryAfter, 900);
});
test('follow-up 5: a Retry-After HTTP date is the wait in seconds', async () => {
    require('../providers/types/jsonSource3')._reset();
    const rec = coolRec({ defaultSec: 900 });
    const a = await coolRun(rec, { 'https://api.example/m/9050': { status: 429, text: '', retryAfter: new Date(T0 + 1200000).toUTCString() } }, T0);
    assert.equal(a.e.retryAfter, 1200);
});
test('follow-up 5: hubcloud keeps the old quota wait', () => {
    assert.equal(records.get('hubcloud').source.gate.coolDown.quotaSec, 3600);
});

// Wave 1 follow-up items 1, 2, 6: lengthProof.waitInBudget (K17) and seriesRuntime 'page' (K18),
// old HubCloud: the TMDB runtime is waited for before any master, never past the budget; a length
// check the budget cuts gives no row; a series is checked against the page's runtime.
const LP_MASTER = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=1280x720\nv/720.m3u8\n';
const lpVariant = (sec) => `#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:${sec},\ns.ts\n#EXT-X-ENDLIST\n`;
async function lpRun({ lengthProof, answers, runtime = async () => null, type = 'movie', budgetMs = 400 }) {
    const seen = [];
    const never = new Set(Object.keys(answers).filter((u) => answers[u] === 'hang'));
    const deps = { read: async (url, o = {}) => {
        seen.push(url);
        if (never.has(url)) return new Promise((_, rej) => { if (o.signal) o.signal.addEventListener('abort', () => rej(o.signal.reason), { once: true }); });
        const a = answers[url]; if (!a) throw new Error(`unexpected ${url}`); return { url, retryAfter: null, ...a }; },
    imdbOf: async () => null, runtimeMinutes: () => runtime().then((m) => { seen.push('runtime'); return m; }), now: () => T0, cachedTags: () => undefined, probeLater: () => {} };
    const rec = { id: 'fx3-lp', label: 'Fx3Lp', type: 'json-source', state: 'on', checks: { runtime: true }, hostRoutes: [],
        source: { engine: 3, accepts: { movie: true, tv: true, id: 'tmdb' }, base: 'https://api.example', playbackHeaders: {},
            requestUrls: { movie: '{base}/m/{tmdb}', tv: '{base}/t/{tmdb}/{season}/{episode}' },
            pick: { item: 'data' }, output: 'master', fields: { list: 'masters', url: 'url' },
            lengthProof: { rule: 'oneLevel', perSource: true, pageRuntime: ['runtime_minutes'], ...lengthProof }, pageProof: { idInAddress: {} },
            sources: { mode: 'inTurn' } } };
    require('../providers/types/jsonSource3')._reset();
    const run = jsonSource.create(rec, { deps, trial: true, limits: { budgetMs } });
    const t0 = Date.now();
    const out = await quiet(() => (type === 'movie' ? run.resolveTitle('9070', 'movie') : run.resolveTitle('9071', 'tv', 1, 1)).then((rows) => ({ rows }), (e) => ({ e })));
    return { ...out, seen, ms: Date.now() - t0 };
}
const lpPage = (id, extra = {}) => ({ status: 200, text: JSON.stringify({ data: { masters: [{ url: `https://h1.example.com/a/${id}.m3u8` }], ...extra } }) });
test('follow-up 1: waitInBudget: a hung TMDB runtime ends at the budget with no master read and no row', async () => {
    const answers = { 'https://api.example/m/9070': lpPage('9070'), 'https://h1.example.com/a/9070.m3u8': { status: 200, text: LP_MASTER },
        'https://h1.example.com/a/v/720.m3u8': { status: 200, text: lpVariant(9600) } };
    const r = await lpRun({ lengthProof: { waitInBudget: true }, answers, runtime: () => new Promise(() => {}) });
    assert.ok(r.e, 'an error, no rows');
    assert.ok(!r.seen.includes('https://h1.example.com/a/9070.m3u8'), r.seen.join(' '));
    assert.ok(r.ms < 1500, `ended at ${r.ms} ms`);
});
test('follow-up 2: waitInBudget: a length read the budget cuts gives no row', async () => {
    const answers = { 'https://api.example/m/9070': lpPage('9070'), 'https://h1.example.com/a/9070.m3u8': { status: 200, text: LP_MASTER },
        'https://h1.example.com/a/v/720.m3u8': 'hang' };
    const r = await lpRun({ lengthProof: { waitInBudget: true }, answers, runtime: async () => 160 });
    assert.ok(r.e, `an error, no rows (got ${r.rows && r.rows.length} rows)`);
    const ctl = await lpRun({ lengthProof: {}, answers, runtime: async () => 160 });
    assert.equal(ctl.rows && ctl.rows.length, 1, 'without the key the row is served (silverline, vidout)');
});
test('follow-up 6: seriesRuntime page: a series master shorter than the page runtime is dropped', async () => {
    const answers = { 'https://api.example/t/9071/1/1': lpPage('9071', { runtime_minutes: 47 }), 'https://h1.example.com/a/9071.m3u8': { status: 200, text: LP_MASTER },
        'https://h1.example.com/a/v/720.m3u8': { status: 200, text: lpVariant(600) } };
    const r = await lpRun({ lengthProof: { seriesRuntime: 'page' }, answers, type: 'tv' });
    assert.ok(r.seen.includes('https://h1.example.com/a/v/720.m3u8'), r.seen.join(' '));
    assert.ok(!r.seen.includes('runtime'), 'no TMDB runtime for a series');
    assert.equal((r.rows || []).length, 0);
    const ok = await lpRun({ lengthProof: { seriesRuntime: 'page' }, answers: { ...answers, 'https://h1.example.com/a/v/720.m3u8': { status: 200, text: lpVariant(2800) } }, type: 'tv' });
    assert.equal(ok.rows.length, 1);
    const off = await lpRun({ lengthProof: {}, answers, type: 'tv' });
    assert.equal(off.rows.length, 1);
    assert.ok(!off.seen.includes('https://h1.example.com/a/v/720.m3u8'), 'without the key no length read');
});
test('follow-up 6: hubcloud keeps the old length proof: inside the budget, series by page runtime', () => {
    const lp = records.get('hubcloud').source.lengthProof;
    assert.equal(lp.waitInBudget, true);
    assert.equal(lp.seriesRuntime, 'page');
});
test('follow-up: lengthProof.waitInBudget and seriesRuntime are checked', () => {
    const base = records.get('hubcloud');
    const lp = base.source.lengthProof;
    assert.throws(() => jsonSource.assertRunnable({ ...base, source: { ...base.source, lengthProof: { ...lp, waitInBudget: 'yes' } } }), /lengthProof\.waitInBudget: true or false/);
    assert.throws(() => jsonSource.assertRunnable({ ...base, source: { ...base.source, lengthProof: { ...lp, seriesRuntime: 'tmdb' } } }), /lengthProof\.seriesRuntime: 'page' or absent/);
    const { pageRuntime, ...noPage } = lp;   // eslint-disable-line no-unused-vars
    assert.throws(() => jsonSource.assertRunnable({ ...base, source: { ...base.source, lengthProof: noPage } }), /lengthProof\.seriesRuntime: needs lengthProof\.pageRuntime/);
    assert.throws(() => jsonSource.assertRunnable({ ...base, source: { ...base.source, gate: { coolDown: { quotaSec: 0 } } } }), /gate\.coolDown\.quotaSec: whole seconds 1 to 86400/);
});

// Wave 1 follow-up item 3: pageProof.mismatch 'error' (K19, old HubCloud player.parse): a page for
// another title is an error with the old text, not "not listed" (traces hubcloud-rrr~wrongid@3,
// hubcloud-breakingbad-s1e1~wrongid@5). A series page for another real episode reached at an
// address naming that episode stays not listed (old sentElsewhere).
async function mmRun(pageProof, data, { type = 'movie', finalUrl = null } = {}) {
    const deps = { read: async (url) => ({ url: finalUrl || url, retryAfter: null, status: 200, text: JSON.stringify({ data }) }),
        imdbOf: async () => null, runtimeMinutes: async () => null, now: () => T0, cachedTags: () => undefined, probeLater: () => {} };
    const rec = { id: 'fx3-mm', label: 'Fx3Mm', type: 'json-source', state: 'on', checks: { runtime: false }, hostRoutes: [],
        source: { engine: 3, accepts: { movie: true, tv: true, id: 'tmdb' }, base: 'https://api.example', playbackHeaders: {},
            requestUrls: { movie: '{base}/m/{tmdb}', tv: '{base}/t/{tmdb}/s-{season}/ep-{episode}' },
            pick: { item: 'data' }, output: 'master', fields: { list: 'masters', url: 'url' }, pageProof } };
    require('../providers/types/jsonSource3')._reset();
    const run = jsonSource.create(rec, { deps, trial: true });
    return quiet(() => (type === 'movie' ? run.resolveTitle('9080', 'movie') : run.resolveTitle('9081', 'tv', 1, 2)).then((rows) => ({ rows }), (e) => ({ e })));
}
const MM_PROOF = { idOnPage: { path: 'tmdb_id', required: true, whenPresent: ['movie.tmdb_id'] }, episodeOnPage: { season: 'season', episode: 'episode', kind: 'type_slug', filmKind: 'movie' } };
test('follow-up 3: mismatch error: a page for another film is an error with the old text', async () => {
    const r = await mmRun({ ...MM_PROOF, mismatch: 'error' }, { tmdb_id: '1', masters: [] });
    assert.equal(r.e && r.e.message, 'Fx3Mm title identity mismatch');
    const c = await mmRun({ ...MM_PROOF, mismatch: 'error' }, { tmdb_id: '9080', movie: { tmdb_id: '2' }, masters: [] });
    assert.equal(c.e && c.e.message, 'Fx3Mm contradictory title identity');
    const k = await mmRun({ ...MM_PROOF, mismatch: 'error' }, { tmdb_id: '9080', type_slug: 'series', masters: [] });
    assert.equal(k.e && k.e.message, 'Fx3Mm media type mismatch');
    const off = await mmRun(MM_PROOF, { tmdb_id: '1', masters: [] });
    assert.equal(off.rows && off.rows.notListed, true, 'without the key: not listed');
});
test('follow-up 3: mismatch error: another episode is an error unless the address names it', async () => {
    const e = await mmRun({ ...MM_PROOF, mismatch: 'error' }, { tmdb_id: '9081', season: 1, episode: 3, masters: [] }, { type: 'tv' });
    assert.equal(e.e && e.e.message, 'Fx3Mm episode identity mismatch');
    // Review 2: the address rule has its own key, pageProof.otherEpisodeInPath.
    const n = await mmRun({ ...MM_PROOF, mismatch: 'error', otherEpisodeInPath: 'notListed' }, { tmdb_id: '9081', season: 1, episode: 3, masters: [] }, { type: 'tv', finalUrl: 'https://api.example/t/9081/s-01/ep-03' });
    assert.equal(n.rows && n.rows.notListed, true);
});
test('follow-up 3: hubcloud keeps the old identity errors; mismatch is checked', () => {
    const base = records.get('hubcloud');
    assert.equal(base.source.pageProof.mismatch, 'error');
    assert.throws(() => jsonSource.assertRunnable({ ...base, source: { ...base.source, pageProof: { ...base.source.pageProof, mismatch: 'notListed' } } }), /pageProof\.mismatch: 'error' or absent/);
});
