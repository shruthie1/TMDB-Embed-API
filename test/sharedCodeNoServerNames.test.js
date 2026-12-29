'use strict';
// Owner rule R7 (CLAUDE.md): no server names in engine code. This guard reads
// the shared Node code (lib/, routes/, apiServer.js, web/lib) as code tokens,
// comments left out, and fails on any server name outside the ALLOW list below.
// Names come from records.json (ids, labels, retired ids) plus ALIASES, so a new
// record is guarded the day it is added.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const espree = require('espree');

const ROOT = path.join(__dirname, '..');
const SCOPES = ['lib', 'routes', 'apiServer.js', 'web/lib'];
const recordsDoc = require('../lib/providers/records.json');
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
// Names a server goes by that are not its id or label: the site a record reads.
const ALIASES = ['vidbolt', 'multimovies', 'hdplay4u', 'insertunit', 'nexus'];
const NAMES = [...new Set([
    ...recordsDoc.providers.flatMap((p) => [norm(p.id), norm(p.label)]),
    ...recordsDoc.retired.map((r) => norm(r.id)),
    ...ALIASES,
])].filter((n) => n.length >= 5).sort();

// file -> { names, why }. Every entry says why the name may stay.
const ALLOW = {
    // R8: NetMirror, Mapple and VaPlayer keep their own code.
    'lib/providers/throttles.js': { names: ['netmirror'], why: 'R8: NetMirror throttle state lives in its own guard file (utils/netmirrorGuard.js)' },
    'lib/selfheal/canary.js': { names: ['netmirror'], why: 'R8: NetMirror canary skip while its newtv path is blocked' },
    'lib/providers/testChild.js': { names: ['netmirror', 'vidrift', 'showsst', 'vidout', 'vaplayer', 'vidrock', 'mapple'], why: 'env variable prefixes and the NetMirror state file name: stored data the admin test passes through' },
    'web/lib/backend.js': { names: ['netmirror'], why: 'R8: NetMirror row ids and catalogue flag the web player reads' },
    'web/lib/player/startRace.js': { names: ['netmirror'], why: 'R8: NetMirror rows never join the start race' },
    'web/lib/player/useNetmirrorSources.js': { names: ['netmirror'], why: 'R8: NetMirror lookup hook' },
    'web/lib/player/vaEmbed.js': { names: ['vaplayer'], why: 'R8 group: VaPlayer embed keeps its own code' },
    'web/lib/adminProviders.js': { names: ['netmirror', 'multimovies'], why: 'R8 NetMirror one-test warning (CLAUDE.md rule 5); "multimovies" is the stored catalogue page id' },
    // Per-server protocol modules, called only from providers/<id>.js. Turning them into
    // generic steps is a redesign with stream risk (R9): listed as gaps, not hidden.
    'lib/selfheal/vidbolt.js': { names: ['vidbolt', 'multimovies', 'vidrift'], why: 'gap: VidBolt host discovery chain (providers/multimovies.js healRun)' },
    'lib/selfheal/vidrift.js': { names: ['vidrift', 'multimovies', 'vidbolt'], why: 'gap: Vidrift host discovery chain (providers/vidrift.js healRun)' },
    'lib/selfheal/onetouchtv.js': { names: ['onetouchtv'], why: 'gap: OneTouchTV heal validator (providers/onetouchtv.js healRun)' },
    'lib/selfheal/titlePage.js': { names: ['multimovies', 'vidbolt', 'vidrift'], why: 'gap: MultiMovies title page parsers for the VidBolt and Vidrift heals' },
    'lib/mmhub/siteDiscovery.js': { names: ['multimovies'], why: 'gap: MultiMovies publisher page and site pattern' },
    'lib/media/showsstManifest.js': { names: ['showsst'], why: 'gap: ShowsSt inline playlist route; /showsst/m/ is a URL path stored in rows' },
    'web/lib/clientPrewarm.js': { names: ['onetouchtv'], why: 'gap: web prewarm for OneTouchTV (per-server web finder)' },
    'web/lib/oneTouchClient.js': { names: ['onetouchtv'], why: 'gap: OneTouchTV web finder' },
    // Stored keys, URL paths and API keys that data depends on.
    'lib/media/cataloguePage.js': { names: ['multimovies'], why: 'stored catalogue page id "multimovies" (records source.cataloguePage) and its label' },
    'lib/providers/records.js': { names: ['multimovies'], why: 'stored default catalogue page for custom linked rows saved before the field existed' },
    'lib/media/segmentVerify.js': { names: ['showsst'], why: 'URL path /showsst/m/ stored in rows' },
    'lib/net/addressGuard.js': { names: ['showsst'], why: 'URL path /showsst/m/ stored in rows' },
    'apiServer.js': { names: ['showsst'], why: 'URL path /showsst/m and its route module' },
    'routes/admin.js': { names: ['multimovies'], why: 'admin API key "multimovies" the admin page reads' },
};

