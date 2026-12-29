'use strict';
// lib/media/tagHost: tag reads that run after the answer on the VM are waited for in
// the call on a host without background work, within the title's time left.
const test = require('node:test');
const assert = require('node:assert');
const tagHost = require('../lib/media/tagHost');

const later = (ms, value) => new Promise((r) => setTimeout(() => r(value), ms));

test('VM profile (or deps that do not say tagsInCall): nothing waits', async () => {
    const t0 = Date.now();
    assert.strictEqual(await tagHost.awaitInCall({ d: { tagsInCall: () => false } }, later(300)), null);
    assert.strictEqual(await tagHost.awaitInCall({ d: {} }, later(300)), null);
    assert.ok(Date.now() - t0 < 100);
});

test('serverless profile: the read is waited for and its result is in this answer', async () => {
    const row = { languages: [] };
    const work = later(50).then(() => { row.languages = ['Telugu']; return [row]; });
    const s = { d: { tagsInCall: () => true }, startedAt: Date.now(), budgetMs: 15000 };
    const r = await tagHost.awaitInCall(s, work);
    assert.strictEqual(r.done, true);
    assert.deepStrictEqual(row.languages, ['Telugu']);
});

test('the wait never passes the title budget: a read still running leaves the row unknown', async () => {
    const row = { languages: [] };
    const work = later(3000).then(() => { row.languages = ['Telugu']; });
    const s = { d: { tagsInCall: () => true }, startedAt: Date.now() - 1000, budgetMs: 1800 };
    const t0 = Date.now();
    const r = await tagHost.awaitInCall(s, work);
    assert.strictEqual(r.done, false);
    assert.deepStrictEqual(row.languages, []);
    assert.ok(Date.now() - t0 < 600, `${Date.now() - t0}ms`);
});

test('finishInCall and canSpawn follow the profile', () => {
    assert.strictEqual(tagHost.finishInCall({ backgroundTimers: true, persistentMemory: true }), false);
    assert.strictEqual(tagHost.finishInCall({ backgroundTimers: true, persistentMemory: false }), true);
    assert.strictEqual(tagHost.canSpawn({ childProcesses: false }), false);
    const before = tagHost.useCapabilities({ childProcesses: false, backgroundTimers: false, persistentMemory: false });
    try { assert.strictEqual(tagHost.finishInCall(), true); assert.strictEqual(tagHost.canSpawn(), false); } finally { tagHost.useCapabilities(before); }
});
