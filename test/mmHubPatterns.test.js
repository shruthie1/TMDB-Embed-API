'use strict';
// Part B item 3: extractor patterns live in resolve-config with code defaults
// and ordered fallbacks; a total parse failure saves a redacted sample.
const { test, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const page = require('../lib/mmhub/page');
const selfheal = require('../lib/selfheal/config');

afterEach(() => { page._reset(); });

// InsertUnit was deleted 2026-12-26: its section is a tombstone that turns it
// off on installed apps, which would otherwise fall back to on.
test('shipped resolve-config carries the mmhub patterns and the insertunit tombstone, same in the web copy', () => {
    const shipped = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'routes', 'resolve-config.json'), 'utf8'));
    const web = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'web', 'public', 'resolve-config.json'), 'utf8'));
    assert.deepStrictEqual(shipped.mmhub, page.DEFAULTS);
    assert.deepStrictEqual(shipped.insertunit, { enabled: false });
    assert.deepStrictEqual(web.mmhub, shipped.mmhub);
    assert.deepStrictEqual(web.insertunit, shipped.insertunit);
    assert.strictEqual(web.version, shipped.version);
});

test('mmhub: cfg() reads mmhub patterns through the selfheal config', () => {
    assert.deepStrictEqual(selfheal.cfg('mmhub', 'watchConfigPatterns', []), page.DEFAULTS.watchConfigPatterns);
    assert.strictEqual(page.liveCfg().site, page.DEFAULTS.site);
});
