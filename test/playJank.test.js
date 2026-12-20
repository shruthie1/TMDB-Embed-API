'use strict';
// Main-thread stalls in play reports (2026-12-20): APK freeze fields on the play
// event, web long-frame fields on /api/playback-report. Bounded, then logged.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { jankOf, jankLine } = require('../lib/plays/jank');
const { parseBatch } = require('../lib/events/schema');
const { createEventIngest } = require('../lib/events/ingest');

const NOW = 1766131200000;
const play = (over = {}) => ({ id: 'evt-00000001', at: NOW - 1000, kind: 'play', t: 'movie', tmdb: 579974,
    provider: 'multimovies', ok: true, startupMs: 2100, ...over });

test('jankOf bounds every field and nulls the rest', () => {
    assert.deepStrictEqual(jankOf({ freezes: 2, freezeMs: 2400.4, freezeAt: 'Player:Resolving', blockMs: 840, longFrames: 3 }),
        { freezes: 2, freezeMs: 2400, freezeAt: 'Player:Resolving', blockMs: 840, longFrames: 3 });
    assert.deepStrictEqual(jankOf({}), { freezes: null, freezeMs: null, freezeAt: null, blockMs: null, longFrames: null });
    const bad = jankOf({ freezes: 1e9, freezeMs: -5, freezeAt: '<script>', blockMs: 'x', longFrames: 1e9 });
    assert.deepStrictEqual(bad, { freezes: 1000, freezeMs: 0, freezeAt: null, blockMs: null, longFrames: 10000 });
    assert.strictEqual(jankOf(null).freezes, null);
});

test('jankLine says nothing for a smooth play', () => {
    assert.strictEqual(jankLine(jankOf({})), '');
    assert.strictEqual(jankLine(jankOf({ freezes: 2, freezeMs: 2400, freezeAt: 'Player:Resolving' })), ' freeze=2400ms x2 at Player:Resolving');
    assert.strictEqual(jankLine(jankOf({ blockMs: 840, longFrames: 2 })), ' block=840ms x2');
});

test('schema keeps the APK freeze fields on a play event', () => {
    const r = parseBatch({ v: 1, app: '1.2.88', dev: 'tv', events: [play({ freezes: 2, freezeMs: 2400, freezeAt: 'Player:Resolving' })] }, { now: NOW });
    const e = r.items[0].event;
    assert.strictEqual(e.freezes, 2);
    assert.strictEqual(e.freezeMs, 2400);
    assert.strictEqual(e.freezeAt, 'Player:Resolving');
    const smooth = parseBatch({ v: 1, events: [play()] }, { now: NOW }).items[0].event;
    assert.strictEqual(smooth.freezes, null);
});

test('ingest logs a play that froze, and only that one', () => {
    const lines = [];
    const seen = new Set();
    const s = { markEventSeen: (id) => (seen.has(id) ? false : (seen.add(id), true)), unmarkEventSeen: () => {},
        recordPlayback: () => {}, putAudioEvidence: () => {}, pruneEvents: () => {} };
    const ingest = createEventIngest({ store: () => s, now: () => NOW, log: (l) => lines.push(l), timer: null,
        knownProvider: () => true });
    ingest(parseBatch({ v: 1, app: '1.2.88', dev: 'tv', events: [
        play({ freezes: 1, freezeMs: 2400, freezeAt: 'Player:Resolving' }),
        play({ id: 'evt-00000002', tmdb: 579975 }),
    ] }, { now: NOW }), { ip: '10.0.0.1' });
    const freeze = lines.filter((l) => l.includes('freeze='));
    assert.strictEqual(freeze.length, 1, lines.join('\n'));
    assert.match(freeze[0], /play movie\/579974 multimovies freeze=2400ms x1 at Player:Resolving/);
});

test('/api/playback-report bounds and logs the web long-frame fields', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'apiServer.js'), 'utf8');
    const clamp = src.slice(src.indexOf('function clampPlaybackReport'), src.indexOf("app.post('/api/playback-report'"));
    assert.match(clamp, /require\('\.\/lib\/plays\/jank'\)\.jankOf\(b\)/);
    const route = src.slice(src.indexOf("app.post('/api/playback-report'"), src.indexOf('// Batched device events v1'));
    assert.match(route, /jankLine\(r\.jank\)/);
});
