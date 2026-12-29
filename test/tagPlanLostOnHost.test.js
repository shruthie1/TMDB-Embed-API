'use strict';
// jsonSourceTagPlan.lostOnHost: which records lose a tag or row on a host with no
// child process and no memory between calls (the web host profile).
const test = require('node:test');
const assert = require('node:assert');
const { lostOnHost } = require('../providers/types/jsonSourceTagPlan');
const records = require('../lib/providers/records.json').providers;

const SERVERLESS = { persistentMemory: false, backgroundTimers: false, persistentFilesystem: false, childProcesses: false, longRunningRequests: false };
const VM = { persistentMemory: true, backgroundTimers: true, persistentFilesystem: true, childProcesses: true, longRunningRequests: true };
const rec = (id) => (Array.isArray(records) ? records.find((r) => r.id === id) : { id, ...records[id] });

test('file tags (mp4 or ts, any when) and originalAudio rows lose nothing: read in the call, JS reader without ffprobe', () => {
    for (const id of ['showsst', 'atlantic', 'castletv', 'vidrock']) {
        assert.strictEqual(lostOnHost(rec(id), SERVERLESS), null, id);
        assert.strictEqual(lostOnHost(rec(id), VM), null, id);
    }
});

test('late.lastGood (rows only when the upstream fails) is covered by the VM fallback', () => {
    assert.strictEqual(lostOnHost(rec('onetouchtv'), SERVERLESS), null);
    assert.strictEqual(lostOnHost({ source: { late: { lastGood: { ms: 1000, on: [404] } } } }, SERVERLESS), null);
});

test('rows that arrive after a normal answer (late.lateRows) finish inside the call without memory; other late keys are lost', () => {
    const r = { source: { late: { lateRows: { keepMs: 60000, titlesMax: 50 } } } };
    assert.strictEqual(lostOnHost(r, SERVERLESS), null);
    assert.strictEqual(lostOnHost(r, VM), null);
    assert.strictEqual(lostOnHost(rec('multimovies'), SERVERLESS), null);
    assert.strictEqual(lostOnHost({ source: { late: { lastGood: { ms: 1000, on: [404] }, lateRows: { keepMs: 1 } } } }, SERVERLESS), null);
    // A late key with no in-call finish stays lost without memory, kept on the VM.
    assert.match(lostOnHost({ source: { late: { lateRows: { keepMs: 1 }, madeUp: {} } } }, SERVERLESS), /late\.madeUp/);
    assert.strictEqual(lostOnHost({ source: { late: { madeUp: {} } } }, VM), null);
    assert.strictEqual(lostOnHost({ source: { late: { on: 'device', madeUp: {} } } }, SERVERLESS), null);
});