const PARSE = { ecmaVersion: 'latest', sourceType: 'module', ecmaFeatures: { jsx: true }, tokens: true, comment: false, range: false, loc: true };
function walk(rel, out, root = ROOT) {
    const abs = path.join(root, rel);
    if (!fs.existsSync(abs)) return out;
    if (fs.statSync(abs).isDirectory()) {
        for (const f of fs.readdirSync(abs)) if (!/^(node_modules|\.next|dist)$/.test(f)) walk(path.join(rel, f), out, root);
    } else if (/\.(c|m)?jsx?$/.test(rel)) out.push(rel);
    return out;
}
function tokensOf(rel, root = ROOT) {
    const src = fs.readFileSync(path.join(root, rel), 'utf8').replace(/^#!.*/, '');
    for (const sourceType of ['module', 'script']) {
        try { return espree.tokenize(src, { ...PARSE, sourceType }); } catch { /* next */ }
    }
    throw new Error(`cannot read ${rel}`);
}
/** [{ file, line, name }] for every code token that holds a server name. */
function findNames({ root = ROOT, names = NAMES } = {}) {
    const hits = [];
    for (const scope of SCOPES) for (const rel of walk(scope, [], root)) {
        const seen = new Set();
        for (const t of tokensOf(rel, root)) {
            if (!['Identifier', 'String', 'Template', 'RegularExpression', 'JSXText', 'JSXIdentifier'].includes(t.type)) continue;
            const v = norm(t.value);
            for (const name of names) {
                const key = `${t.loc.start.line}:${name}`;
                if (v.includes(name) && !seen.has(key)) { seen.add(key); hits.push({ file: rel.split(path.sep).join('/'), line: t.loc.start.line, name }); }
            }
        }
    }
    return hits;
}

module.exports = { findNames, NAMES, ALLOW };

if (require.main === module || !process.env.NAMES_GUARD_LIB) {
    test('shared code names no server outside the explained allow list', () => {
        const bad = findNames().filter((h) => !(ALLOW[h.file] && ALLOW[h.file].names.includes(h.name)));
        assert.deepEqual(bad.map((h) => `${h.file}:${h.line} ${h.name}`), []);
    });
    test('every allow entry is still needed and says why', () => {
        const hits = findNames();
        for (const [file, { names, why }] of Object.entries(ALLOW)) {
            assert.ok(why && why.length > 10, `${file} needs a reason`);
            for (const n of names) assert.ok(hits.some((h) => h.file === file && h.name === n), `${file} no longer names ${n}: drop it from ALLOW`);
        }
    });
    test('the guard sees a new server: every record id is a name, and a new one in code fails', () => {
        for (const p of recordsDoc.providers) assert.ok(NAMES.includes(norm(p.id)), p.id);
        const os = require('os');
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'names-guard-'));
        try {
            fs.mkdirSync(path.join(root, 'lib'));
            fs.writeFileSync(path.join(root, 'lib', 'x.js'), "// newserver in a comment is fine\nconst a = require('../providers/newserver');\nconst NEWSERVER_KEY = 1;\n");
            const hits = findNames({ root, names: [...NAMES, 'newserver'] });
            assert.deepEqual(hits.map((h) => `${h.file}:${h.line} ${h.name}`), ['lib/x.js:2 newserver', 'lib/x.js:3 newserver']);
        } finally { fs.rmSync(root, { recursive: true, force: true }); }
    });
}
