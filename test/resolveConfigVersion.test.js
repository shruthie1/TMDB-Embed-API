'use strict';
// The Supabase copy of these settings wins until the shipped file has a higher
// version (lib/selfheal/cloudConfig.js). On 2026-12-26 new Mapple paths shipped
// under the old version 8 and the live server kept serving the old paths.
// Changed the file? Raise "version" (all copies), then update both values here.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

// App engine (hubcloud, onetouchtv, vidrock sources served): version 15. OneTouchTV app engine limits: version 17. CastleTV source served (GAPS step 11): 16 on its branch; merged as version 18. GD Mirror and Cineverse served for the app engine (handTo, mmhub section shipped): 19. VidBolt second address (hosts.walk), late file headers (lateHeaderMs), CastleTV app engine 25 s (client.engineLimits): 20. VIDOUT skips a film page listed in place of a master: 21.
const SHIPPED = { version: 21, digest: 'eb73a676ad67f4d0' };
const sorted = (v) => Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object'
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v;

test('a change to resolve-config.json raises its version', () => {
    const doc = require('../routes/resolve-config.json');
    const digest = crypto.createHash('sha256').update(JSON.stringify(sorted(doc))).digest('hex').slice(0, 16);
    assert.deepEqual({ version: doc.version, digest }, SHIPPED);
});
