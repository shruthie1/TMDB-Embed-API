'use strict';
// Wave 3: the decode body hook decrypt.aesCbc, the new opt-in keys and the moved record.
// Keys here are made up for the test; hosts are example hosts.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createCipheriv } = require('crypto');
const { aesCbc } = require('../providers/types/hooks/aesCbc');
const jsonSource = require('../providers/types/json-source');
const records = require('../lib/providers/records.json');
const { publicRecord } = require('../lib/providers/clientDoc');

const KEY = 'k'.repeat(32); const IV = 'v'.repeat(16);
const ctx = (key = KEY, iv = IV) => ({ secretNames: ['key', 'iv'], secret: (n) => (n === 'key' ? key : iv) });
const seal = (obj) => { const c = createCipheriv('aes-256-cbc', Buffer.from(KEY), Buffer.from(IV)); return Buffer.concat([c.update(JSON.stringify(obj)), c.final()]).toString('base64'); };
const errOf = (fn) => { try { fn(); return null; } catch (e) { return e; } };

test('decrypt.aesCbc reads a sealed JSON body; the body alphabet maps @ to +', () => {
    const body = seal({ result: [{ id: 1 }] });
    assert.deepEqual(aesCbc(body, ctx()), { result: [{ id: 1 }] });
    assert.deepEqual(aesCbc(body.replace(/\+/g, '@'), ctx()), { result: [{ id: 1 }] });
});

test('decrypt.aesCbc: an HTML or empty body is not ciphertext; a wrong key is a key error', () => {
    const html = errOf(() => aesCbc('<html>busy</html>', ctx()));
    assert.equal(html.message, 'upstream body is not ciphertext (html, 17 chars)'); assert.equal(html.notCiphertext, true);
    assert.equal(errOf(() => aesCbc('', ctx())).message, 'upstream body is not ciphertext (other, 0 chars)');
    const bad = errOf(() => aesCbc(seal({ a: 1 }), ctx('x'.repeat(32))));
    assert.match(bad.message, /^decrypt to JSON failed: /); assert.equal(bad.keyError, true);
    assert.equal(errOf(() => aesCbc(seal({ a: 1 }), ctx('short'))).keyError, true);
});

const rec = () => JSON.parse(JSON.stringify(records.providers.find((r) => r.id === 'onetouchtv')));
const errorOf = (r) => { try { jsonSource.assertRunnable(r); return null; } catch (e) { return e.message; } };

test('the moved record runs on the engine and keeps its route waits', () => {
    const r = rec();
    assert.equal(r.type, 'json-source');
    assert.equal(errorOf(r), null);
    assert.equal(r.limits.segmentTimeoutMs, 35000);
});

test('new keys refuse bad values', () => {
    const cases = [
        [(s) => { s.find.cacheMs.ms = 10; }, 'source.find.cacheMs'],
        [(s) => { s.find.retry.on = ['teapot']; }, 'source.find.retry.on'],
        [(s) => { s.late.lastGood.on = 'x'; }, 'source.late.lastGood'],
        [(s) => { s.find.titleSearch.match.rule = 'first'; }, 'source.find.titleSearch.match'],
        [(s) => { s.ids.absoluteEpisode = 1; }, 'source.ids.absoluteEpisode'],
        [(s) => { s.heal.fields.front.shape = 'url'; }, 'source.heal.fields.front.shape'],
        [(s) => { s.requests[0].headers.Referer = '{heal.other}/'; }, 'not named in source.heal.fields'],
        [(s) => { s.requests[0].url = '{base}/vod/search?keyword={heal.front}'; }, 'source.requests.0.url'],
        [(s) => { s.secrets.key.bytes = 3; }, 'source.secrets.key.bytes'],
    ];
    for (const [edit, where] of cases) {
        const r = rec(); edit(r.source);
        const msg = errorOf(r);
        assert.ok(msg && msg.includes(where), `${where}: ${msg}`);
    }
});

test('public-secret rule: the served record carries its source; its secrets read served config fields only', () => {
    // Installed apps (1.2.112) skip any served source with secrets (EngineRecords "server only (secrets)").
    const r = rec();
    const served = publicRecord(r);
    assert.ok(served.source && served.source.secrets, 'source and its secret references are served');
    for (const e of Object.values(served.source.secrets)) assert.equal(e.from, 'healField');
    const doc = require('../lib/providers/clientDoc').configDoc();
    for (const e of Object.values(r.source.secrets)) assert.ok(doc[r.id] && e.field in doc[r.id], `${e.field} is already in /api/resolve-config`);
});
