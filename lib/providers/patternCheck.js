'use strict';
// Slow-pattern check for admin patterns (docs/provider-architecture.md section 9).
// Each pattern runs against hostile text in a worker thread. The worker is
// stopped hard after the time limit, so a catastrophic pattern cannot hold
// the server: it is refused instead.

const { Worker } = require('node:worker_threads');

const LIMIT_MS = 300;

// Runs inside the worker: every pattern against every hostile text.
const WORKER = `
const { parentPort, workerData } = require('node:worker_threads');
const texts = [];
for (const c of ['a', '0', ' ', '<', '"', '/', '-', '.', 'x', '\\\\', '=', 'aa', 'a0', '\\n']) texts.push(c.repeat(Math.ceil(25000 / c.length)) + '\\u0000!');
texts.push('<'.repeat(5000) + 'a'.repeat(5000) + '>'.repeat(5000) + '!');
const out = [];
for (const src of workerData.sources) {
    let re;
    try { re = new RegExp(src, workerData.flags); } catch (e) { out.push({ src, error: e.message }); continue; }
    for (const t of texts) { re.lastIndex = 0; re.test(t); }
    out.push({ src, ok: true });
}
parentPort.postMessage(out);
`;

/**
 * Resolves { slow: [sources], bad: [{src, error}] }. `slow` lists every
 * source when the run passed the limit (the worker cannot say which one hung).
 */
function checkPatterns(sources, { flags = 'i', limitMs = LIMIT_MS } = {}) {
    const list = [...new Set(sources.filter((s) => typeof s === 'string'))];
    if (!list.length) return Promise.resolve({ slow: [], bad: [] });
    return new Promise((resolve) => {
        const worker = new Worker(WORKER, { eval: true, workerData: { sources: list, flags },
            resourceLimits: { maxOldGenerationSizeMb: 64 } });
        let done = false;
        const finish = (v) => { if (done) return; done = true; clearTimeout(timer); worker.terminate().catch(() => {}); resolve(v); };
        // The limit counts from when the worker runs, not from its start-up
        // (a busy machine can take long to start one); start-up is capped apart.
        let timer = setTimeout(() => finish({ slow: list, bad: [] }), 5000);
        worker.once('online', () => { clearTimeout(timer); timer = setTimeout(() => finish({ slow: list, bad: [] }), limitMs); });
        worker.once('message', (out) => finish({ slow: [], bad: out.filter((o) => o.error) }));
        worker.once('error', () => finish({ slow: list, bad: [] }));
        worker.once('exit', () => finish({ slow: list, bad: [] }));
    });
}

module.exports = { checkPatterns, LIMIT_MS };
