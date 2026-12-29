'use strict';
// Wave 3: values from the heal store, through the real store (utils/upstreamBase.setField).
//   heal.fields: a request header filled from a healed field ({heal.<field>}), shape-checked.
//   secrets bytes: a healed secret of the wrong length is ignored; the record's own value is used.
// The heal store is a temp file and an in-memory SQLite store. No request leaves the machine.
const fs = require('fs');
const os = require('os');
const path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'w3heal-'));
process.env.UPSTREAM_BASES_FILE = path.join(dir, 'provider-heals.json');
process.env.RESOLVE_CONFIG_FILE = path.join(dir, 'resolve-config.remote.json');
delete process.env.RESOLVE_CONFIG_URL;

const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { createCipheriv } = require('crypto');
const J = require('../providers/types/json-source');
const records = require('../lib/providers/records.json');
const up = require('../utils/upstreamBase');

const rec = () => JSON.parse(JSON.stringify(records.providers.find((r) => r.id === 'onetouchtv')));
const quiet = async (fn) => {
    const keep = { log: console.log, warn: console.warn, error: console.error };
    console.log = console.warn = console.error = () => {};
    try { return await fn(); } finally { Object.assign(console, keep); }
};
// The answer the source gives: JSON sealed with the record's own key (public in records.json).
const sealed = (obj) => {
    const r = rec();
    const c = createCipheriv('aes-256-cbc', Buffer.from(r.config.key), Buffer.from(r.config.iv));
    return Buffer.concat([c.update(JSON.stringify(obj)), c.final()]).toString('base64');
};
async function run() {
    require('../providers/types/jsonSourceSearch')._reset();
    const seen = [];
    const read = async (url, opts = {}) => { seen.push({ url, headers: { ...(opts.headers || {}) } }); return { status: 200, url, text: sealed({ result: [] }) }; };
    const deps = { read, titleInfo: async () => ({ title: 'RRR', year: '2022' }), imdbOf: async () => null, now: () => Date.now() };
    const out = await quiet(() => J.create(rec(), { deps }).resolveTitle('579974', 'movie').then((rows) => ({ rows }), (e) => ({ e })));
    return { ...out, seen };
}

beforeEach(() => {
    const stores = require('../utils/store');
    stores._setStore(stores.openStore(':memory:'));
    for (const n of fs.readdirSync(dir)) fs.rmSync(path.join(dir, n), { recursive: true, force: true });
    up._reset();
    require('../providers/types/jsonSourceSearch')._reset();
});

test('heal.fields: the Referer follows a healed front site', async () => {
    const before = await run();
    assert.equal(before.e, undefined, before.e && before.e.message);
    assert.equal(before.seen[0].headers.Referer, 'https://onetouchtv.xyz/');
    up.setField('onetouchtv', 'front', 'https://front-moved.example/', 'test', null);
    const after = await run();
    assert.equal(after.e, undefined, after.e && after.e.message);
    assert.equal(after.seen[0].headers.Referer, 'https://front-moved.example/');
});

test('heal.fields: a healed front that is not an origin is ignored', async () => {
    up.setField('onetouchtv', 'front', 'not a site', 'test', null);
    const out = await run();
    assert.equal(out.seen[0].headers.Referer, 'https://onetouchtv.xyz/');
});

test('secrets bytes: a healed key or iv of the wrong length is ignored, the built-in one decrypts', async () => {
    up.setField('onetouchtv', 'key', 'a healed key that is far too long for AES', 'test', null);
    up.setField('onetouchtv', 'iv', 'short-iv-value', 'test', null);
    const out = await run();
    assert.equal(out.e, undefined, out.e && out.e.message);
    assert.equal(out.rows.length, 0); assert.equal(out.rows.why, 'no search results');
});

test('secrets bytes: a healed key of the right length is used', async () => {
    up.setField('onetouchtv', 'key', 'x'.repeat(32), 'test', null);
    const out = await run();
    assert.ok(out.e, 'a wrong 32-byte key must fail to decrypt');
    assert.match(out.e.message, /decrypt to JSON failed/);
});

// Wave 3 round 3: a failed TMDB title lookup is an error (old OneTouchTV threw); only a real
// "no such title" answer is not listed.
async function runTitle(titleInfo) {
    require('../providers/types/jsonSourceSearch')._reset();
    const read = async (url) => ({ status: 200, url, text: sealed({ result: [] }) });
    const deps = { read, titleInfo, imdbOf: async () => null, now: () => Date.now() };
    return quiet(() => J.create(rec(), { deps }).resolveTitle('579974', 'movie').then((rows) => ({ rows }), (e) => ({ e })));
}
test('title lookup: a TMDB failure throws its own error', async () => {
    const out = await runTitle(async () => { throw new Error('TMDB request failed 500'); });
    assert.ok(out.e, 'must throw');
    assert.equal(out.e.message, 'TMDB request failed 500');
    assert.equal(out.e.status, undefined);
});
test('title lookup: TMDB answering with no title is not listed', async () => {
    const out = await runTitle(async () => null);
    assert.equal(out.e, undefined);
    assert.equal(out.rows.notListed, true);
    assert.equal(out.rows.why, 'no title');
});

// Review rev-app 4 (R9): one empty HTTP 200 answer is asked again (record find.retry.on 'empty', as the app engine).
async function runEmptyFirst(r) {
    require('../providers/types/jsonSourceSearch')._reset();
    let searches = 0;
    const read = async (url) => {
        if (/\/vod\/search/.test(url) && searches++ === 0) return { status: 200, url, text: '' };
        return { status: 200, url, text: sealed({ result: [] }) };
    };
    const deps = { read, titleInfo: async () => ({ title: 'RRR', year: '2022' }), imdbOf: async () => null, now: () => Date.now() };
    const out = await quiet(() => J.create(r, { deps }).resolveTitle('579974', 'movie').then((rows) => ({ rows }), (e) => ({ e })));
    return { ...out, searches };
}
test('find.retry.on empty: the record asks again after one empty answer; without it the title fails', async () => {
    assert.ok(rec().source.find.retry.on.includes('empty'));
    const on = await runEmptyFirst(rec());
    assert.equal(on.e, undefined, on.e && on.e.message);
    assert.equal(on.rows.why, 'no search results');
    assert.ok(on.searches >= 2, `searches ${on.searches}`);
    const off = rec(); off.source.find.retry.on = off.source.find.retry.on.filter((v) => v !== 'empty');
    const out = await runEmptyFirst(off);
    assert.ok(out.e, 'one empty answer fails the title without the opt-in');
    assert.match(out.e.message, /not ciphertext/);
});
