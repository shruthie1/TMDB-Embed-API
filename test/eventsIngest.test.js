'use strict';
// Device events v1 (docs/api/events.md): schema clamps, the events section of
// utils/store.js, and how each event kind folds into existing state.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const store = require('../utils/store');
const { openStore, resolveAudioEvidence } = store;
const { parseBatch, MAX_EVENTS, MAX_BYTES } = require('../lib/events/schema');
const { createEventIngest } = require('../lib/events/ingest');

const NOW = 1766131200000;
const uid = (n) => `evt-${String(n).padStart(8, '0')}`;
const play = (over = {}) => ({ id: uid(1), at: NOW - 1000, kind: 'play', t: 'movie', tmdb: 579974,
    provider: 'multimovies', identity: 'cdn.example.net/hls/abc/index.m3u8', ok: true, startupMs: 2100,
    wantLang: 'te', heardLangs: ['te', 'hi'], langOk: true, ...over });
const batch = (events, over = {}) => ({ v: 1, app: '1.2.68', dev: 'tv', cfgRev: 'abc', events, ...over });
const tmpFile = (ext) => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'events-')), `learning.${ext}`);

// ---- schema ----------------------------------------------------------------

test('schema: envelope errors are whole-batch 400s', () => {
    assert.deepStrictEqual(parseBatch(null, { now: NOW }), { status: 400, error: 'bad_envelope' });
    assert.deepStrictEqual(parseBatch({ v: 2, events: [play()] }, { now: NOW }), { status: 400, error: 'unsupported_version' });
    assert.deepStrictEqual(parseBatch({ v: 1, events: [] }, { now: NOW }), { status: 400, error: 'bad_envelope' });
    const many = Array.from({ length: MAX_EVENTS + 1 }, (_, i) => play({ id: uid(i) }));
    assert.deepStrictEqual(parseBatch(batch(many), { now: NOW }), { status: 400, error: 'too_many_events' });
    assert.strictEqual(MAX_BYTES, 32768);
});

test('schema: a bad event is rejected alone, the rest pass', () => {
    const r = parseBatch(batch([play(), play({ id: 'x' }), play({ id: uid(3), tmdb: 'abc' }),
        play({ id: uid(4), at: 'x' }), { id: uid(5), kind: 'zzz' }]), { now: NOW });
    assert.strictEqual(r.items.length, 5);
    assert.ok(r.items[0].event);
    assert.deepStrictEqual(r.items.slice(1).map((x) => x.error), ['bad_id', 'bad_tmdb', 'stale', 'bad_kind']);
    assert.strictEqual(r.envelope.dev, 'tv');
    assert.strictEqual(r.envelope.cfgRev, 'abc');
});

test('schema: no full url survives: identity loses scheme and query, urls in text are masked', () => {
    const r = parseBatch(batch([
        play({ identity: 'https://CDN.example.net/hls/abc/index_123.m3u8?token=SECRET&e=1', reason: 'HTTP 403 https://x.y/z?sig=SECRET',
            mediaUrl: 'https://cdn.example.net/a.m3u8?token=SECRET', ok: false }),
        { id: uid(2), kind: 'provider', provider: 'netmirror', outcome: 'error', note: 'see https://nm.example/?t=SECRET' },
    ]), { now: NOW });
    const text = JSON.stringify(r.items.map((x) => x.event));
    assert.ok(!/SECRET/.test(text), text);
    assert.ok(!/mediaUrl/.test(text), text);
    assert.strictEqual(r.items[0].event.identity, 'cdn.example.net/hls/abc/index.m3u8');
    assert.match(r.items[0].event.reason, /<url>/);
    assert.match(r.items[1].event.note, /<url>/);
});

test('schema: a proxied identity is unwrapped to the upstream file', () => {
    const r = parseBatch(batch([play({ identity: 'vm.example/m3u8-proxy?url=https%3A%2F%2Fcdn.example.net%2Fx%2Fmaster.m3u8%3Ftok%3D1' })]), { now: NOW });
    assert.strictEqual(r.items[0].event.identity, 'cdn.example.net/x/master.m3u8');
});

