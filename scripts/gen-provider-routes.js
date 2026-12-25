#!/usr/bin/env node
'use strict';
// Writes lib/routing/provider-routes.generated.json from builtInRoutesTable()
// in lib/routing/providerRoutes.js, which reads lib/providers/records.json. The APK bakes that file
// as BuildConfig.PROVIDER_ROUTES (android/app/build.gradle.kts), its fallback
// when the fetched resolve config has no `routes`. Never edit the JSON by hand;
// test/routesTable.test.js fails when it differs from the code.
//   node scripts/gen-provider-routes.js          write
//   node scripts/gen-provider-routes.js --check  exit 1 when stale
const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, '..', 'lib', 'routing', 'provider-routes.generated.json');

function render() {
    const { builtInRoutesTable } = require('../lib/routing/providerRoutes');
    const doc = {
        generatedBy: 'node scripts/gen-provider-routes.js (source: lib/routing/providerRoutes.js). Do not edit.',
        routes: builtInRoutesTable(),
    };
    return `${JSON.stringify(doc, null, 2)}\n`;
}

if (require.main === module) {
    const text = render();
    const now = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
    if (process.argv.includes('--check')) {
        if (now !== text) { console.error(`stale: ${path.relative(process.cwd(), OUT)}; run node scripts/gen-provider-routes.js`); process.exit(1); }
        console.log('provider-routes.generated.json is current');
    } else {
        fs.writeFileSync(OUT, text);
        console.log(`wrote ${path.relative(process.cwd(), OUT)} (${Object.keys(JSON.parse(text).routes).length} providers)`);
    }
}

module.exports = { render, OUT };
