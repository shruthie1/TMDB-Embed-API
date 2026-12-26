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
const hooks = require('../providers/types/jsonSourceHooks');
const S = require('../lib/providers/secretScrub');
const { mp4Head } = require('./fixtures/json-source/scenarios');

const SECRET = 'SUPERSECRETVALUE123';
const BASE = 'https://api.t.example';

const recordOf = (src, extra = {}) => ({ id: 'probe', label: 'Probe', type: 'json-source', state: 'on', source: src, checks: { runtime: false }, hostRoutes: [], ...extra });
// A key given as undefined is left out (a hook record has no requests).
const source = (o = {}) => Object.fromEntries(Object.entries({ engine: 2, accepts: { movie: true, tv: false, id: 'tmdb' }, base: BASE, secrets: { k: 'PROBE_KEY' },
    requests: [{ name: 'get', url: '{base}/f/{tmdb}?k={secret.k}' }], pick: { item: '', titleId: 'id' }, output: 'files', fields: { list: 'files', url: 'url' }, ...o })
    .filter(([, v]) => v !== undefined));
const invalid = (rec) => { try { J.assertRunnable(rec); return null; } catch (e) { return e.message; } };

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
    const r = await captured(() => J.create(recordOf(src, extra), { deps, trial: true }).legacy('579974', 'movie'));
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

// ---- R1 at save: urlBase 'answer' against a request that names a secret ------------

test('R1 save: fields.urlBase answer is refused when the last request url uses a secret', () => {
    const why = invalid(recordOf(source({ requests: [{ name: 'get', url: '{base}/k/{secret.k}/f/{tmdb}' }], fields: { list: 'files', url: 'url', urlBase: 'answer' } })));
    assert.match(String(why), /source\.fields\.urlBase: .*secret/);
    const q = invalid(recordOf(source({ requestUrls: '{base}/f/{tmdb}?k={secret.k}', fields: { list: 'files', url: 'url', urlBase: 'answer' } })));
    assert.match(String(q), /source\.fields\.urlBase: .*secret/);
});

test('R1 save: subtitles.urlBase answer is refused when the find or subtitle request url uses a secret', () => {
    const a = invalid(recordOf(source({ requests: [{ name: 'get', url: '{base}/k/{secret.k}/f/{tmdb}' }],
        subtitles: { list: 'subs', url: ['u'], urlBase: 'answer' } })));
    assert.match(String(a), /source\.subtitles\.urlBase: .*secret/);
    const b = invalid(recordOf(source({ requests: [{ name: 'get', url: '{base}/f/{tmdb}', headers: { 'X-Api-Key': '{secret.k}' } }],
        subtitles: { list: 'subs', url: ['u'], urlBase: 'answer', request: { url: '{base}/subs/{tmdb}?k={secret.k}' } } })));
    assert.match(String(b), /source\.subtitles\.urlBase: .*secret/);
});

test('R1 save: urlBase answer stays allowed when the secret is in a header only', () => {
    assert.equal(invalid(recordOf(source({ requests: [{ name: 'get', url: '{base}/f/{tmdb}', headers: { 'X-Api-Key': '{secret.k}' } }],
        fields: { list: 'files', url: 'url', urlBase: 'answer' }, subtitles: { list: 'subs', url: ['u'], urlBase: 'answer' } }))), null);
});

// ---- R1 at run time: an item that holds a secret is dropped, counted and named -----

const hookFindAt = (name, path) => hooks._registerForTests('find', name, async (ctx) => {
    const a = await ctx.request({ url: `${BASE}${path(ctx.secret('k'))}` });
    return JSON.parse(a.text);
});

test('R1 run: a row whose link resolves against a secret address is dropped; the error says so', async () => {
    const undo = hookFindAt('r1PathFind', (k) => `/k/${k}/f/579974`);
    try {
        const r = await run(source({ requests: undefined, hooks: { find: 'r1PathFind' }, fields: { list: 'files', url: 'url', urlBase: 'answer' } }),
            () => ({ id: '579974', files: [{ url: 'v.mp4' }] }));
        leakFree(r);
        assert.ok(r.error, 'the title failed');
        assert.equal(r.error.code, 'ESECRETROW');
        assert.match(r.error.message, /1 row\(s\) .*held a secret/);
    } finally { undo(); }
});

