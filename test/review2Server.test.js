'use strict';
// Second server review 2026-12-19 (docs/diagnostics/2026-12-19-review-2-server.md):
// one failing test per finding N1-N5 and the N7 items fixed. No network.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert');

const { openStore, resolveAudioEvidence } = require('../utils/store');
const { parseBatch } = require('../lib/events/schema');
const { createEventIngest } = require('../lib/events/ingest');
const { applyEvidence } = require('../lib/media/mp4AudioProbe');

const NOW = 1766131200000;
const ID = 'cdn.example.net/v/film.mp4';
const batch = (events) => ({ v: 1, app: '1.2.68', dev: 'tv', cfgRev: 'abc', events });
const play = (id, over = {}) => ({ id, at: NOW - 1000, kind: 'play', t: 'movie', tmdb: 579974,
    provider: 'multimovies', identity: ID, ok: true, startupMs: 2100, ...over });
const rig = (over = {}) => {
    const s = openStore(':memory:');
    const ingest = createEventIngest({ store: () => s, now: () => NOW, log: () => {}, timer: false,
        knownProvider: (n) => ['castletv', 'vidrift', 'multimovies', 'vidbolt'].includes(n), ...over });
    return { s, ingest };
};
const send = (ingest, events, ip = '9.9.9.9', opts = {}) => ingest(parseBatch(batch(events), { now: NOW }), { ip, ...opts });
const labels = (tracks, ev) => applyEvidence(tracks, ev).map((t) => t.language);

// ---- N1 ---------------------------------------------------------------------

test('N1: one anonymous play event with heardLangs cannot strip an inherited Telugu label', () => {
    const { s, ingest } = rig();
    s.putAudioEvidence({ mediaIdentity: ID, source: 'provider', lang: 'Telugu' });
    const before = resolveAudioEvidence(s.audioEvidenceFor(ID), 'mp4');
    assert.deepStrictEqual(labels([{ language: null }], before), ['Telugu']);
    send(ingest, [play('evt-n1-00001', { heardLangs: ['Hindi'] })]);
    const after = resolveAudioEvidence(s.audioEvidenceFor(ID), 'mp4');
    assert.deepStrictEqual(labels([{ language: null }], after), ['Telugu']);
    // heardLangs from the open endpoint are never stored as evidence.
    assert.ok(!s.audioEvidenceFor(ID).some((r) => r.lang === 'Hindi'), JSON.stringify(s.audioEvidenceFor(ID)));
});

test('N1: a device langOk:true for another language cannot change a provider-named track', () => {
    const { s, ingest } = rig();
    s.putAudioEvidence({ mediaIdentity: ID, source: 'provider', lang: 'Telugu' });
    send(ingest, [play('evt-n1-00002', { wantLang: 'Hindi', langOk: true })]);
    const ev = resolveAudioEvidence(s.audioEvidenceFor(ID), 'mp4');
    assert.deepStrictEqual(labels([{ language: null }], ev), ['Telugu']);
    assert.deepStrictEqual(labels([{ language: 'tel' }, { language: null }], ev), ['tel', 'Hindi']);
});

test('N1: device evidence may ADD a language to an unnamed track', () => {
    const { s, ingest } = rig();
    send(ingest, [play('evt-n1-00003', { wantLang: 'Telugu', langOk: true })]);
    const ev = resolveAudioEvidence(s.audioEvidenceFor(ID), 'mp4');
    assert.deepStrictEqual(labels([{ language: null }], ev), ['Telugu']);
});

test('N1: several trusted languages missing: the untagged track prefers Telugu, never null', () => {
    const rows = [
        { source: 'provider', lang: 'Hindi', confidence: 0.7, refuted: 0 },
        { source: 'provider', lang: 'Telugu', confidence: 0.7, refuted: 0 },
    ];
    const ev = resolveAudioEvidence(rows, 'mp4');
    assert.deepStrictEqual(labels([{ language: null }], ev), ['Telugu']);
    // A tagged track is never changed or cleared.
    assert.deepStrictEqual(labels([{ language: 'hin' }], ev), ['hin']);
});

// ---- N2 ---------------------------------------------------------------------

