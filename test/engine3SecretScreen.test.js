'use strict';
// Engine 2 fix brief Round 3:
// R1 a secret never reaches a public row, subtitle, header or label;
// R2 a secret goes only to an origin (scheme, host, port) the record lists,
//    from a step and from a hook's ctx.request;
// R3 the scrub knows the URL-normalised, double-encoded, JSON-escaped and
//    Basic forms, refuses secrets under 8 characters, and scrubs with the
//    secrets of the server that produced the text only;
// R5 a record names only its own secrets.
// Every read is a stub. No request leaves the machine.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const J = require('../providers/types/json-source');
const { mp4Head } = require('../test/fixtures/json-source/scenarios');

const SECRET = 'SUPERSECRETVALUE123';
const BASE = 'https://api.t.example';

const recordOf = (src, extra = {}) => ({ id: 'probe', label: 'Probe', type: 'json-source', state: 'on', source: src, checks: { runtime: false }, hostRoutes: [], ...extra });
// A key given as undefined is left out (a hook record has no requests).
const source = (o = {}) => Object.fromEntries(Object.entries({ engine: 2, accepts: { movie: true, tv: false, id: 'tmdb' }, base: BASE, secrets: { k: 'PROBE_KEY' },
    requests: [{ name: 'get', url: '{base}/f/{tmdb}?k={secret.k}' }], pick: { item: '', titleId: 'id' }, output: 'files', fields: { list: 'files', url: 'url' }, ...o })
    .filter(([, v]) => v !== undefined));

async function captured(fn) {
    const lines = [];
    const keep = { log: console.log, warn: console.warn, error: console.error };
    console.log = console.warn = console.error = (...a) => lines.push(a.map(String).join(' '));
    try { return { value: await fn(), lines }; } catch (error) { return { error, lines }; } finally { Object.assign(console, keep); }
}

/** Runs a record with a stub reader: { rows, error, lines, sent }. */
async function run(src, answer, { secret = SECRET, extra = {} } = {}) {
    const sent = [];
    const read = async (url, o = {}) => {
        sent.push({ url, headers: o.headers || {}, body: o.body });
        if (o.bytes) return { status: 206, bytes: mp4Head(null), url };
        const a = await answer(url, o);
        return { status: 200, text: typeof a === 'string' ? a : JSON.stringify(a), url };
    };
    const deps = { read, secret: (ref) => (ref === 'PROBE_KEY' ? secret : null), runtimeMinutes: async () => null,
        cachedTags: () => null, probeLater: () => {}, now: () => Date.now(), imdbOf: async () => null };
    const r = await captured(() => J.create(recordOf(src, extra), { deps, trial: true }).resolveTitle('579974', 'movie'));
    return { rows: r.value, error: r.error, lines: r.lines, sent };
}
const forms = (v) => [v, encodeURIComponent(v), Buffer.from(v).toString('base64').replace(/=+$/, '')];
const noSecret = (what, value) => {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    for (const f of forms(SECRET)) assert.ok(!String(text).includes(f), `${what} holds the secret: ${text}`);
};
const leakFree = (r) => {
    noSecret('rows', r.rows || []);
    for (const row of r.rows || []) noSecret('subtitles', row.subtitles || []);
    if (r.error) { noSecret('error', r.error.message); noSecret('stack', r.error.stack || ''); }
    for (const l of r.lines) noSecret('log', l);
};

// REVIEW: the dropped R1 subtitle and all-rows cases, without a point hook (answer data only).
test('R1 secret screen, no hook: a subtitle that holds a secret is dropped and the row kept', async () => {
    const r = await run(source({ requests: [{ name: 'get', url: '{base}/f/{tmdb}', headers: { 'X-Api-Key': '{secret.k}' } }], subtitles: { list: 'subs', url: ['u'] } }),
        () => ({ id: '579974', files: [{ url: 'https://cdn.t.example/a.mp4' }], subs: [{ u: `https://subs.t.example/te.vtt?k=${SECRET}`, label: 'Telugu' }, { u: 'https://subs.t.example/hi.vtt', label: 'Hindi' }] }));
    leakFree(r);
    assert.equal(r.error, undefined);
    assert.equal(r.rows.length, 1);
    assert.deepEqual(r.rows[0].subtitles.map((x) => x.url), ['https://subs.t.example/hi.vtt']);
    assert.match(String(r.rows.upstreamError), /1 subtitle\(s\) .*held a secret/);
});
test('R1 secret screen, no hook: every row holds the secret: the title error says so, no leak', async () => {
    const r = await run(source({ requests: [{ name: 'get', url: '{base}/f/{tmdb}', headers: { 'X-Api-Key': '{secret.k}' } }] }),
        () => ({ id: '579974', files: [{ url: `https://cdn.t.example/a.mp4?k=${SECRET}` }] }));
    leakFree(r);
    assert.ok(r.error, 'an error');
    assert.match(String(r.error.message), /secret/);
});
