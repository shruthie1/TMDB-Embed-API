#!/usr/bin/env node
'use strict';
// Run every case in cases.json, one provider at a time, each in its own
// process (fresh caches, breakers and memos).
//
//   node tools/provider-fixtures/batch.js record  --run <dir> [--state <dir>] [--code <root>] [--only p1,p2]
//   node tools/provider-fixtures/batch.js replay  --run <dir> --out <dir> [--state <dir>] [--code <root>] [--only ...]
//
// record: live network. Cassettes and raw answers go to <run>/<case>/ (outside
//         git); cleaned fixtures to <run>/clean/<case>.json. Copy those into
//         test/fixtures/providers/ after reading them.
// replay: no network. Cleaned results go to --out/<case>.json; compare them
//         with compare.js against test/fixtures/providers/ or another replay.

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

function argv() {
    const out = { _: [] };
    const a = process.argv.slice(2);
    for (let i = 0; i < a.length; i++) {
        if (a[i].startsWith('--')) out[a[i].slice(2)] = a[i + 1] && !a[i + 1].startsWith('--') ? a[++i] : true;
        else out._.push(a[i]);
    }
    return out;
}

const a = argv();
const mode = a._[0];
if (!['record', 'replay'].includes(mode) || !a.run) {
    console.error('usage: batch.js record|replay --run <dir> [--out <dir>] [--state <dir>] [--code <root>] [--only p1,p2]');
    process.exit(2);
}
const cases = JSON.parse(fs.readFileSync(path.join(__dirname, 'cases.json'), 'utf8')).cases;
const only = a.only ? new Set(String(a.only).split(',')) : null;
const run = path.resolve(String(a.run));
const out = path.resolve(String(a.out || path.join(run, mode === 'record' ? 'clean' : 'replay')));
fs.mkdirSync(out, { recursive: true });

const summary = [];
for (const c of cases) {
    if (only && !only.has(c.provider) && !only.has(c.name)) continue;
    const dir = path.join(run, c.name);
    if (mode === 'replay' && !fs.existsSync(path.join(dir, 'cassette.json.gz'))) { summary.push({ name: c.name, skipped: 'no cassette' }); continue; }
    const caseMode = mode === 'replay' ? 'replay' : (c.synthetic ? 'synthetic' : 'record');
    if (mode === 'record' && c.deviceOnly) { summary.push({ name: c.name, skipped: 'device only (Kotlin resolver)' }); continue; }
    const args = [path.join(__dirname, 'run-case.js'), '--mode', caseMode, '--case', c.case, '--dir', dir, '--out', path.join(out, `${c.name}.json`)];
    if (a.code) args.push('--code', String(a.code));
    if (a.state) args.push('--state', String(a.state));
    if (c.expect) args.push('--expect', c.expect);
    if (c.env) args.push('--env', c.env);
    if (c.synthetic) args.push('--synthetic', path.join(__dirname, c.synthetic));
    const r = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 180000, env: process.env, maxBuffer: 64 * 1024 * 1024 });
    const line = (r.stdout || '').split('\n').reverse().find((l) => l.startsWith('{"case"'));
    let res = null; try { res = JSON.parse(line); } catch { /* none */ }
    if (!res) {
        fs.writeFileSync(path.join(run, `${c.name}.${mode}.log`), `${r.stdout || ''}\n${r.stderr || ''}\n${r.error || ''}`);
        summary.push({ name: c.name, failed: r.status, signal: r.signal || null });
    } else summary.push({ name: c.name, api: res.apiStatus, rows: res.apiCount, providerRows: res.providerCount, props: res.props, error: res.providerError || res.threw || null, misses: res.misses, served: res.served, recorded: res.recorded });
    console.log(JSON.stringify(summary[summary.length - 1]));
}
fs.writeFileSync(path.join(out, 'index.json'), JSON.stringify({ mode, at: new Date().toISOString(), summary }, null, 1) + '\n');
