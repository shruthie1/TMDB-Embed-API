'use strict';
// Custom-provider patterns at run time (review 2026-12-26, finding 4).
//
// An admin pattern is checked at save (lib/providers/patternCheck.js), but a
// sample-text check cannot prove a pattern is fast on every page. So every
// pattern of a custom provider runs here: in one worker thread, one call at a
// time, with a hard time limit per call. A call over the limit stops the
// worker (it cannot be interrupted any other way); the call fails and the
// next call starts a fresh worker. Text is cut to a fixed size first.
// Shipped providers keep their direct path.

const path = require('path');
const { Worker } = require('node:worker_threads');

const LIMIT_MS = 250;
const START_MS = 5000;
const TEXT_MAX = 1024 * 1024; // a page
const VALUE_MAX = 8 * 1024;   // a catalogue value or a server name

// Only these modules' pure functions run in the worker.
const MODULES = Object.freeze({
    'embed-hls': path.join(__dirname, '..', '..', 'providers', 'types', 'embed-hls.js'),
    'catalogue-hls': path.join(__dirname, '..', '..', 'providers', 'types', 'catalogue-hls.js'),
    fns: path.join(__dirname, 'patternFns.js'),
});

const WORKER = `
const { parentPort, workerData } = require('node:worker_threads');
const loaded = {};
parentPort.on('message', ({ id, mod, fn, args }) => {
    try {
        const m = loaded[mod] || (loaded[mod] = require(workerData.modules[mod]));
        parentPort.postMessage({ id, value: m[fn](...args) });
    } catch (e) { parentPort.postMessage({ id, error: String(e && e.message || e) }); }
});
`;

let worker = null;
let online = null;
let seq = 0;
const queue = [];
let busy = false;

function spawn() {
    worker = new Worker(WORKER, { eval: true, workerData: { modules: MODULES }, resourceLimits: { maxOldGenerationSizeMb: 128 } });
    worker.unref();
    const w = worker;
    online = new Promise((resolve) => w.once('online', resolve));
    w.on('error', () => { if (worker === w) worker = null; });
    w.on('exit', () => { if (worker === w) worker = null; });
}

function stopWorker() {
    const w = worker;
    worker = null;
    if (w) w.terminate().catch(() => {});
}

function pump() {
    if (busy || !queue.length) return;
    busy = true;
    const job = queue.shift();
    if (!worker) spawn();
    const w = worker;
    const id = ++seq;
    let timer = null;
    const done = (fn) => {
        clearTimeout(timer);
        w.off('message', onMessage); w.off('exit', onExit);
        busy = false;
        fn();
        pump();
    };
    const onMessage = (m) => {
        if (!m || m.id !== id) return;
        done(() => (m.error !== undefined ? job.reject(Object.assign(new Error(m.error), { code: 'PATTERN_ERROR' })) : job.resolve(m.value)));
    };
    const onExit = () => done(() => job.reject(Object.assign(new Error('pattern worker stopped'), { code: 'PATTERN_TIMEOUT' })));
    w.on('message', onMessage);
    w.once('exit', onExit);
    // Start-up is capped apart; the limit counts from when the call is sent.
    timer = setTimeout(() => { stopWorker(); }, START_MS);
    online.then(() => {
        clearTimeout(timer);
        timer = setTimeout(() => {
            w.off('exit', onExit);
            stopWorker();
            done(() => job.reject(Object.assign(new Error(`a provider pattern ran over ${job.limitMs} ms and was stopped`), { code: 'PATTERN_TIMEOUT' })));
        }, job.limitMs);
        w.postMessage({ id, mod: job.mod, fn: job.fn, args: job.args });
    });
}

/** Runs MODULES[mod][fn](...args) in the worker. Rejects with code PATTERN_TIMEOUT past the limit. */
function call(mod, fn, args, { limitMs = LIMIT_MS } = {}) {
    if (!MODULES[mod]) return Promise.reject(new Error(`pattern sandbox: unknown module ${mod}`));
    return new Promise((resolve, reject) => { queue.push({ mod, fn, args, limitMs, resolve, reject }); pump(); });
}

/** Text cut to the fixed size. */
const cut = (s, max = TEXT_MAX) => { const t = String(s == null ? '' : s); return t.length > max ? t.slice(0, max) : t; };

module.exports = { call, cut, LIMIT_MS, TEXT_MAX, VALUE_MAX, _stop: stopWorker };
