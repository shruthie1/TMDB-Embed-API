'use strict';
// The web host has no TMDB key of its own: it uses the one our server already serves to the app
// (resolve-config `tmdb.apiKey`), also from the build snapshot with our server down.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { config } = require('../utils/config');
const { getTmdbApiKey } = require('../utils/tmdbKey');
const { scrubText } = require('../lib/providers/secretScrub');
const { createHostConfig, applyServedConfig } = require('../lib/web/hostConfig');
const version = require('../lib/providers/records').configVersion;
const doc = (key) => ({ version, providers: [], ...(key === undefined ? {} : { tmdb: { apiKey: key } }) });

function bare(t) {
    const saved = { list: config.tmdbApiKeys, one: config.tmdbApiKey, a: process.env.TMDB_API_KEY, b: process.env.TMDB_V3_KEY };
    config.tmdbApiKeys = []; config.tmdbApiKey = null; delete process.env.TMDB_API_KEY; delete process.env.TMDB_V3_KEY;
    t.after(() => {
        applyServedConfig(null);
        config.tmdbApiKeys = saved.list; config.tmdbApiKey = saved.one;
        if (saved.a !== undefined) process.env.TMDB_API_KEY = saved.a;
        if (saved.b !== undefined) process.env.TMDB_V3_KEY = saved.b;
    });
}

test('a host without a key uses the served one, and drops it when it is no longer served', (t) => {
    bare(t);
    assert.equal(getTmdbApiKey(), null);
    applyServedConfig(doc('FAKESERVEDKEY123456'));
    assert.equal(getTmdbApiKey(), 'FAKESERVEDKEY123456');
    applyServedConfig(doc());
    assert.equal(getTmdbApiKey(), null);
    for (const bad of [5, '', '  ', {}, null]) { applyServedConfig(doc(bad)); assert.equal(getTmdbApiKey(), null); }
});

test('the host\'s own key wins over the served one', (t) => {
    bare(t);
    applyServedConfig(doc('FAKESERVEDKEY123456'));
    process.env.TMDB_V3_KEY = 'FAKEOWNKEY654321';
    assert.equal(getTmdbApiKey(), 'FAKEOWNKEY654321');
});

test('the served key never shows in error text', (t) => {
    bare(t);
    applyServedConfig(doc('FAKESERVEDKEY123456'));
    assert.ok(!scrubText('lookup with FAKESERVEDKEY123456 failed').includes('FAKESERVEDKEY123456'));
});

test('with our server down the key comes from the build snapshot', async (t) => {
    bare(t);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'served-key-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const snapshotFile = path.join(dir, 'served-config.json');
    fs.writeFileSync(snapshotFile, JSON.stringify(doc('FAKESNAPKEY123456')));
    const host = createHostConfig({ origin: 'https://vm.test', fetchImpl: async () => { throw new Error('down'); },
        file: path.join(dir, 'none.json'), snapshotFile, log: () => {} });
    await host.refresh();
    assert.equal(host.current().source, 'build');
    assert.equal(getTmdbApiKey(), 'FAKESNAPKEY123456');
});
