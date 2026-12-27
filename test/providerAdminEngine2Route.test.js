'use strict';
// An engine-2 json-source server made through the admin routes only
// (routes/providerAdmin.js on a bare Express app, docs/provider-engine-spec.md section 7):
// two requests (a search that chooses by TMDB id and takes a key, then a POST
// that sends {v.key}), tested on a film, turned on, edited, turned off,
// deleted, and the delete undone. Every upstream read is a stub (`read`,
// `fetchText`, `fetchBytes`); DNS for *.example is a stub. No request leaves.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { openStore } = require('../utils/store');
const records = require('../lib/providers/records');
const { createProviderStore } = require('../lib/providers/store');
const { registerProviderAdminRoutes } = require('../routes/providerAdmin');
const { mp4Head } = require('./fixtures/json-source/scenarios');


const guard = require('../lib/net/addressGuard');
const BASE = 'https://two.example';
const FILE = mp4Head(6000); // the stubbed TMDB runtime is 100 min
const reads = [];

// The upstream: step 1 lists results with a key; step 2 (POST, JSON body) gives files.
async function read(url, opts = {}) {
    reads.push(`${opts.method || 'GET'} ${url}${opts.body ? ` ${typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body)}` : ''}`);
    const u = new URL(url);
    if (opts.bytes) return { status: 206, bytes: FILE, url, retryAfter: null };
    if (u.pathname === '/api/search') {
        return { status: 200, url, retryAfter: null, text: JSON.stringify({ results: [
            { tmdb_id: '111', key: 'wrong-key' }, { tmdb_id: u.searchParams.get('tmdb'), key: 'k579974' }] }) };
    }
    if (u.pathname === '/api/sources' && opts.method === 'POST') {
        const body = typeof opts.body === 'string' ? JSON.parse(opts.body) : opts.body;
        if (!body || body.key !== 'k579974') return { status: 404, url, text: '{}', retryAfter: null };
        return { status: 200, url, retryAfter: null, text: JSON.stringify({ data: { files: [
            { url: `${BASE}/f/tel.mp4`, q: '1080p', lang: 'Telugu' }, { url: `${BASE}/f/hin.mp4`, q: '720p', lang: 'Hindi' }] } }) };
    }
    return { status: 404, url, text: '{}', retryAfter: null };
}
const deps = { read, imdbOf: async () => 'tt8178634', titleInfo: async () => ({ title: 'RRR', year: '2022' }), runtimeMinutes: async () => 100 };

// The admin tester, in this process: the real engine and the real test steps, stubbed reads.
async function tester(record, title) {
    const registry = require('../providers/registry');
    const tagged = require('../lib/media/masterRow');
    return require('../lib/providers/adminTest').runTest(record, title, {
        run: (t) => registry.customResolver(record, { deps, trial: true }).resolveTitle(t.tmdbId, t.type, t.season || null, t.episode || null),
        fetchText: async (url) => ({ status: 200, text: 'not a playlist', url }),
        fetchBytes: async (url) => ({ status: 206, bytes: FILE, url }),
        runtimeMinutes: async () => 100,
        runtimeCheck: tagged.runtimeCheck,
    });
}