test('schema: heal value is an https origin only; other fields are rejected', () => {
    const r = parseBatch(batch([
        { id: uid(1), kind: 'heal', provider: 'vidrift', field: 'host', value: 'https://embed.vidrift.example/embed/movie/1?x=1', proofTitle: 579974 },
        { id: uid(2), kind: 'heal', provider: 'vidrift', field: 'host', value: 'http://embed.vidrift.example' },
        { id: uid(3), kind: 'heal', provider: 'vidrift', field: 'token', value: 'https://a.example' },
        { id: uid(4), kind: 'heal', provider: 'vidrift', field: 'host', value: 'https://user:pw@a.example' },
    ]), { now: NOW });
    assert.strictEqual(r.items[0].event.value, 'https://embed.vidrift.example');
    assert.deepStrictEqual(r.items.slice(1).map((x) => x.error), ['bad_value', 'unsupported_field', 'bad_value']);
});

// ---- store: events section ---------------------------------------------------

for (const backend of ['sqlite', 'json']) {
    test(`store (${backend}): event_seen dedupes, unmark allows a retry, prune drops old ids`, () => {
        const s = openStore(tmpFile(backend), backend === 'json' ? { backend: 'json' } : {});
        assert.strictEqual(s.markEventSeen('a1', 1000), true);
        assert.strictEqual(s.markEventSeen('a1', 2000), false);
        s.unmarkEventSeen('a1');
        assert.strictEqual(s.markEventSeen('a1', 3000), true);
        assert.strictEqual(s.markEventSeen('b2', 9000), true);
        assert.strictEqual(s.pruneEventsSeen(5000), 1);
        assert.strictEqual(s.markEventSeen('a1', 9500), true, 'pruned id is new again');
        assert.strictEqual(s.markEventSeen('b2', 9500), false);
        s.close();
    });

    test(`store (${backend}): device provider outcomes and heal hints persist across a reopen`, async () => {
        const file = tmpFile(backend);
        const opts = backend === 'json' ? { backend: 'json' } : {};
        const a = openStore(file, opts);
        a.recordDeviceProviderOutcome({ provider: 'NetMirror', outcome: 'error', ms: 6000, note: 'throttled' });
        a.recordDeviceProviderOutcome({ provider: 'netmirror', outcome: 'ok', ms: 900 });
        a.recordDeviceHealHint({ provider: 'vidrift', field: 'host', value: 'https://a.example', status: 'offered' });
        a.recordDeviceHealHint({ provider: 'vidrift', field: 'host', value: 'https://a.example', status: 'offered' });
        a.close();
        const b = openStore(file, opts);
        const p = b.deviceProviderStats().find((r) => r.provider === 'netmirror');
        assert.strictEqual(p.ok, 1);
        assert.strictEqual(p.error, 1);
        assert.strictEqual(p.last_outcome, 'ok');
        const h = b.deviceHealHints();
        assert.strictEqual(h.length, 1);
        assert.strictEqual(h[0].count, 2);
        assert.strictEqual(h[0].status, 'offered');
        b.close();
    });
}

// ---- ingest -----------------------------------------------------------------

function rig(over = {}) {
    const s = openStore(':memory:');
    const calls = { evict: [], offer: [], breaker: [] };
    const ingest = createEventIngest({
        store: () => s,
        evict: (r) => calls.evict.push(r),
        offerHeal: (provider, origin) => calls.offer.push([provider, origin]),
        now: () => NOW,
        ...over,
    });
    return { s, calls, ingest };
}

test('ingest: a play whose tracks lack the preferred language never confirms the row', () => {
    const { s, ingest } = rig();
    ingest(parseBatch(batch([play({ provider: 'insertunit', heardLangs: ['ru'], langOk: false })]), { now: NOW }), { ip: '1.1.1.2' });
    ingest(parseBatch(batch([play({ id: uid(2), provider: 'vidout', wantLang: 'hi', heardLangs: ['hi'], langOk: true, prefOk: false })]), { now: NOW }), { ip: '1.1.1.3' });
    const by = Object.fromEntries(s.sourceStatsFor({ tmdbId: 579974, type: 'movie' }).map((r) => [r.provider, r]));
    assert.strictEqual(by.insertunit.played_ok_at, null);
    assert.strictEqual(by.vidout.played_ok_at, null, 'prefOk:false (row tags) is not a confirmation either');
});

