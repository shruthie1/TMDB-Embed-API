'use strict';
// Provider fixtures (docs/provider-architecture.md section 11, step 3).
// test/fixtures/providers/ pins what each active provider returned on
// 2026-12-25 (Atlantic and Silverline: test/fixtures/json-source/, 2026-12-26);
// tools/provider-fixtures/compare.js must report every lost row, language,
// subtitle or header, and nothing when the input is the same.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { compareFixtures } = require('../tools/provider-fixtures/compare');
const { createSession } = require('../tools/provider-fixtures/intercept');

const DIR = path.join(__dirname, 'fixtures', 'providers');
const JSON_SOURCE_DIR = path.join(__dirname, 'fixtures', 'json-source');
// The active providers come from the shipped records, so the list cannot go
// stale when a provider is added or deleted.
const SHIPPED = require('../lib/providers/records.json');
const ACTIVE = SHIPPED.providers.map((p) => p.id);
const RETIRED = (SHIPPED.retired || []).map((r) => r.id);
const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.json') && f !== 'index.json' && f !== 'gaps.json');
const load = (f) => JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'));
const all = files.map((f) => ({ f, x: load(f) }));
const clone = (x) => JSON.parse(JSON.stringify(x));
const rowsOf = (x) => [...x.providerResult.rows, ...x.api.rows];

// json-source parity scenarios that replay a recorded answer (test/fixtures/json-source/*-recorded.json).
function recordedJsonSourceProviders() {
    const texts = new Set();
    for (const f of fs.readdirSync(JSON_SOURCE_DIR).filter((n) => n.endsWith('-recorded.json'))) {
        for (const a of JSON.parse(fs.readFileSync(path.join(JSON_SOURCE_DIR, f), 'utf8'))) if (typeof a.text === 'string' && a.text) texts.add(a.text);
    }
    const holdsRecorded = (v) => (typeof v === 'string' ? texts.has(v)
        : v && typeof v === 'object' ? Object.values(v).some(holdsRecorded) : false);
    const { SCENARIOS } = require('./fixtures/json-source/scenarios');
    return new Set(SCENARIOS.filter(holdsRecorded).map((s) => s.provider));
}

test('every active provider has a baseline fixture or a written reason', () => {
    const gaps = JSON.parse(fs.readFileSync(path.join(DIR, 'gaps.json'), 'utf8'));
    const recorded = recordedJsonSourceProviders();
    assert.ok(ACTIVE.length >= 10, `records list ${ACTIVE.length} providers`);
    for (const p of ACTIVE) {
        const has = all.some(({ x }) => x.provider === p) || recorded.has(p);
        assert.ok(has || (gaps[p] && gaps[p].length > 20), `${p}: no fixture and no reason in gaps.json`);
    }
});

test('every fixture names an active or a retired provider', () => {
    for (const { f, x } of all) assert.ok(ACTIVE.includes(x.provider) || RETIRED.includes(x.provider), `${f}: ${x.provider} is not in the records`);
    for (const p of recordedJsonSourceProviders()) assert.ok(ACTIVE.includes(p), `json-source scenario: ${p} is not in the records`);
});

