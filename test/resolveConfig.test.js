'use strict';
const assert = require('node:assert');
const { test } = require('node:test');
const fs = require('fs');
const path = require('path');
const express = require('express');
const os = require('os');

// Task 3 (provider self-heal): the route serves the merged config view. Keep
// this run off any remote copy on disk and off the network.
delete process.env.RESOLVE_CONFIG_URL;
process.env.RESOLVE_CONFIG_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rc-')), 'remote.json');

// A1 (docs/PENDING-WORK.md): GET /api/resolve-config is what the APK's
// ResolveConfigStore fetches. 1.1.9 logs "HTTP 404; using defaults" today.
// The served JSON must parse into EVERY field ResolveConfig.kt reads, and hold
// exactly the app's current defaults, so serving it changes nothing until a
// value is edited on purpose.

const KT = path.join(__dirname, '..', 'android', 'app', 'src', 'main', 'java', 'com', 'chitram', 'app', 'resolve', 'ResolveConfig.kt');
// `providers` is not a config section: its shipped value is generated from the records (test/providerRecords.test.js).
const kt = fs.readFileSync(KT, 'utf8')
  .replace(/^\s*val providers: .*ProviderRecords\.SHIPPED,\n/m, '');

// Every `name = o.<reader>("key")` inside a parse function.
function readsIn(fnName) {
  const body = kt.split(`private fun ${fnName}(o: JsonObject)`)[1].split('\n        }\n')[0];
  return [...body.matchAll(/o\.(\w+)\("(\w+)"\)|\(o\["(\w+)"\] as\? JsonObject\)/g)]
    .map((m) => ({ reader: m[1] || 'object', key: m[2] || m[3] }));
}

