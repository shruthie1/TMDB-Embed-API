#!/usr/bin/env node
'use strict';
// Clean the APK resolver answers written by device/FixtureLiveScratchTest.kt
// (mapple, vaplayer resolve only on the device). No server route exists for
// them, so `api` stays empty and providerResult holds the APK's Resolved.
//   node tools/provider-fixtures/device-clean.js ~/.chitram-fixtures/device <out dir>
const fs = require('fs');
const path = require('path');
const { cleanRun } = require('./clean');
const TITLES = { 579974: 'movie:579974', 1003598: 'movie:1003598' };
const [src, out] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
for (const f of fs.readdirSync(src).filter((x) => x.endsWith('.json')).sort()) {
    const d = JSON.parse(fs.readFileSync(path.join(src, f), 'utf8'));
    const [provider, id] = f.replace(/\.json$/, '').split('-');
    const props = {};
    if (d.notListed) props.notListed = true;
    const raw = { provider, title: TITLES[id] || id, expect: id === '1003598' ? 'notListed' : 'rows', source: 'apk-jvm',
        providerResult: { isArray: true, rows: d.rows || [], props, error: d.ok ? undefined : d.error },
        api: { status: null, body: {} } };
    const c = cleanRun(raw);
    c.providerResult.direct = true;
    fs.writeFileSync(path.join(out, f), JSON.stringify(c, null, 1) + '\n');
    console.log(f, (d.rows || []).length, d.ok ? '' : 'error');
}