test('ingest: a play event lands Telugu viewer evidence and source_stats', () => {
    const { s, ingest } = rig();
    const out = ingest(parseBatch(batch([play()]), { now: NOW }), { ip: '1.1.1.1' });
    assert.deepStrictEqual({ accepted: out.accepted, duplicates: out.duplicates, rejected: out.rejected }, { accepted: 1, duplicates: 0, rejected: [] });
    const rows = s.sourceStatsFor({ tmdbId: 579974, type: 'movie' });
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].provider, 'multimovies');
    assert.strictEqual(rows[0].media_identity, 'cdn.example.net/hls/abc/index.m3u8');
    assert.ok(rows[0].played_ok_at);
    const ev = resolveAudioEvidence(s.audioEvidenceFor('cdn.example.net/hls/abc/index.m3u8'), 'mp4');
    assert.ok(ev.positive.has('telugu'), [...ev.positive].join(','));
    // Review 2 2026-12-19 N1: heardLangs are never stored.
    assert.ok(!ev.positive.has('hindi'));
    // Review 2026-12-19 finding 1: tag-derived, so manifest-grade, never viewer.
    const evRows = s.audioEvidenceFor('cdn.example.net/hls/abc/index.m3u8');
    assert.ok(!evRows.some((r) => r.source === 'viewer'));
    assert.ok(evRows.some((r) => r.source === 'manifest' && r.lang === 'Telugu' && r.refuted === 0));
});

test('ingest: langOk false stores no refutation (review 2026-12-19 finding 1)', () => {
    const { s, ingest } = rig();
    ingest(parseBatch(batch([play({ langOk: false, heardLangs: ['hi'] })]), { now: NOW }), { ip: '1.1.1.1' });
    const ev = resolveAudioEvidence(s.audioEvidenceFor('cdn.example.net/hls/abc/index.m3u8'), 'mp4');
    assert.ok(!ev.refuted.has('telugu'));
    assert.ok(!ev.positive.has('telugu'));
    // Review 2 2026-12-19 N1: heardLangs are never stored.
    assert.ok(!ev.positive.has('hindi'));
});

test('ingest: duplicate ids are counted, not applied twice', () => {
    const { s, ingest } = rig();
    const b = parseBatch(batch([play({ ok: false, reason: 'HTTP 403' })]), { now: NOW });
    ingest(b, { ip: '1.1.1.1' });
    const out = ingest(b, { ip: '2.2.2.2' });
    assert.strictEqual(out.accepted, 0);
    assert.strictEqual(out.duplicates, 1);
    assert.strictEqual(s.sourceStatsFor({ tmdbId: 579974, type: 'movie' })[0].play_fails, 1);
});

test('ingest: one IP fails a title once per hour toward eviction; another IP still counts', () => {
    let t = NOW;
    const { s, calls, ingest } = rig({ now: () => t });
    const fail = (n) => play({ id: uid(n), ok: false, reason: 'HTTP 403', at: t - 10 });
    ingest(parseBatch(batch([fail(1), fail(2)]), { now: t }), { ip: '1.1.1.1' });
    assert.strictEqual(calls.evict.length, 1);
    assert.strictEqual(s.sourceStatsFor({ tmdbId: 579974, type: 'movie' })[0].play_fails, 1);
    ingest(parseBatch(batch([fail(3)]), { now: t }), { ip: '2.2.2.2' });
    assert.strictEqual(calls.evict.length, 2);
    t += 3600001;
    ingest(parseBatch(batch([fail(4)]), { now: t }), { ip: '1.1.1.1' });
    assert.strictEqual(calls.evict.length, 3);
});

