#!/usr/bin/env node
'use strict';
// Runtime require graph of apiServer.js, and the files in it that git HEAD
// lacks. scripts/deploy-vm.sh ships `git archive HEAD`, and its dirty check
// ignores untracked files, so a new required file that was never committed
// (routes/events.js, lib/events/, lib/selfheal/ledger.js on 2026-12-19) would
// be missing on the VM and the API would fail to boot.
//
//   node scripts/runtime-deps.js --check-head [repoRoot]   exit 3 + list when any is missing
//   node scripts/runtime-deps.js --list [repoRoot]          print the graph
//
// Static: relative require('...') string literals. providers/registry.js loads
// provider code by path from the records (`<id>.js`, `./types/<type>`,
// `legacy/<file>`), so reaching it adds every .js file in providers/,
// providers/types/, providers/types/steps/ (engine step parts, read from the folder)
// and providers/legacy/, and then follows their requires.

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const REQUIRE_RE = /require\(\s*(['"`])(\.{1,2}\/[^'"`$]+)\1\s*\)/g;
const PROVIDER_DIRS = ['.', 'types', 'types/steps', 'legacy'];

function resolveFile(abs) {
    for (const c of [abs, `${abs}.js`, `${abs}.json`, path.join(abs, 'index.js')]) {
        try { if (fs.statSync(c).isFile()) return c; } catch { /* next */ }
    }
    return null;
}

/** Repo-relative paths reachable from `entry` (posix separators, sorted). */
function requiredFiles(root, entry = 'apiServer.js') {
    const seen = new Set();
    const stack = [path.join(root, entry)];
    while (stack.length) {
        const file = stack.pop();
        if (seen.has(file)) continue;
        seen.add(file);
        if (!file.endsWith('.js')) continue;
        const text = fs.readFileSync(file, 'utf8');
        for (const m of text.matchAll(REQUIRE_RE)) {
            const hit = resolveFile(path.resolve(path.dirname(file), m[2]));
            if (hit && !seen.has(hit)) stack.push(hit);
        }
        if (path.basename(file) === 'registry.js' && path.basename(path.dirname(file)) === 'providers') {
            for (const sub of PROVIDER_DIRS) {
                const dir = path.join(path.dirname(file), sub);
                let names = [];
                try { names = fs.readdirSync(dir); } catch { /* no such folder */ }
                for (const n of names) {
                    const hit = n.endsWith('.js') ? resolveFile(path.join(dir, n)) : null;
                    if (hit && !seen.has(hit)) stack.push(hit);
                }
            }
        }
    }
    return [...seen].map((f) => path.relative(root, f).split(path.sep).join('/')).sort();
}

/** The files of `files` that git HEAD in `root` does not hold. */
function missingFromHead(root, files) {
    const head = new Set(execFileSync('git', ['ls-tree', '-r', '--name-only', 'HEAD'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
        .split('\n').filter(Boolean));
    return files.filter((f) => !head.has(f));
}

if (require.main === module) {
    const [mode, rootArg] = process.argv.slice(2);
    const root = path.resolve(rootArg || path.join(__dirname, '..'));
    const files = requiredFiles(root, 'apiServer.js');
    if (mode === '--list') { console.log(files.join('\n')); process.exit(0); }
    if (mode !== '--check-head') { console.error('usage: runtime-deps.js --check-head|--list [repoRoot]'); process.exit(2); }
    const missing = missingFromHead(root, files);
    if (missing.length) {
        console.error(`refusing: ${missing.length} file(s) required at runtime are not in git HEAD (commit them first):`);
        for (const f of missing) console.error(`  ${f}`);
        process.exit(3);
    }
    console.log(`runtime deps: ${files.length} file(s), all in HEAD`);
}

module.exports = { requiredFiles, missingFromHead };