let server; let base;
test.before(async () => {
    guard._setLookupForTests((host, opts, cb) => (/\.example$/.test(host)
        ? cb(null, opts && opts.all ? [{ address: '93.184.215.14', family: 4 }] : '93.184.215.14', 4)
        : cb(Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' }))));
    const app = express();
    const router = express.Router();
    registerProviderAdminRoutes(router, {
        providerStore: createProviderStore({ store: openStore(':memory:'), credentials: () => ({}), log: () => {} }),
        tester, health: () => null, heal: () => null, healRestore: () => false,
    });
    app.use('/api/admin', router);
    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { server.close(); guard._setLookupForTests(null); records.setOverlay([]); });

const call = async (method, p, body) => {
    const res = await fetch(`${base}/api/admin${p}`, { method, headers: { 'content-type': 'application/json' }, body: body !== undefined ? JSON.stringify(body) : undefined });
    const text = await res.text();
    return { status: res.status, body: JSON.parse(text), text };
};

const record = {
    id: 'twostep', label: 'Two Step', group: 'Two Step', type: 'json-source',
    source: {
        engine: 2,
        accepts: { movie: true, tv: false, id: 'tmdb' },
        base: BASE,
        requests: [
            { name: 'search', url: { movie: '{base}/api/search?tmdb={tmdb}' }, choose: { list: 'results', where: [{ path: 'tmdb_id', equals: '{tmdb}' }] }, take: { key: 'key' } },
            { name: 'sources', method: 'POST', url: '{base}/api/sources', body: { type: 'json', fields: { key: '{v.key}' } } },
        ],
        pick: { item: 'data' },
        output: 'files',
        fields: { list: 'files', url: 'url', quality: 'q', language: 'lang' },
    },
};

test('an engine-2 two-request server: create, test (film), on, edit, off, delete, undo, through the admin routes', async () => {
    let r = await call('GET', '/providers');
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.jsonSource.engine, 2, 'the admin form opens json-source with engine 2');
    assert.deepEqual(r.body.broken, []);

    r = await call('POST', '/providers', { ...record, revision: 0, reason: 'new server, record only' });
    assert.equal(r.status, 201, r.text);
    assert.equal(r.body.provider.state, 'off');
    assert.equal(r.body.provider.record.schemaVersion, 1);

    // Turning on before a test: refused, and the answer names the film test.
    r = await call('PATCH', '/providers/twostep', { revision: 1, reason: 'on', changes: { state: 'on' } });
    assert.equal(r.status, 409, r.text);
    assert.equal(r.body.error, 'TEST_REQUIRED');
    assert.match(r.body.message, /film test/);
    assert.deepEqual(r.body.missing, ['film'], 'the 409 names the missing part (fix brief G2)');

    r = await call('POST', '/providers/twostep/test', {});
    assert.equal(r.status, 200, r.text);
    const t = r.body.test;
    assert.equal(t.passed, true, JSON.stringify(t.steps));
    assert.equal(t.series, null, 'accepts.tv is false: no series test');
    assert.equal(t.film.proof, 'id');
    assert.equal(t.film.videoBytes, true);
    assert.deepEqual([...t.film.languages].sort(), ['Hindi', 'Telugu']);
    assert.ok(reads.some((l) => l.startsWith('GET https://two.example/api/search?tmdb=579974')), reads.join('\n'));
    assert.ok(reads.some((l) => l.startsWith('POST https://two.example/api/sources') && l.includes('k579974')), reads.join('\n'));

    r = await call('PATCH', '/providers/twostep', { revision: 1, reason: 'tested', changes: { state: 'on' } });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.provider.state, 'on');
    assert.ok(records.isOn('twostep'));

    // A label edit while on needs no new test; a content edit does.
    r = await call('PATCH', '/providers/twostep', { revision: 2, reason: 'rename', changes: { label: 'Two Steps' } });
    assert.equal(r.status, 200, r.text);
    r = await call('PATCH', '/providers/twostep', { revision: 3, reason: 'new list path', changes: { source: { fields: { ...record.source.fields, quality: 'quality' } } } });
    assert.equal(r.status, 409, r.text);
    assert.equal(r.body.error, 'TEST_REQUIRED');

    r = await call('PATCH', '/providers/twostep', { revision: 3, reason: 'off', changes: { state: 'off' } });
    assert.equal(r.status, 200, r.text);
    assert.equal(records.isOn('twostep'), false);

    r = await call('DELETE', '/providers/twostep', { revision: 4, reason: 'gone' });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.provider.deleted, true);
    assert.equal(records.get('twostep'), null);

    r = await call('POST', '/providers/twostep/undo', { revision: 5, reason: 'back' });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.provider.deleted, false);
    assert.equal(r.body.provider.state, 'off');
    assert.equal(r.body.provider.label === undefined ? r.body.provider.record.label : r.body.provider.record.label, 'Two Steps');
    r = await call('GET', '/providers');
    assert.deepEqual(r.body.broken, []);
});
