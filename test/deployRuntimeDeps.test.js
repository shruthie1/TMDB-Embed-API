'use strict';
// Deploy guard (compat 2026-12-19, deploy note): scripts/deploy-vm.sh ships
// git HEAD, so a runtime file the require graph of apiServer.js reaches but
// HEAD lacks (untracked or uncommitted-new) boots a broken API. The guard
// lists such files and refuses.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const { requiredFiles, missingFromHead } = require('../scripts/runtime-deps');

function repo() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deps-'));
    const w = (f, t) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), t); };
    w('apiServer.js', "require('./lib/a'); require('./routes/cfg.json'); require('express'); const r = require('./providers/registry');");
    w('lib/a.js', "module.exports = require('./b.js');");
    w('lib/b.js', 'module.exports = 1;');
    w('routes/cfg.json', '{}');
    w('providers/registry.js', "const providerFunctionMap = { 'one.js': 'getOne' }; require(require('path').join(__dirname, 'x'));");
    w('providers/one.js', "require('../lib/new-untracked');");
    w('lib/new-untracked.js', '');
    const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
    git('init', '-q'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
    git('add', 'apiServer.js', 'lib/a.js', 'lib/b.js', 'routes/cfg.json', 'providers/registry.js', 'providers/one.js');
    git('commit', '-qm', 'x');
    return dir;
}

test('deploy guard: the require graph includes registry providers and JSON', () => {
    const dir = repo();
    const files = requiredFiles(dir, 'apiServer.js');
    for (const f of ['apiServer.js', 'lib/a.js', 'lib/b.js', 'routes/cfg.json', 'providers/registry.js', 'providers/one.js', 'lib/new-untracked.js']) {
        assert.ok(files.includes(f), `${f} missing from ${files.join(',')}`);
    }
});

test('deploy guard: a required file absent from HEAD is reported; the CLI exits non-zero', () => {
    const dir = repo();
    assert.deepStrictEqual(missingFromHead(dir, requiredFiles(dir, 'apiServer.js')), ['lib/new-untracked.js']);
    const script = path.join(__dirname, '..', 'scripts', 'runtime-deps.js');
    let code = 0, err = '';
    try { execFileSync(process.execPath, [script, '--check-head', dir], { stdio: 'pipe' }); } catch (e) { code = e.status; err = String(e.stderr); }
    assert.strictEqual(code, 3);
    assert.match(err, /lib\/new-untracked\.js/);
    execFileSync('git', ['add', 'lib/new-untracked.js'], { cwd: dir });
    // Staged is still not in HEAD.
    assert.deepStrictEqual(missingFromHead(dir, requiredFiles(dir, 'apiServer.js')), ['lib/new-untracked.js']);
    execFileSync('git', ['commit', '-qm', 'y'], { cwd: dir });
    assert.deepStrictEqual(missingFromHead(dir, requiredFiles(dir, 'apiServer.js')), []);
});

// Review B1 (2026-12-26): registry.js loads providers by path from records
// (path.join(__dirname, `${id}.js`), `./types/${type}`, legacy/<file>), so the
// guard must list every provider module and the files each one requires.
test('deploy guard: dynamically loaded provider, type and legacy files and their own requires are listed', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deps-'));
    const w = (f, t) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), t); };
    w('apiServer.js', "require('./providers/registry');");
    w('providers/registry.js', "const p = require('path'); const load = (f) => require(p.join(__dirname, f)); const t = (n) => require(`./types/${n}`);");
    w('providers/alpha.js', "require('../lib/alphaDep');");
    w('lib/alphaDep.js', '');
    w('providers/types/kind.js', "require('../../lib/kindDep');");
    w('lib/kindDep.js', '');
    w('providers/legacy/alpha.js', "require('../../lib/legacyDep');");
    w('lib/legacyDep.js', '');
    w('providers/notes.md', '');
    const files = requiredFiles(dir, 'apiServer.js');
    for (const f of ['providers/alpha.js', 'lib/alphaDep.js', 'providers/types/kind.js', 'lib/kindDep.js', 'providers/legacy/alpha.js', 'lib/legacyDep.js']) {
        assert.ok(files.includes(f), `${f} missing from ${files.join(',')}`);
    }
    assert.ok(!files.includes('providers/notes.md'));
});

test('deploy guard: the real repo lists every provider module, every record file, and their requires', () => {
    const root = path.join(__dirname, '..');
    const files = new Set(requiredFiles(root, 'apiServer.js'));
    const dirs = ['providers', 'providers/types', 'providers/legacy'];
    for (const d of dirs) {
        for (const f of fs.readdirSync(path.join(root, d))) {
            if (f.endsWith('.js')) assert.ok(files.has(`${d}/${f}`), `${d}/${f} missing from the deploy guard list`);
        }
    }
    const { providers } = require('../lib/providers/records.json');
    for (const r of providers) {
        // A data-only record (entry null, e.g. json-source) has no module of its own.
        if (r.entry !== null) assert.ok(files.has(`providers/${r.id}.js`), `record ${r.id}: providers/${r.id}.js missing`);
        if (r.type && r.type !== 'code') assert.ok(files.has(`providers/types/${r.type}.js`), `record ${r.id}: type ${r.type} missing`);
    }
    // Files reached only through a provider module.
    for (const f of ['lib/linkfinder/multimovies.js', 'lib/mmhub/linkedResolver.js']) assert.ok(files.has(f), `${f} missing`);
    // Every relative require of a listed file is listed too.
    const re = /require\(\s*(['"`])(\.{1,2}\/[^'"`$]+)\1\s*\)/g;
    for (const f of files) {
        if (!f.endsWith('.js')) continue;
        for (const m of fs.readFileSync(path.join(root, f), 'utf8').matchAll(re)) {
            const base = path.relative(root, path.resolve(path.dirname(path.join(root, f)), m[2])).split(path.sep).join('/');
            const hit = [base, `${base}.js`, `${base}.json`, `${base}/index.js`].find((c) => files.has(c));
            assert.ok(hit, `${f} requires ${m[2]}, not listed`);
        }
    }
});
