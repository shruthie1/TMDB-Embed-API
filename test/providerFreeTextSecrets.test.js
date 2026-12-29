'use strict';
// A secret in free text is refused at save (lib/providers/schema.js).
// The User-Agent of a data type, the label, group, notes and every nested
// string of a record can reach a public answer: rows carry the User-Agent,
// /api/resolve-config serves labels. Every token here is made up.
// No request leaves this process: the address check is stubbed.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const schema = require('../lib/providers/schema');
const guard = require('../lib/net/addressGuard');

const saved = guard.saveProblem;
test.before(() => { guard.saveProblem = async () => null; });
test.after(() => { guard.saveProblem = saved; });

// Made-up values, built at run time so no file holds a token-shaped string.
const TOKEN = `Ab3${'x9Q'.repeat(11)}Zz`; // 38 characters
const JWT = `eyJ${'a1B'.repeat(4)}.${'c2D'.repeat(4)}.${'e3F'.repeat(4)}`;

const embed = (source, extra = {}) => ({ id: 'ftsec', label: 'Free Text', type: 'embed-hls',
    source: { base: 'https://site.example', pageUrls: { movie: '{base}/e/{tmdb}' }, hlsPatterns: ['file:\\s*"([^"]+)"'], ...source }, ...extra });
const fields = (v) => (v.ok ? [] : v.errors.map((e) => e.field));

test('a User-Agent of "Bearer <token>" is refused at create', async () => {
    const v = await schema.validateCreate(embed({ userAgent: `Bearer ${TOKEN}` }));
    assert.equal(v.ok, false);
    assert.ok(fields(v).includes('source.userAgent'), JSON.stringify(v.errors));
});

test('a secret inside a User-Agent is refused: alone, after a browser name, as key=value, as a JWT', async () => {
    for (const ua of [TOKEN, `Mozilla/5.0 Bearer ${TOKEN}`, `MyApp/1.0 token=${TOKEN.slice(0, 20)}`, `MyApp/1.0 (api_key: k${TOKEN.slice(0, 12)})`,
        `Mozilla/5.0 ${JWT}`, `MyApp/1.0 ${TOKEN}`]) {
        const v = await schema.validateCreate(embed({ userAgent: ua }));
        assert.ok(fields(v).includes('source.userAgent'), `accepted: ${ua.length} chars`);
    }
});

test('a secret in a User-Agent edit is refused', async () => {
    const record = { ...embed({ userAgent: 'Mozilla/5.0' }), state: 'off', needsProxy: {} };
    const v = await schema.validateChanges(record, { source: { userAgent: `Bearer ${TOKEN}` } });
    assert.ok(fields(v).includes('source.userAgent'), JSON.stringify(v));
});

test('a secret in a label, group, proxy note or limits note is refused', async () => {
    const cases = [
        [{ label: TOKEN }, 'label'],
        [{ group: `G ${TOKEN}` }, 'group'],
        [{ needsProxy: { web: true }, proxyReason: { code: 'referer_required', note: `send Bearer ${TOKEN}` } }, 'proxyReason.note'],
        [{ limits: { budgetMs: 5000, why: `token=${TOKEN.slice(0, 16)}` } }, 'limits.why'],
    ];
    for (const [extra, field] of cases) {
        const v = await schema.validateCreate(embed({ userAgent: 'Mozilla/5.0' }, extra));
        assert.ok(fields(v).includes(field), `${field}: ${JSON.stringify(v.errors)}`);
    }
    const record = { ...embed({ userAgent: 'Mozilla/5.0' }), state: 'off', needsProxy: {} };
    const e = await schema.validateChanges(record, { label: `L ${JWT}`.slice(0, 40) });
    assert.ok(fields(e).includes('label'), JSON.stringify(e));
});

test('a secret in a nested source or header value is refused', async () => {
    const cat = { id: 'ftcat', label: 'Cat', type: 'catalogue-hls',
        source: { catalogue: 'https://cat.example/list', base: 'https://cat.example', userAgent: 'Mozilla/5.0', entryUrls: { movie: '{base}/{tmdb}.json' },
            masterHeaders: { Referer: 'https://cat.example/', 'X-Client': `web Bearer ${TOKEN}` } } };
    const v = await schema.validateCreate(cat);
    assert.ok(fields(v).includes('source.masterHeaders.X-Client'), JSON.stringify(v.errors));
    const sub = embed({ userAgent: 'Mozilla/5.0', subtitles: { pattern: 'sub:"([^"]+)"', languages: { te: `Telugu eyJ${'a1B'.repeat(3)}.${'c2D'.repeat(3)}` } } });
    const s = await schema.validateCreate(sub);
    assert.ok(fields(s).some((f) => f.startsWith('source.subtitles')), JSON.stringify(s.errors));
});

test('real browser and app User-Agents still pass', async () => {
    const agents = [
        'Mozilla/5.0',
        'okhttp/4.9.3',
        'ExoPlayerLib/2.19.1',
        'VLC/3.0.20 LibVLC/3.0.20',
        'Dalvik/2.1.0 (Linux; U; Android 13; Pixel 7 Build/TQ3A.230805.001)',
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15',
        'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
        'Mozilla/5.0 (Linux; Android 9; AFTKA Build/PS7633.3445N; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/130.0.6723.102 Mobile Safari/537.36',
        'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.2903.70',
    ];
    for (const ua of agents) {
        assert.equal(schema.looksSecretText(ua), false, ua);
        const v = await schema.validateCreate(embed({ userAgent: ua }));
        assert.equal(v.ok, true, `${ua}: ${JSON.stringify(v.errors)}`);
    }
});

test('plain notes that name a token or a bearer header still pass', async () => {
    for (const note of ['needs a bearer token from the page', 'the token expires in 6 hours', 'key: the film id', 'Referer bound, session cookie on the page']) {
        assert.equal(schema.looksSecretText(note), false, note);
    }
});

test('every shipped record holds no secret in any string', () => {
    for (const r of require('../lib/providers/records.json').providers) {
        assert.deepEqual(schema.secretFields(r), [], r.id);
    }
});

test('a record saved before this check keeps loading', () => {
    const base = { state: 'off', needsProxy: {} };
    schema.checkStoredRecord({ ...embed({ userAgent: `MyApp/1.0 ${TOKEN}` }), ...base });
    schema.checkStoredRecord({ id: 'ftcat', label: 'Free Text', type: 'catalogue-hls', ...base,
        source: { catalogue: 'https://site.example/list.json', base: 'https://site.example',
            entryUrls: { movie: '{base}/m/{tmdb}', tv: '{base}/t/{tmdb}' }, masterHeaders: { 'X-App': `v1 ${TOKEN}` } } });
});