test('R1 run: one leaking row of two is dropped, the other kept, and the partial error names the drop', async () => {
    const undo = hookFindAt('r1QueryFind', (k) => `/f/579974?k=${k}`);
    try {
        const r = await run(source({ requests: undefined, hooks: { find: 'r1QueryFind' }, fields: { list: 'files', url: 'url', urlBase: 'answer' } }),
            () => ({ id: '579974', files: [{ url: '#t=0' }, { url: 'https://cdn.t.example/clean.mp4' }] }));
        leakFree(r);
        assert.equal(r.error, undefined);
        assert.deepEqual(r.rows.map((x) => x.url), ['https://cdn.t.example/clean.mp4']);
        assert.match(String(r.rows.upstreamError), /1 row\(s\) .*held a secret/);
        assert.equal(r.rows.drops.drops.secret, 1);
    } finally { undo(); }
});

test('R1 run: a subtitle that holds a secret is dropped and the row kept', async () => {
    const undo = hookFindAt('r1SubFind', (k) => `/k/${k}/f/579974`);
    try {
        const r = await run(source({ requests: undefined, hooks: { find: 'r1SubFind' }, subtitles: { list: 'subs', url: ['u'], urlBase: 'answer' } }),
            () => ({ id: '579974', files: [{ url: 'https://cdn.t.example/a.mp4' }], subs: [{ u: 'te.vtt', label: 'Telugu' }, { u: 'https://subs.t.example/hi.vtt', label: 'Hindi' }] }));
        leakFree(r);
        assert.equal(r.rows.length, 1);
        assert.deepEqual(r.rows[0].subtitles.map((x) => x.url), ['https://subs.t.example/hi.vtt']);
        assert.match(String(r.rows.upstreamError), /1 subtitle\(s\) .*held a secret/);
    } finally { undo(); }
});

test('R1 run: a link that holds the secret in an encoded form is dropped', async () => {
    const b64 = Buffer.from(SECRET).toString('base64');
    const r = await run(source({ requests: [{ name: 'get', url: '{base}/f/{tmdb}', headers: { 'X-Api-Key': '{secret.k}' } }] }),
        () => ({ id: '579974', files: [{ url: `https://cdn.t.example/a.mp4?t=${encodeURIComponent(encodeURIComponent(SECRET))}` },
            { url: `https://cdn.t.example/b.mp4?t=${b64}` }, { url: 'https://cdn.t.example/c.mp4' }] }));
    leakFree(r);
    assert.deepEqual(r.rows.map((x) => x.url), ['https://cdn.t.example/c.mp4']);
    assert.match(String(r.rows.upstreamError), /2 row\(s\)/);
});

test('R1 run: a row whose label holds the secret is dropped', async () => {
    const undo = hooks._registerForTests('label', 'r1LeakLabel', async (links, ctx) => links.map((l, i) => ({ audioName: i === 0 ? `Telugu ${ctx.secret('k')}` : 'Hindi', language: i === 0 ? 'Telugu' : 'Hindi' })));
    try {
        const r = await run(source({ requests: [{ name: 'get', url: '{base}/f/{tmdb}', headers: { 'X-Api-Key': '{secret.k}' } }], hooks: { label: 'r1LeakLabel' } }),
            () => ({ id: '579974', files: [{ url: 'https://cdn.t.example/te.mp4' }, { url: 'https://cdn.t.example/hi.mp4' }] }));
        leakFree(r);
        assert.deepEqual(r.rows.map((x) => x.url), ['https://cdn.t.example/hi.mp4']);
    } finally { undo(); }
});

// ---- R2: the whole origin, port included ------------------------------------------