const consts = Object.fromEntries([...kt.matchAll(/const val (\w+) = "([^"]*)"/g)].map((m) => [m[1], m[2]]));

function literal(src) {
  const s = src.trim();
  if (/^"/.test(s)) return JSON.parse(s);
  if (s === 'true' || s === 'false') return s === 'true';
  if (consts[s] !== undefined) return consts[s];
  if (/^\w+\(\)$/.test(s)) return null; // nested config, checked on its own
  if (s === 'DEFAULT_PREWARM') return null; // per-section `prewarm`, checked on its own
  if (/Lift\.DEFAULTS$/.test(s)) return null; // `ordering` weights, android WeightedOrderTest.defaultsAreTheServersFile
  if (/RouteTable\.BAKED$/.test(s)) return null; // `routes` table, test/routesTable.test.js
  if (s === 'SHIPPED_ENGINE_ENTRIES') return null; // the shipped engine records' text, android EngineRecords tests
  if (s === 'SHIPPED_ENGINE_SOURCES') return null; // the sources of those records, android SettingsFromRecordsTest
  if (/^listOf\(/.test(s)) return [...s.matchAll(/"([^"]*)"/g)].map((m) => m[1]);
  if (/^mapOf\(/.test(s)) {
    return Object.fromEntries([...s.matchAll(/"([^"]+)" to ([\d_]+)L?/g)].map((m) => [m[1], Number(m[2].replace(/_/g, ''))]));
  }
  const expr = s.replace(/_/g, '').replace(/(\d)L\b/g, '$1');
  assert.match(expr, /^[\d\s*+]+$/, `unparsed default: ${s}`);
  return expr.split('*').reduce((p, x) => p * Number(x.trim()), 1);
}

// `val name: Type = default,` in one data class.
function defaultsOf(cls) {
  const body = kt.split(`data class ${cls}(`)[1].split('\n)')[0];
  const out = {};
  for (const m of body.matchAll(/^\s*val (\w+): [^=]+= (.+?),?$/gm)) out[m[1]] = literal(m[2].replace(/,$/, ''));
  return out;
}

async function serve(source) {
  const app = express();
  require('../routes/resolveConfig').registerResolveConfigRoute(app, source);
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const r = await fetch(`http://127.0.0.1:${server.address().port}/api/resolve-config`);
  const body = await r.text();
  await new Promise((r2) => server.close(r2));
  return { r, body };
}

test('A1: GET /api/resolve-config is 200 JSON with a short cache header', async () => {
  const { r, body } = await serve();
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /application\/json/);
  const cc = r.headers.get('cache-control');
  const maxAge = Number((cc.match(/max-age=(\d+)/) || [])[1]);
  assert.ok(maxAge > 0 && maxAge <= 600, cc);
  JSON.parse(body);
});

test('A1: every field ResolveConfig.kt reads is present with the right JSON type', async () => {
  const cfg = JSON.parse((await serve()).body);
  const typeOf = { str: 'string', path: 'string', int: 'number', long: 'number', bool: 'boolean',
    strings: 'array', hosts: 'array', object: 'object' };
  const check = (obj, fields, where) => {
    assert.ok(fields.length > 5, `parsed too few fields from ${where}`);
    for (const { reader, key } of fields) {
      assert.ok(key in obj, `${where}.${key} missing`);
      const t = Array.isArray(obj[key]) ? 'array' : typeof obj[key];
      assert.equal(t, typeOf[reader], `${where}.${key} is ${t}, ResolveConfig reads it with o.${reader}`);
      if (reader === 'path') assert.match(obj[key], /^\//, `${where}.${key} must start with /`);
      if (reader === 'hosts') obj[key].forEach((h) => assert.match(h, /^https:\/\//));
    }
  };
  for (const k of ['version', 'ttlSec', 'mapple', 'vaplayer', 'netmirror']) assert.ok(k in cfg, `${k} missing`);
  check(cfg.mapple, readsIn('mapple'), 'mapple');
  check(cfg.vaplayer, readsIn('vaplayer'), 'vaplayer');
  check(cfg.netmirror, readsIn('netmirror'), 'netmirror');
});

test('A1: values equal the app defaults exactly', async () => {
  const cfg = JSON.parse((await serve()).body);
  const top = defaultsOf('ResolveConfig');
  assert.equal(cfg.version, top.version);
  assert.equal(cfg.ttlSec, top.ttlSec);
  assert.deepStrictEqual(noPrewarm(cfg.mapple), defaultsOf('MappleConfig'));
  assert.deepStrictEqual(noPrewarm(cfg.vaplayer), defaultsOf('VaplayerConfig'));
  assert.deepStrictEqual(noPrewarm(cfg.netmirror), defaultsOf('NetmirrorConfig'));
});

// prewarm.md: the served `<provider>.prewarm` flags equal ResolveConfig.DEFAULT_PREWARM.
function noPrewarm(sec) { const { prewarm, ...rest } = sec; return rest; }
test('prewarm: served flags equal the APK built-in DEFAULT_PREWARM', async () => {
  const cfg = JSON.parse((await serve()).body);
  const def = [...kt.match(/val DEFAULT_PREWARM = setOf\(([^)]*)\)/)[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]).sort();
  const on = Object.keys(cfg).filter((k) => cfg[k] && cfg[k].prewarm === true).sort();
  assert.deepStrictEqual(on, def);
});

const selfhealConfig = require('../lib/selfheal/config');

test('Task 3: a heal shows in the served config', async () => {
  selfhealConfig.setHeals({ vaplayer: { fields: { wrapperBases: { value: ['https://va.healed'], how: 'redirect', over: null } } } });
  try {
    const cfg = JSON.parse((await serve()).body);
    assert.deepStrictEqual(cfg.vaplayer.wrapperBases, ['https://va.healed']);
  } finally { selfhealConfig.setHeals({}); }
  const again = JSON.parse((await serve()).body);
  assert.notDeepStrictEqual(again.vaplayer.wrapperBases, ['https://va.healed']);
});

test('Task 3: new provider sections equal the provider constants', async () => {
  const cfg = JSON.parse((await serve()).body);
  // A server the engine serves with no resolve code left (castletv, multimovies, showsst) has its built-in
  // values in its record's config block; the others still keep CONFIG_DEFAULTS beside their heal facts.
  const records = require('../lib/providers/records');
  for (const name of ['castletv', 'multimovies', 'vidrock', 'vidrift', 'onetouchtv', 'showsst']) {
    const mod = require(`../providers/${name}`);
    const builtIn = mod.CONFIG_DEFAULTS || noPrewarm(records.shippedOf(name).config);
    assert.ok(builtIn, `${name} has built-in values`);
    assert.deepStrictEqual(noPrewarm(cfg[name]), builtIn, name);
  }
  // The values the resolve code held at 67612af, written out: moving them to the records changed none.
  assert.deepStrictEqual(noPrewarm(cfg.castletv), { bases: ['https://api.hlowb.com'], keySuffix: 'T!BgJB', apiVersions: { search: 'v1.1.0', details: 'v1.9.9', video: 'v2.0.1' } });
  assert.deepStrictEqual(noPrewarm(cfg.multimovies), { bases: ['https://vidbolt.xyz', 'https://vidbolt.pro'], resolvePath: '/api/resolve', playerPath: '/movie/{id}',
    sites: ['https://multimovies.wtf'], scrapers: ['https://raw.githubusercontent.com/mayurgj/nama/main/providers/multimovies.js'] });
  assert.deepStrictEqual(noPrewarm(cfg.showsst).mirrors, [{ api: 'https://q.vidgold.vip', player: 'https://vidqueen.st' }, { api: 'https://m.vidgold.vip', player: 'https://player.vidmario.net' }]);
});

test('Task 3: unknown top-level keys survive the merge', async () => {
  const builtin = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'routes', 'resolve-config.json'), 'utf8'));
  const source = selfhealConfig.createConfig({ builtin: { ...builtin, routes: { hubcloud: { web: 'direct' }, newprov: { apk: 'proxy' } }, zzz: [1] } });
  const cfg = JSON.parse((await serve(source)).body);
  assert.deepStrictEqual(cfg.zzz, [1]);
  // Centralised routes (2026-12-19): `routes` is served as the effective table
  // (lib/routing/providerRoutes.js routesTable) over this source, not passed through.
  assert.equal(cfg.routes.hubcloud.web, 'direct');
  assert.equal(cfg.routes.newprov.apk, 'proxy');
  assert.equal(cfg.routes.vidrock.hosts['vercetti.org'].apk, 'proxy');
});

test('Task 3: a snapshot that cannot be built is a 500', async () => {
  const errors = [];
  const orig = console.error;
  console.error = (...a) => errors.push(a.join(' '));
  let r;
  try { r = (await serve({ snapshot: () => { throw new Error('boom'); } })).r; } finally { console.error = orig; }
  assert.equal(r.status, 500);
  assert.ok(errors.some((l) => l.startsWith('[resolve-config] snapshot failed')), errors.join('\n'));
});

test('M3: a broken built-in file is a 500 again', async () => {
  const bad = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rcfg-')), 'resolve-config.json');
  fs.writeFileSync(bad, '{ broken');
  const source = selfhealConfig.createConfig({ builtin: bad });
  const errors = [];
  const orig = { error: console.error, warn: console.warn };
  console.error = (...a) => errors.push(a.join(' '));
  console.warn = () => {};
  let r;
  try { r = (await serve(source)).r; } finally { Object.assign(console, orig); }
  assert.equal(r.status, 500);
  assert.ok(errors.some((l) => l.startsWith('[resolve-config] snapshot failed: built-in config unreadable')), errors.join('\n'));
});

// 2026-12-19: the APK resolves IMDb ids from TMDB itself when this server is
// down, with the key from `tmdb.apiKey`. Serve-time only, never in the files.
test('tmdb: key configured -> tmdb block served, revision covers it, static files untouched', async () => {
  const { config } = require('../utils/config');
  const files = ['routes/resolve-config.json', 'web/public/resolve-config.json'].map((f) => path.join(__dirname, '..', f)).filter((f) => fs.existsSync(f));
  const before = files.map((f) => fs.readFileSync(f, 'utf8'));
  const saved = { keys: config.tmdbApiKeys, env: process.env.TMDB_API_KEY };
  const fake = 'a'.repeat(32);
  const { currentRevision } = require('../routes/resolveConfig');
  try {
    config.tmdbApiKeys = [fake, 'b'.repeat(32)];
    const { r, body } = await serve();
    const cfg = JSON.parse(body);
    assert.deepStrictEqual(cfg.tmdb, { apiKey: fake });
    assert.strictEqual(r.headers.get('etag'), `"${cfg.revision}"`);
    assert.strictEqual(currentRevision(), cfg.revision, 'cfgRev matches the served revision');
    const again = JSON.parse((await serve()).body);
    assert.strictEqual(again.revision, cfg.revision, 'first key, stable between requests');

    config.tmdbApiKeys = [];
    delete process.env.TMDB_API_KEY;
    const none = JSON.parse((await serve()).body);
    assert.ok(!('tmdb' in none), 'no key -> no tmdb block');
    assert.notStrictEqual(none.revision, cfg.revision, 'revision changes with the key');
    assert.strictEqual(currentRevision(), none.revision);

    process.env.TMDB_API_KEY = fake;
    assert.deepStrictEqual(JSON.parse((await serve()).body).tmdb, { apiKey: fake }, 'legacy env key');
  } finally {
    config.tmdbApiKeys = saved.keys;
    if (saved.env === undefined) delete process.env.TMDB_API_KEY; else process.env.TMDB_API_KEY = saved.env;
  }
  assert.deepStrictEqual(files.map((f) => fs.readFileSync(f, 'utf8')), before, 'static resolve-config files unchanged');
  for (const t of before) assert.ok(!('tmdb' in JSON.parse(t)), 'static files carry no tmdb block');
  assert.ok(files.length >= 1);
});

// 2026-12-19: the static web copy (APK fallback, ResolveConfigStore.REMOTE_PATH)
// carries `revision` too, so a device on that copy reports a real cfgRev. Same
// hash as the route (revisionOf ignores `revision` itself). After an edit, rerun:
//   node -e "const f='web/public/resolve-config.json',fs=require('fs'),{revisionOf}=require('./routes/resolveConfig');const d=JSON.parse(fs.readFileSync(f,'utf8'));d.revision=revisionOf(d);fs.writeFileSync(f,JSON.stringify(d,null,2)+'\n')"
test('web copy: revision is the revisionOf hash of its own content', () => {
  const { revisionOf } = require('../routes/resolveConfig');
  const web = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'web', 'public', 'resolve-config.json'), 'utf8'));
  assert.match(String(web.revision), /^[0-9a-f]{16}$/);
  assert.strictEqual(web.revision, revisionOf(web), 'stale revision: rerun the node -e line above this test');
});
