#!/usr/bin/env node
'use strict';
// Clean raw answers again with the current clean.js, without any request.
//   node tools/provider-fixtures/clean-dir.js <run dir> <out dir>       (each <case>/raw.json)
//   node tools/provider-fixtures/clean-dir.js <replay dir> <out dir>    (each <case>.raw.json)
const fs = require('fs');
const path = require('path');
const { cleanRun } = require('./clean');
const [src, out] = process.argv.slice(2);
if (!src || !out) { console.error('usage: clean-dir.js <src> <out>'); process.exit(2); }
fs.mkdirSync(out, { recursive: true });
let n = 0;
for (const name of fs.readdirSync(src).sort()) {
    let raw = path.join(src, name, 'raw.json');
    let caseName = name;
    if (name.endsWith('.raw.json')) { raw = path.join(src, name); caseName = name.replace(/\.raw\.json$/, ''); }
    if (!fs.existsSync(raw) || !fs.statSync(raw).isFile()) continue;
    const r = JSON.parse(fs.readFileSync(raw, 'utf8'));
    const c = cleanRun(r);
    c.providerResult.direct = Boolean(r.providerResult && r.providerResult.direct);
    fs.writeFileSync(path.join(out, `${caseName}.json`), JSON.stringify(c, null, 1) + '\n');
    n++;
}
console.log(`cleaned ${n}`);
