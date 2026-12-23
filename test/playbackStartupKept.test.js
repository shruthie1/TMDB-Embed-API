'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { openStore } = require('../utils/store');

test('a failure keeps the last real startup time (its own startupMs is time since the stream started)', () => {
    const s = openStore(':memory:');
    const t = { tmdbId: 1610188, type: 'movie', season: 0, episode: 0, provider: 'multimovies', mediaIdentity: 'cdn.example/a.mp4' };
    const row = () => s.sourceStatsFor(t)[0];
    s.recordPlayback({ ...t, ok: true, startupMs: 2400 });
    s.recordPlayback({ ...t, ok: false, reason: 'stall', startupMs: 95000 });
    assert.strictEqual(row().startup_ms, 2400);
    assert.strictEqual(row().play_fails, 1);
    s.recordPlayback({ ...t, ok: true, startupMs: 3100 });
    assert.strictEqual(row().startup_ms, 3100);
});
