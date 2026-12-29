'use strict';
// Review rev-app 7: the VidRock replay fixture in the repo is clean. Hosts are the record's own, the
// TMDB API or example hosts; addresses are documentation addresses; no local paths; no tokens in urls.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const records = require('../lib/providers/records.json');

const DIR = path.join(__dirname, '..', 'android/app/src/test/resources/fixtures/vidrock-replay');
const rec = records.providers.find((r) => r.id === 'vidrock');
const KEEP = new Set(['api.tmdb.org', 'api.themoviedb.org', ...[...JSON.stringify(rec).matchAll(/https?:\/\/([a-z0-9.-]+)/gi)].map((m) => m[1].toLowerCase())]);

function texts() {
    const out = [fs.readFileSync(path.join(DIR, 'node.json'), 'utf8')];
    for (const d of fs.readdirSync(DIR)) {
        const f = path.join(DIR, d, 'cassette.json.gz');
        if (!fs.existsSync(f)) continue;
        const c = JSON.parse(zlib.gunzipSync(fs.readFileSync(f)));
        out.push(JSON.stringify(c.meta));
        for (const e of c.entries) {
            const { body, ...rest } = e;
            out.push(JSON.stringify(rest));
            const b = body ? Buffer.from(body, 'base64') : null;
            if (b && !b.includes(0)) out.push(b.toString('utf8'));
        }
    }
    return out;
}

test('vidrock replay fixture: example hosts, documentation addresses, no paths, no url tokens', () => {
    assert.ok(fs.existsSync(path.join(DIR, 'node.json')), 'fixture present');
    const all = texts();
    assert.ok(all.length > 50);
    for (const t of all) {
        for (const m of t.matchAll(/https?:\/\/([^/\s"?#:]+)([^\s"]*)/gi)) {
            const host = m[1].toLowerCase();
            assert.ok(KEEP.has(host) || /^h\d+\.example\.net$/.test(host), `host ${host}`);
            if (/tmdb/.test(host)) continue;
            for (const p of (m[2] || '').split(/[/?&=]/)) {
                assert.ok(p.length < 20 || /^t[0-9a-f]{16}(\.\w+)?$/.test(p) || /^[A-Za-z%0-9()]+\.vtt$/.test(p) || /^index_preview_\d+\.m3u8$/.test(p), `token-like part ${p.slice(0, 12)}...`);
            }
        }
        for (const m of t.matchAll(/(?<![\w/.])(?:\d{1,3}\.){3}\d{1,3}\b/g)) assert.match(m[0], /^192\.0\.2\.\d+$/);
        assert.ok(!/\/192\.0\.2\.\d/.test(t), 'a version number (Chrome/120.0.0.0) was rewritten as an address');
        assert.ok(!/\/(Users|private|home)\//.test(t), 'a local path');
        assert.ok(!/api_key=(?!R\b)[0-9a-f]{8,}/i.test(t), 'a TMDB key');
    }
});