test('N2: 1000 junk play events from one IP cannot write 1000 + 8000 rows', () => {
    const { s, ingest } = rig();
    for (let b = 0; b < 20; b++) {
        const events = [];
        for (let i = 0; i < 50; i++) {
            const n = b * 50 + i;
            events.push(play(`evt-n2-${String(n).padStart(6, '0')}`, { tmdb: 100000 + n, provider: `junk${n}`,
                identity: `junk.example/${n}.mp4`, wantLang: 'Telugu', langOk: true,
                heardLangs: ['Hindi', 'Tamil', 'Kannada', 'Malayalam', 'Bengali', 'English', 'Marathi', 'Telugu'] }));
        }
        send(ingest, events, '6.6.6.6');
    }
    const c = s.learningCounts();
    assert.ok(c.sourceStats <= 500, `source_stats=${c.sourceStats}`);
    assert.ok(c.deviceEvidence <= 500, `device audio_evidence=${c.deviceEvidence}`);
});

test('N2: the hourly prune caps source_stats and device audio_evidence and ages them out', () => {
    const s = openStore(':memory:');
    for (let i = 0; i < 40; i++) {
        s.recordPlayback({ tmdbId: 1000 + i, type: 'movie', provider: 'castletv', mediaIdentity: `a/${i}`, ok: true });
        s.putAudioEvidence({ mediaIdentity: `a/${i}`, source: 'manifest', lang: 'Telugu', detail: { by: 'device' } });
    }
    s.putAudioEvidence({ mediaIdentity: 'srv/1', source: 'provider', lang: 'Telugu' });
    s.pruneEvents({ before: NOW, at: Date.now(), maxStats: 10, maxDeviceEvidence: 10 });
    const c = s.learningCounts();
    assert.strictEqual(c.sourceStats, 10);
    assert.strictEqual(c.deviceEvidence, 10);
    // Server-side evidence is not device evidence: never capped here.
    assert.strictEqual(s.audioEvidenceFor('srv/1').length, 1);
    // Age prune: everything is older than the TTL a year from now.
    s.pruneEvents({ before: NOW, at: Date.now() + 400 * 86400000 });
    const old = s.learningCounts();
    assert.strictEqual(old.sourceStats, 0);
    assert.strictEqual(old.deviceEvidence, 0);
    assert.strictEqual(s.audioEvidenceFor('srv/1').length, 1);
});

test('N2: repeat plays of one title+provider from one IP within the hour write once', () => {
    const { s, ingest } = rig();
    for (let i = 0; i < 5; i++) send(ingest, [play(`evt-n2-rep-${i}0000`, { ok: true, startupMs: 1000 + i })]);
    const rows = s.sourceStatsFor({ tmdbId: 579974, type: 'movie' });
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].startup_ms, 1000, 'later repeats inside the hour are not written');
});

// ---- N5 ---------------------------------------------------------------------

test('N5: ten provider errors from one IP count once', () => {
    const { s, ingest } = rig();
    const events = Array.from({ length: 10 }, (_, i) => ({ id: `evt-n5-${String(i).padStart(6, '0')}`, at: NOW - 1000,
        kind: 'provider', provider: 'multimovies', outcome: 'error' }));
    send(ingest, events, '7.7.7.7');
    const row = s.deviceProviderStats().find((r) => r.provider === 'multimovies');
    assert.strictEqual(row.error, 1);
    const ranking = require('../lib/mmhub/ranking');
    assert.strictEqual(ranking.deviceScore('multimovies', { store: s, now: Date.now() }), 0);
});

// ---- N3 ---------------------------------------------------------------------