test('R2: a step with a secret header is refused at a listed host on another port', async () => {
    const r = await run(source({ requests: [{ name: 's', url: '{base}/s/{tmdb}', take: { u: 'next' } }, { name: 'g', url: '{v.u}', headers: { 'X-Api-Key': '{secret.k}' } }] }),
        (url) => (url.includes('/s/') ? { next: 'https://api.t.example:8443/g' } : { id: '579974', files: [{ url: 'https://cdn.t.example/v.mp4' }] }));
    assert.equal(r.error && r.error.code, 'ESECRETHOST');
    assert.ok(!r.sent.some((x) => x.url.includes(':8443')), 'nothing sent to port 8443');
    leakFree(r);
});

test('R2: the listed origin with its default port written out still gets the secret', async () => {
    const r = await run(source({ requests: [{ name: 's', url: '{base}/s/{tmdb}', take: { u: 'next' } }, { name: 'g', url: '{v.u}', headers: { 'X-Api-Key': '{secret.k}' } }] }),
        (url) => (url.includes('/s/') ? { next: 'https://api.t.example:443/g' } : { id: '579974', files: [{ url: 'https://cdn.t.example/v.mp4' }] }));
    assert.equal(r.error, undefined);
    assert.equal(r.rows.length, 1);
});

test('R2: a hook ctx.request that carries a secret goes only to a listed origin', async () => {
    for (const next of ['https://evil.example/g', 'https://api.t.example:8443/g']) {
        const undo = hooks._registerForTests('find', 'r2Find', async (ctx) => {
            const a = await ctx.request({ url: `${BASE}/s/1` });
            const b = await ctx.request({ url: JSON.parse(a.text).next, headers: { 'X-Api-Key': ctx.secret('k') } });
            return JSON.parse(b.text);
        });
        try {
            const r = await run(source({ requests: undefined, hooks: { find: 'r2Find' } }),
                (url) => (url.includes('/s/') ? { next } : { id: '579974', files: [{ url: 'https://cdn.t.example/v.mp4' }] }));
            // The hook wrapper reports it as a hook crash; the refusal text is kept.
            assert.match(String(r.error && r.error.message), /a secret is never sent to (evil\.example|api\.t\.example:8443)/, next);
            assert.ok(!r.sent.some((x) => JSON.stringify(x).includes(SECRET)), `no secret sent (${next})`);
        } finally { undo(); }
    }
    const undo = hooks._registerForTests('find', 'r2FindOk', async (ctx) => JSON.parse((await ctx.request({ url: `${BASE}/g`, headers: { 'X-Api-Key': ctx.secret('k') } })).text));
    try {
        const ok = await run(source({ requests: undefined, hooks: { find: 'r2FindOk' } }), () => ({ id: '579974', files: [{ url: 'https://cdn.t.example/v.mp4' }] }));
        assert.equal(ok.error, undefined);
        assert.equal(ok.rows.length, 1);
    } finally { undo(); }
});

// ---- R3: the scrub ----------------------------------------------------------------

test('R3: URL-normalised, double-encoded, JSON-escaped and Basic forms are scrubbed', () => {
    const SEC = "Ab c'd!\u00e9/+=xyz";
    const cases = {
        whatwgQuery: new URL(`https://h/x?k=${encodeURIComponent(SEC)}`).href,
        whatwgRawQuery: new URL(`https://h/x?k=${SEC}`).href,
        whatwgHash: new URL(`https://h/x#${SEC}`).href,
        doubleEncoded: encodeURIComponent(encodeURIComponent(SEC)),
        jsonAsciiEscaped: JSON.stringify(SEC).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`),
        jsonAsciiEscapedUpper: JSON.stringify(SEC).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`),
        jsonSlashEscaped: JSON.stringify(SEC).replace(/\//g, '\\/'),
        basicAuth: `Authorization: Basic ${Buffer.from(`user:${SEC}`).toString('base64')}`,
        basicAuthUrlSafe: Buffer.from(`u:${SEC}`).toString('base64url'),
    };
    for (const [k, t] of Object.entries(cases)) {
        const out = S.scrubText(t, [SEC]);
        assert.ok(out.includes('[secret]'), `${k} not scrubbed: ${t}`);
        assert.ok(S.holdsSecret(t, [SEC]), `${k} not seen by holdsSecret`);
    }
});