test('fixtures hold no URL, token, key or header value', () => {
    for (const { f } of all) {
        const text = fs.readFileSync(path.join(DIR, f), 'utf8');
        assert.doesNotMatch(text, /https?:\/\//, `${f}: a URL`);
        assert.doesNotMatch(text, /[?&](token|key|sig|signature|expires|policy|api_key)=/i, `${f}: a signed query`);
        assert.doesNotMatch(text, /Mozilla\/5\.0|Bearer |Cookie:/i, `${f}: a header value`);
        for (const r of rowsOf(load(f))) {
            for (const k of ['headersNames', 'proxyHeaderNames']) if (r[k]) assert.ok(r[k].every((n) => /^[A-Za-z0-9-]+$/.test(n)), `${f}: header names only`);
        }
    }
});

test('the same fixture compares with 0 differences', () => {
    for (const { f, x } of all) assert.deepEqual(compareFixtures(x, clone(x)), [], f);
});

function withRow(pred) {
    for (const { f, x } of all) {
        for (const layer of ['api', 'providerResult']) {
            const i = x[layer].rows.findIndex(pred);
            if (i >= 0) return { f, x, layer, i };
        }
    }
    return null;
}

test('one removed language is reported', () => {
    const hit = withRow((r) => Array.isArray(r.languages) && r.languages.length > 0);
    assert.ok(hit, 'a baseline row with languages');
    const y = clone(hit.x);
    const lost = y[hit.layer].rows[hit.i].languages.pop();
    const d = compareFixtures(hit.x, y);
    assert.ok(d.some((e) => e.kind === 'removed' && e.value === lost && /languages$/.test(e.path)), JSON.stringify(d));
});

test('one removed audio track is reported', () => {
    const hit = withRow((r) => Array.isArray(r.audio) && r.audio.length > 1);
    assert.ok(hit, 'a baseline row with 2+ audio tracks');
    const y = clone(hit.x);
    y[hit.layer].rows[hit.i].audio.pop();
    assert.ok(compareFixtures(hit.x, y).some((e) => /audio\[\d+\]$/.test(e.path) && e.kind === 'removed'));
});

test('one removed subtitle is reported', () => {
    const hit = withRow((r) => r.subtitles && r.subtitles.count > 0);
    assert.ok(hit, 'a baseline row with subtitles');
    const y = clone(hit.x);
    const s = y[hit.layer].rows[hit.i].subtitles;
    const lang = Object.keys(s.byLanguage)[0];
    s.count -= 1;
    if (--s.byLanguage[lang] === 0) delete s.byLanguage[lang];
    const d = compareFixtures(hit.x, y);
    assert.ok(d.some((e) => /subtitles\.count$/.test(e.path)), JSON.stringify(d));
    assert.ok(d.some((e) => e.path.includes('subtitles.byLanguage')), JSON.stringify(d));
});

test('one removed header name is reported', () => {
    const key = (r) => ['headersNames', 'proxyHeaderNames'].find((k) => Array.isArray(r[k]) && r[k].length > 0);
    const hit = withRow((r) => Boolean(key(r)));
    assert.ok(hit, 'a baseline row with header names');
    const y = clone(hit.x);
    const row = y[hit.layer].rows[hit.i];
    const lost = row[key(row)].pop();
    assert.ok(compareFixtures(hit.x, y).some((e) => e.kind === 'removed' && e.value === lost));
});

test('one removed row is reported', () => {
    const hit = all.find(({ x }) => x.api.rows.length > 1);
    assert.ok(hit, 'a baseline with 2+ rows');
    const y = clone(hit.x);
    y.api.rows.splice(1, 1);
    y.api.count -= 1;
    const d = compareFixtures(hit.x, y);
    assert.ok(d.some((e) => e.kind === 'row removed'), JSON.stringify(d));
});

test('a lost notListed or upstreamError prop is reported', () => {
    const hit = all.find(({ x }) => Object.keys(x.providerResult.props).length > 0);
    assert.ok(hit, 'a baseline with an array prop');
    const y = clone(hit.x);
    const k = Object.keys(y.providerResult.props)[0];
    delete y.providerResult.props[k];
    assert.ok(compareFixtures(hit.x, y).some((e) => e.path === `providerResult.props.${k}` && e.kind === 'removed'));
});

test('a NetMirror backend (Prime Video) lost from the all-backends case is reported', () => {
    const x = load('netmirror-801688-all.json');
    const i = x.api.rows.findIndex((r) => /Prime/i.test(`${r.title} ${r.serverLabel} ${r.name}`));
    assert.ok(i >= 0, 'Prime Video row in the baseline');
    const y = clone(x);
    y.api.rows.splice(i, 1);
    assert.ok(compareFixtures(x, y).some((e) => e.kind === 'row removed'));
});

test('replay layer: the same recording replays to identical results with no network', async () => {
    const https = require('https');
    const childProcess = require('child_process');
    const util = require('util');
    const work = async () => {
        const a = await (await fetch('https://upstream.invalid/a.json?token=x1')).json();
        const b = await new Promise((resolve, reject) => {
            https.get('https://upstream.invalid/b.txt', (res) => { let t = ''; res.on('data', (c) => { t += c; }); res.on('end', () => resolve(`${res.statusCode}:${t}`)); }).on('error', reject);
        });
        const { stdout } = await util.promisify(childProcess.execFile)('ffprobe', ['-i', 'https://upstream.invalid/v.m3u8']);
        return { a, b, probe: stdout, when: new Date().getUTCFullYear(), r: Math.random() };
    };
    const handler = async ({ kind, url }) => (kind === 'exec' ? { stdout: '{"streams":[{"tags":{"language":"tel"}}]}' }
        : url.includes('a.json') ? { status: 200, headers: { 'content-type': 'application/json' }, body: '{"languages":["Telugu"]}' }
            : { status: 200, body: 'b-body' });
    const rec = createSession({ mode: 'synthetic', handler, startEpochMs: Date.UTC(2026, 11, 25) });
    rec.install();
    let first;
    try { first = await work(); } finally { rec.uninstall(); }
    const cassette = await rec.finish();
    const outs = [];
    for (let i = 0; i < 2; i++) {
        const s = createSession({ mode: 'replay', cassette });
        s.install();
        try { outs.push(await work()); } finally { s.uninstall(); }
        assert.equal(s.stats.misses.length, 0, s.stats.misses.join('\n'));
    }
    assert.deepEqual(outs[0], first);
    assert.deepEqual(outs[1], first);
    assert.equal(first.when, 2026);
});

test('NetMirror test-data run replays twice through the real route with 0 differences', { timeout: 120000 }, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fx-nm-'));
    const tool = path.join(__dirname, '..', 'tools', 'provider-fixtures', 'run-case.js');
    const base = ['--case', 'netmirror:movie:801688', '--dir', dir, '--expect', 'rows'];
    // The recording ran outside node --test; the child must too.
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const run = (extra) => {
        const r = spawnSync(process.execPath, [tool, ...base, ...extra], { encoding: 'utf8', timeout: 100000, env });
        const line = (r.stdout || '').split('\n').find((l) => l.startsWith('{"case"'));
        assert.ok(line, `${r.stdout}\n${r.stderr}`.slice(-2000));
        return JSON.parse(line);
    };
    try {
        run(['--mode', 'synthetic', '--synthetic', path.join(__dirname, '..', 'tools', 'provider-fixtures', 'synthetic', 'netmirror.js'),
            '--env', 'NETMIRROR_BUDGET_CALLS=1000,NETMIRROR_PLATFORM_GAP_MS=1']);
        const r1 = run(['--mode', 'replay', '--out', path.join(dir, 'r1.json')]);
        const r2 = run(['--mode', 'replay', '--out', path.join(dir, 'r2.json')]);
        assert.equal(r1.misses, 0); assert.equal(r2.misses, 0);
        const A = JSON.parse(fs.readFileSync(path.join(dir, 'r1.json'), 'utf8'));
        const B = JSON.parse(fs.readFileSync(path.join(dir, 'r2.json'), 'utf8'));
        assert.deepEqual(compareFixtures(A, B), []);
        assert.deepEqual(compareFixtures(load('netmirror-801688-all.json'), A), []);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