test('N3: a quarantined provider whose canary returns Telugu rows marked partial is released', async () => {
    const { createCanary } = require('../lib/selfheal/canary');
    const { createLedger, QUARANTINE_AFTER } = require('../lib/selfheal/ledger');
    const { classify, explain } = require('../lib/selfheal/classify');
    let t = Date.UTC(2026, 11, 19, 12);
    const store = openStore(':memory:');
    const lines = [];
    const ledger = createLedger({ store, now: () => t, log: (l) => lines.push(l) });
    let broken = true;
    const TE = Object.assign([{ url: 'https://x/te.m3u8', languages: ['Telugu'] }], { upstreamError: 'one VidBolt server unheard' });
    const p = { name: 'multimovies', enabled: true,
        resolve: async () => { if (broken) throw new Error('multimovies: timeout after 20000ms'); return TE; } };
    const canary = createCanary({ providers: () => [p], store, classify, explain, heal: async () => ({ applied: false }),
        recordOutcome: () => {}, now: () => t, log: (l) => lines.push(l), ledger, throttledUntil: () => null });
    for (let i = 0; i < QUARANTINE_AFTER; i++) {
        const due = store.canaryGet('multimovies')?.next_due_at;
        if (due) t = Math.max(t, due);
        await canary.tick();
    }
    assert.strictEqual(ledger.isQuarantined('multimovies'), true, lines.join('\n'));
    broken = false;
    t = Math.max(t, store.canaryGet('multimovies').next_due_at);
    await canary.tick();
    assert.strictEqual(ledger.isQuarantined('multimovies'), false, lines.join('\n'));
});

// ---- N7a --------------------------------------------------------------------

test('N7a: a changed showbox config drops its Febbox/PStream rows', () => {
    const { dropChangedProviderRows } = require('../lib/runtime/changedProviderRows');
    const rows = [{ provider: 'Febbox Direct', url: 'a' }, { provider: 'Febbox FID', url: 'b' },
        { provider: 'PStream', url: 'c' }, { provider: 'castletv', url: 'd' }];
    assert.deepStrictEqual(dropChangedProviderRows(rows, ['showbox']).map((r) => r.url), ['d']);
    assert.deepStrictEqual(dropChangedProviderRows(rows, ['castletv']).map((r) => r.url), ['a', 'b', 'c']);
});

// ---- N7b --------------------------------------------------------------------

test('N7b: a relay 429 on one source does not stop sources on other hosts', async () => {
    const hub = require('../providers/hubcloud');
    const page = require('../lib/mmhub/hubcloudPage');
    const original = { ...hub._deps };
    const KEY = 'public-page-key';
    const seal = (v) => 'pa!~' + Buffer.from(v).map((b, i) => b ^ KEY.charCodeAt(i % KEY.length)).toString('base64url');
    const first = 'https://cdn.example/a/master.m3u8', second = 'https://cdn.example/b/master.m3u8';
    const third = 'https://cdn-two.example/c/master.m3u8';
    const item = { tmdb_id: 1709391, imdb_id: 'tt39390582', runtime_minutes: 150 };
    const html = `<script>window.__PA_SEAL_KEY__=${JSON.stringify(KEY)};window.__PA_PLAY__=${JSON.stringify({ ok: true, item,
        streams: [first, second, third].map((u) => ({ m3u8_url: seal(u) })) })};</script>`;
    const master = '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",LANGUAGE="te",NAME="te",URI="te.m3u8"\n'
        + '#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x536,AUDIO="a"\n720.m3u8\n';
    const visited = [];
    try {
        hub._reset();
        hub._deps.config = () => ({ ...hub.CONFIG_DEFAULTS, base: 'https://hdplay4u.tv' });
        hub._deps.catalog = async () => ({ servers: [{ name: 'HubCloud', url: 'https://hdplay4u.tv/watch/tt39390582?embed=1' }] });
        hub._deps.runtimeMinutes = async () => 150;
        hub._deps.now = Date.now;
        hub._deps.read = async (url) => {
            visited.push(url);
            if (url.startsWith('https://hdplay4u.tv/')) return { status: 200, text: html };
            if (url === second) return { status: 429, text: 'quota', retryAfter: '60' };
            return { status: 200, text: url.includes('master') ? master : '#EXTM3U\n#EXTINF:9000,\ns.ts\n#EXT-X-ENDLIST\n' };
        };
        assert.ok(page);
        const rows = await hub.getHubcloudStreams('1709391');
        assert.ok(visited.includes(third), visited.join('\n'));
        assert.strictEqual(rows.length, 2);
        assert.ok(rows.upstreamError);
    } finally { Object.assign(hub._deps, original); hub._reset(); }
});
