#!/usr/bin/env node
'use strict';
// List what a cassette holds, one line per upstream call, with query values
// hidden: kind, method, status, ms, body bytes, origin+path.
//   node tools/provider-fixtures/inspect.js <case dir>/cassette.json.gz
const fs = require('fs');
const zlib = require('zlib');
const c = JSON.parse(zlib.gunzipSync(fs.readFileSync(process.argv[2])).toString());
console.log(JSON.stringify({ ...c.meta, entries: c.entries.length }));
for (const e of c.entries) {
    let where = e.url || e.key || '';
    try { const u = new URL(e.url); where = `${u.origin}${u.pathname}${u.search ? '?' + [...u.searchParams.keys()].join('&') : ''}`; } catch { /* exec/dns */ }
    const size = e.body ? Buffer.from(e.body, 'base64').length : (e.stdout ? Buffer.from(e.stdout, 'base64').length : 0);
    console.log([e.seq, e.kind, e.method || e.prog, e.error ? `ERR ${e.error.code || e.error.message}` : e.status ?? '', `${e.ms ?? 0}ms`, `${size}B`, String(where).slice(0, 140)].join('  '));
}
