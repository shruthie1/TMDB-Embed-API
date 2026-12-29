'use strict';
// The test network block (test/helpers/noNetwork.js, loaded by npm test): no test reaches a real host,
// whichever client it uses, the shared engine's own reads included.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');

require('./helpers/noNetwork');

const blocked = (e) => e && (e.netBlocked === true || (e.cause && e.cause.netBlocked === true) || /test network block/.test(String(e.message)));

test('global fetch to a real host is refused before any byte leaves', async () => {
    await assert.rejects(fetch('https://example.com/'), blocked);
});

test('node-fetch, as the engine reads with it, is refused', async () => {
    const nodeFetch = require('node-fetch');
    await assert.rejects(nodeFetch('https://example.com/'), blocked);
});

test('a DNS question for a real name is refused', async () => {
    await assert.rejects(require('dns').promises.lookup('example.com'), blocked);
});

test('the engine deps.fetch (address guard over global fetch) is refused', async () => {
    const parts = require('../providers/types/jsonSourceParts');
    const deps = parts.defaultDeps ? parts.defaultDeps() : null;
    if (!deps || typeof deps.fetch !== 'function') return;
    await assert.rejects(deps.fetch('https://example.com/', { method: 'GET' }), () => true);
});

test('loopback stays open', async () => {
    const server = http.createServer((req, res) => res.end('ok'));
    await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
    try {
        const r = await fetch(`http://127.0.0.1:${server.address().port}/`);
        assert.strictEqual(await r.text(), 'ok');
    } finally { server.close(); }
});
