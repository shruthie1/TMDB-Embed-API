'use strict';
// The gap list (docs/server-gaps.json) stays honest: every server that needs our server to find streams on
// the web or in the app is listed, and every listed gap is real. The real gaps are derived here, never copied:
//   web: lib/web/ownStreams.js vmGapIds on the web host's profile (records + the engine's own rule);
//   app: the records the app is served, against what the APK holds with our server down on a first start:
//        - OnDevice.kt BUILT_IN: the app's own resolvers (mapple, vaplayer, NetMirror); every other server
//          runs on the device only as an engine record;
//        - data/ShippedEngineRecords.kt LIST and SECTIONS (EngineRecords.use, ServedConfig.field): the engine
//          records and config sections the APK ships. A shipped record runs on the device when it is a
//          json-source record, on for the app, resolveOn device or both, every source.secrets entry reads a
//          config field (from healField, not private) the shipped section holds, and every privateFields
//          name has a compiled value (resolve/PrivateConstants.kt) (EngineRecords.runs, EngineSecrets).
//        SourceSpec.check itself runs in the JVM tests (AppEngineGapsTest), not here.
// Other agents change these Kotlin files: every set is read from them at test time.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const records = require('../lib/providers/records');
const { vmGapIds } = require('../lib/web/ownStreams');

const ROOT = path.join(__dirname, '..');
const APP = path.join(ROOT, 'android/app/src/main/java/com/chitram/app');
const ON_DEVICE = path.join(APP, 'resolve/OnDevice.kt');
const SHIPPED = path.join(APP, 'data/ShippedEngineRecords.kt');
const PRIVATE = path.join(APP, 'resolve/PrivateConstants.kt');
const SERVERLESS = { persistentMemory: false, backgroundTimers: false, persistentFilesystem: false, childProcesses: false, longRunningRequests: false };
const read = (f) => fs.readFileSync(f, 'utf8');

/** `const val NAME = "value"` of a Kotlin file. */
const constsOf = (src) => Object.fromEntries([...src.matchAll(/const val ([A-Z][A-Z0-9_]*) = "([^"]*)"/g)].map((m) => [m[1], m[2]]));

/** BUILT_IN of OnDevice.kt as ids (each constant resolved). */
function deviceSets(src = read(ON_DEVICE)) {
  const consts = constsOf(src);
  const setOf = (name) => {
    const m = new RegExp(`val ${name}\\s*(?::[^=]+)?=\\s*setOf\\(([^)]*)\\)`).exec(src);
    assert.ok(m, `OnDevice.kt has no ${name} = setOf(...)`);
    return new Set(m[1].split(',').map((t) => t.trim()).filter(Boolean).map((t) => {
      const v = /^"(.*)"$/.exec(t) ? /^"(.*)"$/.exec(t)[1] : consts[t];
      assert.ok(typeof v === 'string', `${name}: ${t} is not a known constant`);
      return v;
    }));
  };
  return { builtIn: setOf('BUILT_IN') };
}

// A Kotlin string literal written by tools/build-provider-files.js k(): JSON.stringify with `$` as `\$`.
const kotlinText = (lit) => JSON.parse(`"${lit.replace(/\\\$/g, '$')}"`);
const LITERAL = /"((?:[^"\\]|\\.)*)"/g;

/** The engine records (id -> record) and config sections the APK ships (data/ShippedEngineRecords.kt). */
function shippedEngine(src = read(SHIPPED)) {
  const list = /val LIST\s*(?::[^=]+)?=\s*listOf\(([\s\S]*?)\n\s*\)/.exec(src);
  assert.ok(list, 'ShippedEngineRecords.kt has no LIST = listOf(...)');
  const recs = new Map();
  for (const m of list[1].matchAll(LITERAL)) {
    const r = JSON.parse(kotlinText(m[1]));
    assert.ok(r && r.id, 'a shipped engine record without an id');
    recs.set(String(r.id), r);
  }
  const sec = /const val SECTIONS\s*:\s*String\s*=\s*"((?:[^"\\]|\\.)*)"/.exec(src);
  assert.ok(sec, 'ShippedEngineRecords.kt has no SECTIONS');
  return { records: recs, sections: JSON.parse(kotlinText(sec[1])) };
}

