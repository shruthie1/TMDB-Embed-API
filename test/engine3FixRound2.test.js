'use strict';
// Engine 3 review round 2 (engine3 SPEC 10 R6, R9): a hedge throttle cancels the
// sources already started. R6-a (move proof per source) is the shared case
// fix-R6a-move-proof-per-source in test/fixtures/engine-shared/records3.json.
const test = require('node:test');
const assert = require('node:assert/strict');
const js3 = require('../providers/types/jsonSourceBlocks');

const throttle = () => Object.assign(new Error('X throttled'), { throttleScope: 'provider', status: 429 });
const rowsOf = (url) => Object.assign([{ url }], { proof: 'id' });

test('hedge: a provider throttle from source 1 cancels sources the timer already started', async () => {
    const s = { e3: {}, label: 'X', tag: '[x]', signal: null };
    let aborted = false;
    let lateAsk = false;
    const runs = [
        () => new Promise((_, reject) => setTimeout(() => reject(throttle()), 30)),
        (signal) => new Promise((resolve, reject) => {
            signal.addEventListener('abort', () => { aborted = true; reject(Object.assign(new Error('X source cancelled'), { name: 'AbortError' })); });
            setTimeout(() => { if (!signal.aborted) { lateAsk = true; resolve(rowsOf('https://media.example/late.m3u8')); } }, 200);
        }),
    ];
    const t0 = Date.now();
    await assert.rejects(js3.runSources(s, 'hedge', 5, runs), (e) => e.throttleScope === 'provider');
    assert.equal(aborted, true, 'the started source was cancelled');
    assert.equal(lateAsk, false, 'the cancelled source gave nothing');
    assert.ok(Date.now() - t0 < 150, 'the throttle answer does not wait for the started source');
});

test('hedge: a provider throttle from a later source cancels the sources after it', async () => {
    const s = { e3: {}, label: 'X', tag: '[x]', signal: null };
    let aborted = false;
    const runs = [
        () => new Promise((resolve) => setTimeout(() => resolve(Object.assign([], { notListed: true })), 10)),
        () => new Promise((_, reject) => setTimeout(() => reject(throttle()), 20)),
        (signal) => new Promise((resolve, reject) => {
            signal.addEventListener('abort', () => { aborted = true; reject(Object.assign(new Error('X source cancelled'), { name: 'AbortError' })); });
            setTimeout(() => { if (!signal.aborted) resolve(rowsOf('https://media.example/c.m3u8')); }, 200);
        }),
    ];
    await assert.rejects(js3.runSources(s, 'hedge', 1000, runs), (e) => e.throttleScope === 'provider');
    assert.equal(aborted, true);
});
