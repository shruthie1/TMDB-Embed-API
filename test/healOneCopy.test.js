'use strict';
// One copy fewer (2026-12-23): data/provider-heals.json was a third copy of
// the heals (SQLite provider_heal_state and Supabase chitram_provider_config
// are the others). Restore must work without it from (a) Supabase on an empty
// SQLite and (b) the SQLite cache with Supabase down. The file is then no
// longer written, is read once as a legacy import, and is never deleted.
// Each step is a separate process: a restart is the real restore path.
const { test } = require('node:test');
const a = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const shipped = JSON.parse(fs.readFileSync(path.join(ROOT, 'routes', 'resolve-config.json'), 'utf8'));

function env(dir, extra = {}) {
    const e = { ...process.env, TMDB_STORE_PATH: path.join(dir, 'learning.sqlite'), UPSTREAM_BASES_FILE: path.join(dir, 'provider-heals.json'),
        CHITRAM_SUPABASE_URL: 'https://project.supabase.co', CHITRAM_SUPABASE_SERVICE_ROLE_KEY: 'test-service-secret', ...extra };
    delete e.NODE_TEST_CONTEXT;
    delete e.RESOLVE_CONFIG_URL;
    return e;
}
const run = (dir, code, extra) => execFileSync(process.execPath, ['-e', `(async()=>{${code}})().catch(e=>{console.error(e);process.exit(1);})`],
    { cwd: ROOT, env: env(dir, extra), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

test('(a) empty SQLite restores from Supabase; (b) restart restores from SQLite with Supabase down; no JSON written', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'heal-onecopy-'));
    const now = Date.now();
    const heals = {
        vidrift: { base: { base: 'https://embed.healed.example', previous: 'https://embed.seed.example', how: 'redirect', seed: 'https://embed.seed.example', updatedAt: now, checkedAt: now } },
        multimovies: { fields: { moviePath: { value: '/m/{id}', how: 'titlepage', over: null, verifiedAt: now } } },
    };
    const row = { revision: 170, config: shipped, verified_heals: heals };
    try {
        run(dir, `
            const a=require('node:assert/strict');
            globalThis.fetch=async(url,opts={})=>{
                if(String(url).includes('/rpc/chitram_observe_provider_runtime')) return Response.json(true);
                if(opts.method==='POST') throw new Error('unexpected publish');
                return Response.json([${JSON.stringify(row)}]);
            };
            const cloud=require('./lib/selfheal/cloudConfig'),up=require('./utils/upstreamBase');
            const r=await cloud.sync();cloud.stop();
            a.equal(r.ok,true);a.equal(r.revision,170);
            a.equal(up.getBase('vidrift','https://embed.seed.example'),'https://embed.healed.example');
            a.equal(up.getField('multimovies','moviePath').value,'/m/{id}');
            require('./utils/store').getStore().close();
        `);
        a.equal(fs.existsSync(path.join(dir, 'provider-heals.json')), false, 'no JSON file written');
        run(dir, `
            const a=require('node:assert/strict');
            globalThis.fetch=async()=>{throw new Error('Supabase down');};
            const cloud=require('./lib/selfheal/cloudConfig'),up=require('./utils/upstreamBase');
            a.equal(up.getBase('vidrift','https://embed.seed.example'),'https://embed.healed.example');
            a.equal(up.getField('multimovies','moviePath').value,'/m/{id}');
            cloud.start();const r=await cloud.sync();cloud.stop();
            a.equal(r.ok,false);
            a.equal(up.getBase('vidrift','https://embed.seed.example'),'https://embed.healed.example');
            up.setField('multimovies','searchPath','/s?q={q}','titlepage');
            require('./utils/store').getStore().close();
        `);
        a.equal(fs.existsSync(path.join(dir, 'provider-heals.json')), false, 'a new heal does not write the JSON file');
        run(dir, `
            const a=require('node:assert/strict');
            globalThis.fetch=async()=>{throw new Error('Supabase down');};
            const up=require('./utils/upstreamBase');
            a.equal(up.getField('multimovies','searchPath').value,'/s?q={q}');
        `);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('an existing JSON file is imported once into an empty SQLite and is never deleted or rewritten', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'heal-legacy-json-'));
    const file = path.join(dir, 'provider-heals.json');
    const now = Date.now();
    const text = JSON.stringify({ castletv: { base: { base: 'https://castle.healed.example', seed: 'https://castle.seed.example', how: 'redirect', updatedAt: now, checkedAt: now } } }, null, 2);
    fs.writeFileSync(file, text);
    try {
        run(dir, `
            const a=require('node:assert/strict');
            globalThis.fetch=async()=>{throw new Error('Supabase down');};
            const up=require('./utils/upstreamBase');
            a.equal(up.getBase('castletv','https://castle.seed.example'),'https://castle.healed.example');
            up.setField('castletv','path','/v2','titlepage');
            require('./utils/store').getStore().close();
        `, { CHITRAM_SUPABASE_URL: '' });
        a.equal(fs.readFileSync(file, 'utf8'), text, 'file left as it was');
        // The import happened once: a later edit of the file is not read again.
        fs.writeFileSync(file, JSON.stringify({ castletv: { base: { base: 'https://other.example', updatedAt: now, checkedAt: now } } }));
        run(dir, `
            const a=require('node:assert/strict');
            const up=require('./utils/upstreamBase');
            a.equal(up.getBase('castletv','https://castle.seed.example'),'https://castle.healed.example');
            a.equal(up.getField('castletv','path').value,'/v2');
        `, { CHITRAM_SUPABASE_URL: '' });
        a.ok(fs.existsSync(file), 'never deleted');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
