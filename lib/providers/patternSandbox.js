'use strict';
// Custom-provider patterns at run time (review 2026-12-26, finding 4).
//
// An admin pattern is checked at save (lib/providers/patternCheck.js), but a
// sample-text check cannot prove a pattern is fast on every page. So every
// pattern of a custom provider runs here: in one worker thread, one call at a
// time, with a hard time limit per call and a bounded queue per provider. A call over the limit stops the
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
let busy = false;

// One bad provider must not stall the others (review round 2, 2026-12-26):
// - each key (the provider id) has its own queue; the worker takes one job
//   from each key in turn;
// - at most PER_KEY_MAX jobs wait per key and QUEUE_MAX in all; a call over
//   either is refused at once (PATTERN_BUSY);
// - a job that waits over WAIT_MS is refused (PATTERN_BUSY);
// - a key whose pattern ran over the limit has its waiting jobs refused and
//   new calls refused for COOL_MS (PATTERN_TIMEOUT).
// Every refusal is an error, so the provider fails; it never answers "no
// streams". Still one worker thread.
const PER_KEY_MAX = 4;
const QUEUE_MAX = 32;
const WAIT_MS = 2000;
const COOL_MS = 30 * 1000;
const queues = new Map(); // key -> jobs, in call order; key order is the turn order
const cooling = new Map(); // key -> time its calls are taken again
let waiting = 0;

const fail = (code, message) => Object.assign(new Error(message), { code });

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

function unqueue(job) {
    const q = queues.get(job.key);
    const i = q ? q.indexOf(job) : -1;
    if (i < 0) return false;
    q.splice(i, 1);
    if (!q.length) queues.delete(job.key);
    waiting--;
    clearTimeout(job.waitTimer);
    return true;
}

/** The next job, one key per turn: the key served goes to the back. */
function next() {
    for (const [key, q] of queues) {
        const job = q[0];
        unqueue(job);
        if (queues.has(key)) { const rest = queues.get(key); queues.delete(key); queues.set(key, rest); }
        return job;
    }
    return null;
}

function coolDown(key) {
    cooling.set(key, Date.now() + COOL_MS);
    for (const job of [...(queues.get(key) || [])]) {
        unqueue(job);
        job.reject(fail('PATTERN_TIMEOUT', `provider ${key}: a pattern ran over ${job.limitMs} ms; its patterns are refused for ${COOL_MS / 1000} s`));
    }
}

function pump() {
    if (busy || !waiting) return;
    busy = true;
    const job = next();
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
        done(() => (m.error !== undefined ? job.reject(fail('PATTERN_ERROR', m.error)) : job.resolve(m.value)));
    };
    const onExit = () => done(() => job.reject(fail('PATTERN_TIMEOUT', 'pattern worker stopped')));
    w.on('message', onMessage);
    w.once('exit', onExit);
    // Start-up is capped apart; the limit counts from when the call is sent.
    timer = setTimeout(() => { stopWorker(); }, START_MS);
    online.then(() => {
        clearTimeout(timer);
        timer = setTimeout(() => {
            w.off('exit', onExit);
            stopWorker();
            done(() => {
                if (job.key) coolDown(job.key); // a call with no provider has nothing to cool
                job.reject(fail('PATTERN_TIMEOUT', `a provider pattern ran over ${job.limitMs} ms and was stopped`));
            });
        }, job.limitMs);
        w.postMessage({ id, mod: job.mod, fn: job.fn, args: job.args });
    });
}

/**
 * Runs MODULES[mod][fn](...args) in the worker for provider `key`.
 * Rejects PATTERN_TIMEOUT past the limit or while the key cools down,
 * PATTERN_BUSY when the queue is full or the wait is too long.
 */
function call(mod, fn, args, { limitMs = LIMIT_MS, key = '' } = {}) {
    if (!MODULES[mod]) return Promise.reject(new Error(`pattern sandbox: unknown module ${mod}`));
    key = String(key || '');
    const until = cooling.get(key);
    if (until) {
        if (until > Date.now()) return Promise.reject(fail('PATTERN_TIMEOUT', `provider ${key}: patterns refused for ${Math.ceil((until - Date.now()) / 1000)} s after one ran over the limit`));
        cooling.delete(key);
    }
    const q = queues.get(key) || [];
    if (q.length >= PER_KEY_MAX || waiting >= QUEUE_MAX) {
        return Promise.reject(fail('PATTERN_BUSY', `provider ${key}: pattern queue full (${q.length >= PER_KEY_MAX ? `${PER_KEY_MAX} for this provider` : `${QUEUE_MAX} in all`})`));
    }
    return new Promise((resolve, reject) => {
        const job = { key, mod, fn, args, limitMs, resolve, reject };
        job.waitTimer = setTimeout(() => {
            if (unqueue(job)) reject(fail('PATTERN_BUSY', `provider ${key}: pattern waited over ${WAIT_MS} ms`));
        }, WAIT_MS);
        job.waitTimer.unref?.();
        q.push(job);
        queues.set(key, q);
        waiting++;
        pump();
    });
}

/** Text cut to the fixed size. */
const cut = (s, max = TEXT_MAX) => { const t = String(s == null ? '' : s); return t.length > max ? t.slice(0, max) : t; };

module.exports = { call, cut, LIMIT_MS, TEXT_MAX, VALUE_MAX, PER_KEY_MAX, QUEUE_MAX, WAIT_MS, COOL_MS,
    _stop: stopWorker, _reset: () => { cooling.clear(); } };