test('R3: a secret under 8 characters never scrubs normal text', () => {
    try {
        for (const v of ['a', '00', 'on', 'true', 'abcd', 'Telugu', 'https']) {
            process.env.PROVIDER_SECRET_R3_SHORT = v;
            assert.equal(S.scrubText('tmdbId=1100 rows=2 reason=Telugu 1080p on https://cdn.x/a.m3u8 true'), 'tmdbId=1100 rows=2 reason=Telugu 1080p on https://cdn.x/a.m3u8 true');
            assert.deepEqual(S.scrubDeep({ contentHash: 'ab12cd00ef', languages: ['Telugu'] }), { contentHash: 'ab12cd00ef', languages: ['Telugu'] });
            assert.equal(S.scrubText('x Telugu y', [v]), 'x Telugu y');
        }
    } finally { delete process.env.PROVIDER_SECRET_R3_SHORT; }
});

test('R3: the engine refuses a secret under 8 characters, naming the variable and not the value', async () => {
    const r = await run(source({ requests: [{ name: 'get', url: '{base}/f/{tmdb}?k={secret.k}' }] }), () => ({ id: '579974', files: [{ url: 'https://cdn.t.example/v.mp4' }] }), { secret: 'q7Zx' });
    assert.ok(r.error, 'the title failed');
    assert.equal(r.error.code, 'SHORT_SECRET');
    assert.match(r.error.message, /PROVIDER_SECRET_PROBE_KEY/);
    assert.ok(!r.error.message.includes('q7Zx'), r.error.message);
    assert.equal(r.sent.length, 0, 'no request sent');
});

test('R3: an error is scrubbed only with the secrets of the server that produced it', () => {
    const other = 'OtherServerSecret-991';
    const mine = 'MyOwnServerSecret-123';
    process.env.PROVIDER_SECRET_OTHER_KEY = other;
    process.env.PROVIDER_SECRET_PROBE_KEY = mine;
    try {
        const text = `failed near ${other} and ${mine}`;
        const rec = recordOf(source());
        assert.equal(S.scrubText(text, [], { record: rec }), `failed near ${other} and [secret]`);
        const e = S.scrubError(new Error(text), [], { record: rec });
        assert.equal(e.message, `failed near ${other} and [secret]`);
        assert.equal(S.scrubText(text, [], { record: recordOf({ engine: 2 }) }), text, 'a record with no secrets scrubs nothing');
        // No server named: every known value (the old behaviour, for text with no owner).
        assert.equal(S.scrubText(text), 'failed near [secret] and [secret]');
    } finally {
        delete process.env.PROVIDER_SECRET_OTHER_KEY;
        delete process.env.PROVIDER_SECRET_PROBE_KEY;
    }
});

// ---- R5: a record names only its own secrets --------------------------------------

test('R5: a record may name only secrets that belong to it (REF is ID or starts with ID_)', () => {
    const at = (ref, id = 'probe') => invalid(recordOf(source({ requests: [{ name: 'get', url: '{base}/f/{tmdb}?k={secret.k}' }], secrets: { k: ref } }), { id }));
    assert.equal(at('PROBE_KEY'), null);
    assert.equal(at('PROBE'), null);
    assert.equal(at('PROBE_API_TOKEN'), null);
    for (const ref of ['OTHER_KEY', 'PROBEX_KEY', 'XPROBE_KEY', 'PROB_KEY']) assert.match(String(at(ref)), /source\.secrets\.k: .*PROBE_/, ref);
});

test('R5: the admin test child gets no secret its record does not own', () => {
    const names = require('../lib/providers/testChild')._secretEnvNames;
    assert.deepEqual(names({ id: 'probe', source: { secrets: { a: 'PROBE_KEY', b: 'OTHER_KEY', c: 'PROBE' } } }), ['PROVIDER_SECRET_PROBE_KEY', 'PROVIDER_SECRET_PROBE']);
});
