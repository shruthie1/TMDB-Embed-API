#!/usr/bin/env node
'use strict';
// Compare two cleaned fixtures (or two folders of them) and list every
// difference: a row, a language, an audio track, a subtitle, a header name,
// a field name, a quality, a status or an array prop.
//
//   node tools/provider-fixtures/compare.js <baseline> <candidate> [--ignore-order] [--json]
//
// <baseline>/<candidate>: a fixture .json file or a folder of them (matched by
// file name). Exit 0 when there is no difference, 1 otherwise.

const fs = require('fs');
const path = require('path');

// Values that move with wall time even on identical input; their field NAMES
// are still compared.
const VOLATILE = /(^|\.)(\w*(At|Ms|Time|Timing|Timings|elapsed|ttl|expires\w*))$/;

function rowKey(r) {
    return JSON.stringify([r.provider, r.serverLabel || r.label || r.name, r.title, r.quality, r.hostPattern, r.languages, r.container]);
}

function deepDiff(a, b, p, out) {
    if (VOLATILE.test(p) && (typeof a === 'number' || typeof b === 'number' || a == null || b == null)) return;
    if (a === b) return;
    if (Array.isArray(a) && Array.isArray(b)) {
        if (a.every((x) => typeof x !== 'object') && b.every((x) => typeof x !== 'object')) {
            for (const x of a) if (!b.includes(x)) out.push({ path: p, kind: 'removed', value: x });
            for (const x of b) if (!a.includes(x)) out.push({ path: p, kind: 'added', value: x });
            if (!out.some((d) => d.path === p) && JSON.stringify(a) !== JSON.stringify(b)) out.push({ path: p, kind: 'order', from: a, to: b });
            return;
        }
        const n = Math.max(a.length, b.length);
        for (let i = 0; i < n; i++) {
            if (i >= a.length) out.push({ path: `${p}[${i}]`, kind: 'added', value: b[i] });
            else if (i >= b.length) out.push({ path: `${p}[${i}]`, kind: 'removed', value: a[i] });
            else deepDiff(a[i], b[i], `${p}[${i}]`, out);
        }
        return;
    }
    if (a && b && typeof a === 'object' && typeof b === 'object') {
        for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
            const q = p ? `${p}.${k}` : k;
            if (!(k in b)) { if (!VOLATILE.test(q)) out.push({ path: q, kind: 'removed', value: a[k] }); }
            else if (!(k in a)) { if (!VOLATILE.test(q)) out.push({ path: q, kind: 'added', value: b[k] }); }
            else deepDiff(a[k], b[k], q, out);
        }
        return;
    }
    out.push({ path: p, kind: 'changed', from: a, to: b });
}

function diffRows(a, b, p, out, opts) {
    const ka = a.map(rowKey); const kb = b.map(rowKey);
    const used = new Set();
    a.forEach((r, i) => {
        let j = kb.findIndex((k, idx) => !used.has(idx) && k === ka[i]);
        if (j < 0 && a.length === b.length && !used.has(i)) j = i; // same slot: show field-level change
        if (j < 0) { out.push({ path: `${p}[${i}]`, kind: 'row removed', value: summary(r) }); return; }
        used.add(j);
        deepDiff(r, b[j], `${p}[${i}]`, out);
    });
    b.forEach((r, j) => { if (!used.has(j)) out.push({ path: `${p}[+${j}]`, kind: 'row added', value: summary(r) }); });
    if (!opts.ignoreOrder) {
        const same = ka.length === kb.length && ka.every((k) => kb.includes(k));
        if (same && ka.join('\n') !== kb.join('\n')) out.push({ path: p, kind: 'row order changed' });
    }
}
function summary(r) {
    return { label: r.serverLabel || r.label || r.name, title: r.title, quality: r.quality, languages: r.languages, hostPattern: r.hostPattern };
}

function compareFixtures(a, b, opts = {}) {
    const out = [];
    const strip = (f) => {
        const c = JSON.parse(JSON.stringify(f));
        const ra = { pr: c.providerResult ? c.providerResult.rows || [] : [], api: c.api ? c.api.rows || [] : [] };
        if (c.providerResult) delete c.providerResult.rows;
        if (c.api) delete c.api.rows;
        delete c.recordedAt; delete c.recordedFrom; delete c.replay;
        return { c, ra };
    };
    const A = strip(a); const B = strip(b);
    deepDiff(A.c, B.c, '', out);
    diffRows(A.ra.pr, B.ra.pr, 'providerResult.rows', out, opts);
    diffRows(A.ra.api, B.ra.api, 'api.rows', out, opts);
    return out;
}

function listJson(p) {
    const st = fs.statSync(p);
    if (st.isFile()) return { [path.basename(p)]: p };
    const out = {};
    for (const f of fs.readdirSync(p).sort()) if (f.endsWith('.json') && f !== 'index.json') out[f] = path.join(p, f);
    return out;
}

function compareTrees(basePath, candPath, opts = {}) {
    const A = listJson(basePath); const B = listJson(candPath);
    const report = {};
    const single = fs.statSync(basePath).isFile() && fs.statSync(candPath).isFile();
    if (single) {
        report[path.basename(basePath)] = compareFixtures(JSON.parse(fs.readFileSync(basePath, 'utf8')), JSON.parse(fs.readFileSync(candPath, 'utf8')), opts);
        return report;
    }
    for (const name of new Set([...Object.keys(A), ...Object.keys(B)])) {
        if (!B[name]) { report[name] = [{ path: '', kind: 'fixture missing in candidate' }]; continue; }
        if (!A[name]) { report[name] = [{ path: '', kind: 'fixture missing in baseline' }]; continue; }
        report[name] = compareFixtures(JSON.parse(fs.readFileSync(A[name], 'utf8')), JSON.parse(fs.readFileSync(B[name], 'utf8')), opts);
    }
    return report;
}

if (require.main === module) {
    const args = process.argv.slice(2);
    const flags = new Set(args.filter((a) => a.startsWith('--')));
    const [a, b] = args.filter((x) => !x.startsWith('--'));
    if (!a || !b) { console.error('usage: compare.js <baseline> <candidate> [--ignore-order] [--json]'); process.exit(2); }
    const report = compareTrees(a, b, { ignoreOrder: flags.has('--ignore-order') });
    const total = Object.values(report).reduce((n, d) => n + d.length, 0);
    if (flags.has('--json')) console.log(JSON.stringify({ total, report }, null, 2));
    else {
        for (const [name, diffs] of Object.entries(report)) {
            console.log(`${diffs.length ? 'DIFF' : 'same'}  ${name}  ${diffs.length}`);
            for (const d of diffs.slice(0, 40)) console.log(`   ${d.kind}  ${d.path}  ${JSON.stringify(d.value ?? (d.from !== undefined ? [d.from, d.to] : '')).slice(0, 200)}`);
            if (diffs.length > 40) console.log(`   ... ${diffs.length - 40} more`);
        }
        console.log(`differences: ${total}`);
    }
    process.exit(total ? 1 : 0);
}

module.exports = { compareFixtures, compareTrees, deepDiff };