test('ingest: provider events go to the device dimension and never touch the server breaker', () => {
    const metrics = require('../lib/runtime/metrics');
    const before = JSON.stringify(metrics.metrics.providerHealth.netmirror || null);
    const { s, ingest } = rig();
    const evs = Array.from({ length: 12 }, (_, i) => ({ id: uid(i), kind: 'provider', provider: 'netmirror',
        outcome: i % 2 ? 'timeout' : 'error', ms: 6000, rows: 0, note: 'throttled', tmdb: 579974 }));
    // Review 2 2026-12-19 N5: one outcome per IP + provider per hour, so 12
    // distinct reporters.
    let accepted = 0;
    // Review 2026-12-26: at most 4 per network (/24) an hour, so 12 networks.
    evs.forEach((e, i) => { accepted += ingest(parseBatch(batch([e]), { now: NOW }), { ip: `1.1.${i}.1` }).accepted; });
    assert.strictEqual(accepted, 12);
    assert.strictEqual(JSON.stringify(metrics.metrics.providerHealth.netmirror || null), before, 'server health untouched');
    assert.strictEqual(s.providerHealth('netmirror'), null, 'provider_health row untouched');
    const d = s.deviceProviderStats().find((r) => r.provider === 'netmirror');
    assert.strictEqual(d.error + d.timeout, 12);
});

test('ingest: heal hints are offered to the proof-gated heal run, mapple is record-only', () => {
    const { s, calls, ingest } = rig();
    const out = ingest(parseBatch(batch([
        { id: uid(1), kind: 'heal', provider: 'vidrift', field: 'host', value: 'https://embed.new.example' },
        { id: uid(2), kind: 'heal', provider: 'mapple', field: 'host', value: 'https://mapple.new.example' },
        { id: uid(3), kind: 'heal', provider: 'vidbolt', field: 'host', value: 'https://vb.new.example' },
    ]), { now: NOW }), { ip: '1.1.1.1' });
    assert.strictEqual(out.accepted, 3);
    assert.deepStrictEqual(calls.offer, [['vidrift', 'https://embed.new.example'], ['multimovies', 'https://vb.new.example']]);
    const hints = Object.fromEntries(s.deviceHealHints().map((h) => [h.provider, h.status]));
    assert.deepStrictEqual(hints, { vidrift: 'offered', mapple: 'recorded', vidbolt: 'offered' });
});

test('ingest: a write failure unmarks the id so the device retry lands', () => {
    const { s, ingest } = rig();
    const real = s.recordPlayback;
    s.recordPlayback = () => { throw new Error('disk full'); };
    const b = parseBatch(batch([play()]), { now: NOW });
    const out = ingest(b, { ip: '1.1.1.1' });
    assert.deepStrictEqual(out.rejected.map((r) => r.error), ['store_failed']);
    s.recordPlayback = real;
    assert.strictEqual(ingest(b, { ip: '1.1.1.1' }).accepted, 1);
});

// 2026-12-20 (hubcloud incident): APK 1.2.84 TV batches showed only "rejected=1", and failed
// plays left no log line, so the user's failing switches could not be read from the VM log.
test('ingest: failed plays, failed device resolvers and rejection reasons each get a log line', () => {
    const lines = [];
    const { ingest } = rig({ log: (l) => lines.push(l) });
    ingest(parseBatch(batch([
        play({ provider: 'hubcloud', ok: false, reason: 'hubcloud: ERROR_CODE_IO_BAD_HTTP_STATUS at https://neopulse.vip/range/SECRET.html', resolvePath: 'device' }),
        { id: uid(2), at: NOW - 1000, kind: 'provider', provider: 'hubcloud', outcome: 'error', ms: 900, note: 'Player v2 proof of work not found', t: 'movie', tmdb: 656908 },
        play({ id: uid(3), at: 'x' }),
    ]), { now: NOW }), { ip: '1.1.1.9' });
    const fail = lines.find((l) => l.includes('[events] play-fail'));
    assert.ok(fail, lines.join('\n'));
    assert.match(fail, /movie\/579974 hubcloud reason="hubcloud: ERROR_CODE_IO_BAD_HTTP_STATUS/);
    assert.doesNotMatch(fail, /SECRET/);
    assert.match(fail, /dev=tv/);
    assert.ok(lines.some((l) => /\[events\] provider-fail hubcloud outcome=error tmdb=656908 note="Player v2 proof of work not found"/.test(l)), lines.join('\n'));
    assert.ok(lines.some((l) => /\[events\] batch .*rejected=1 why=stale:1/.test(l)), lines.join('\n'));
});