/** `id|field` for every private field the app holds a compiled value for (PrivateConstants.kt VALUES keys). */
function heldPrivates(src = read(PRIVATE), consts = constsOf(read(ON_DEVICE))) {
  const out = new Set();
  for (const m of src.matchAll(/\(\s*(?:[A-Za-z_][\w]*\.)?([A-Z][A-Z0-9_]*|"[^"]+")\s+to\s+"([^"]+)"\s*\)/g)) {
    const id = m[1].startsWith('"') ? m[1].slice(1, -1) : consts[m[1]];
    assert.ok(typeof id === 'string', `PrivateConstants.kt: ${m[1]} is not a known constant`);
    out.add(`${id}|${m[2]}`);
  }
  return out;
}

/** Why a shipped engine record does not run on the device with our server down, or null when it runs. */
function shippedBlock(r, section, privates) {
  if (!r) return 'engine record not shipped in the APK (served config only)';
  if (r.type !== 'json-source' || !r.source) return 'shipped record is not a json-source record';
  if (r.state !== 'on' || !r.surfaces || r.surfaces.apk !== true) return 'shipped record is off for the app';
  if (r.resolveOn !== 'device' && r.resolveOn !== 'both') return `shipped record says resolveOn ${r.resolveOn || 'server'}`;
  const priv = Array.isArray(r.source.privateFields) ? r.source.privateFields.map(String) : [];
  const secrets = r.source.secrets && typeof r.source.secrets === 'object' ? Object.values(r.source.secrets) : [];
  if (secrets.length && Number(r.source.engine || 0) < 3) return 'source.secrets need engine 3 on the device';
  // The engine reads each secret that has a value and skips the rest (EngineSecrets.secretValue, the hooks try
  // every secret they get), so a field blocks only when none of its entries has a value in the shipped section.
  const heldByField = new Map();
  for (const e of secrets) {
    if (!e || typeof e !== 'object' || e.from !== 'healField' || typeof e.field !== 'string' || priv.includes(e.field)) return 'source.secrets (server only)';
    const v = section && section[e.field];
    const at = Array.isArray(v) ? v[Number(e.index || 0)] : (Number(e.index || 0) === 0 ? v : undefined);
    heldByField.set(e.field, heldByField.get(e.field) || !(at === undefined || at === null || at === ''));
  }
  for (const [field, held] of heldByField) if (!held) return `secret field ${field} is not in the shipped config section`;
  for (const f of priv) if (!privates.has(`${r.id}|${f}`)) return `private field ${f} has no compiled value in the app`;
  return null;
}

/** The app's gaps: id -> why, for each record the app is served that it cannot find without our server. */
function appGaps(list = records.all(), sets = deviceSets(), shipped = shippedEngine(), privates = heldPrivates()) {
  const out = {};
  for (const r of list) {
    const id = String(r.id);
    if (r.state !== 'on' || !r.surfaces || r.surfaces.apk !== true) continue;
    if (sets.builtIn.has(id)) continue; // the app's own resolver
    if (r.type !== 'json-source' || (r.resolveOn !== 'device' && r.resolveOn !== 'both')) { out[id] = `resolveOn ${r.resolveOn || 'server'}`; continue; }
    const why = shippedBlock(shipped.records.get(id), shipped.sections[id], privates);
    if (why) out[id] = why;
  }
  return out;
}

/** The web's gaps: ids the web host leaves to our server (finding). */
const webGaps = (list = records.all()) => [...vmGapIds(list, SERVERLESS)].sort();

const listed = () => JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/server-gaps.json'), 'utf8')).gaps;
const listedOn = (side) => Object.entries(listed()).filter(([, g]) => g && typeof g[side] === 'string' && g[side].trim()).map(([id]) => id).sort();

test('web: every server the web host leaves to our server is in the gap list, and every listed web gap is real', () => {
  assert.deepEqual(listedOn('web'), webGaps(), 'docs/server-gaps.json web gaps differ from lib/web/ownStreams.js vmGapIds');
});

test('app: every server the app asks our server for is in the gap list, and every listed app gap is real', () => {
  const derived = appGaps();
  assert.deepEqual(listedOn('app'), Object.keys(derived).sort(),
    `docs/server-gaps.json app gaps differ from OnDevice.kt + records: ${JSON.stringify(derived)}`);
});

test('the gap list names only known servers, each with a reason on a known side', () => {
  const ids = new Set(records.all().map((r) => String(r.id)));
  for (const [id, g] of Object.entries(listed())) {
    assert.ok(ids.has(id), `${id} is no record`);
    const sides = Object.keys(g);
    assert.ok(sides.length && sides.every((s) => (s === 'web' || s === 'app') && typeof g[s] === 'string' && g[s].trim()), `${id}: ${JSON.stringify(g)}`);
  }
});

test('the derivation is not empty-handed: a made-up change shows up as a gap', () => {
  const recs = records.all();
  const sets = deviceSets();
  // A record with a late key that cannot finish in the call becomes a web gap.
  const vb = recs.find((r) => r.id === 'multimovies');
  assert.ok(vb && !webGaps().includes('multimovies'), 'VidBolt is a web gap again');
  const lateOnly = recs.map((r) => (r === vb ? { ...r, source: { ...r.source, late: { ...r.source.late, madeUp: {} } } } : r));
  assert.ok(webGaps(lateOnly).includes('multimovies'));
  // VidBolt has no compiled resolver: without its shipped engine record it is an app gap.
  assert.ok(!sets.builtIn.has('multimovies'), 'multimovies is a compiled resolver again');
  const shipped = shippedEngine();
  const none = { records: new Map(), sections: {} };
  assert.ok(!('multimovies' in appGaps(recs, sets)));
  assert.match(appGaps(recs, sets, none).multimovies, /not shipped/);
  assert.equal('multimovies' in appGaps(recs, sets, shipped), false, 'the shipped multimovies record runs on the device');
  // An id in BUILT_IN is never an app gap: the app's own resolver finds it.
  assert.equal('multimovies' in appGaps(recs, { builtIn: new Set([...sets.builtIn, 'multimovies']) }, none), false);
  // A record moved to the device and shipped (the GD Mirror, Cineverse work) leaves the list by itself;
  // the same record without its shipped copy is a gap again.
  const gd = recs.find((r) => r.id === 'gdmirror');
  assert.ok(gd && gd.resolveOn !== 'server' && shipped.records.has('gdmirror'), 'GD Mirror is moved to the device and shipped');
  assert.equal('gdmirror' in appGaps(recs, sets, shipped), false);
  const gdNotShipped = { records: new Map([...shipped.records].filter(([id]) => id !== 'gdmirror')), sections: shipped.sections };
  assert.match(appGaps(recs, sets, gdNotShipped).gdmirror || '', /not shipped/);
  // Shipped rules: a secret the shipped section lacks, a server-only secret, a private field with no compiled value.
  const vr = shipped.records.get('vidrock');
  assert.ok(vr && vr.source.secrets, 'vidrock ships with a public secret');
  assert.equal(shippedBlock(vr, shipped.sections.vidrock, heldPrivates()), null);
  assert.match(shippedBlock(vr, {}, heldPrivates()), /not in the shipped config section/);
  // HubCloud names 8 seal secret slots and ships one: it runs (the engine tries the secrets it has); none is a gap.
  const hc = shipped.records.get('hubcloud');
  assert.equal(shippedBlock(hc, shipped.sections.hubcloud, heldPrivates()), null);
  assert.match(shippedBlock(hc, { ...shipped.sections.hubcloud, sealSecrets: [] }, heldPrivates()), /not in the shipped config section/);
  assert.match(shippedBlock({ ...vr, source: { ...vr.source, secrets: { key: 'VIDROCK_KEY' } } }, shipped.sections.vidrock, heldPrivates()), /server only/);
  const ct = shipped.records.get('castletv');
  assert.equal(shippedBlock(ct, shipped.sections.castletv, heldPrivates()), null);
  assert.match(shippedBlock(ct, shipped.sections.castletv, new Set()), /no compiled value/);
  assert.match(shippedBlock({ ...vr, resolveOn: 'server' }, shipped.sections.vidrock, heldPrivates()), /resolveOn server/);
  // The Kotlin readers follow the files: the shipped list and the private keys.
  const tiny = shippedEngine('val LIST: List<String> = listOf(\n        "{\\"id\\":\\"a\\",\\"x\\":\\"\\$v\\"}",\n    )\n    const val SECTIONS: String = "{\\"a\\":{\\"k\\":\\"\\$1\\"}}"\n');
  assert.deepEqual([...tiny.records.keys()], ['a']);
  assert.equal(tiny.records.get('a').x, '$v');
  assert.equal(tiny.sections.a.k, '$1');
  assert.deepEqual([...heldPrivates('mapOf((OnDeviceResolver.CASTLE to "apkSignKey") to { x }, ("other" to "f") to { y })', { CASTLE: 'castletv' })].sort(), ['castletv|apkSignKey', 'other|f']);
  // The parser follows the Kotlin file, not a copy.
  const changed = deviceSets('const val A = "a"\nconst val B = "b"\nprivate val BUILT_IN = setOf(A, B)\n');
  assert.deepEqual([...changed.builtIn], ['a', 'b']);
});
