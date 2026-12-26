'use strict';
// Shared setup for the device repair tests (lib/selfheal/deviceRepair.js):
// a throwaway store and heal file, the shared config with no remote or cloud,
// and an ingest wired to a repair instance on a test clock. No network.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

if (!process.env.UPSTREAM_BASES_FILE) {
    process.env.UPSTREAM_BASES_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'devrep-')), 'provider-heals.json');
}
const { openStore, _setStore } = require('../utils/store');
const { parseBatch } = require('../lib/events/schema');
const { createEventIngest } = require('../lib/events/ingest');
const dr = require('../lib/selfheal/deviceRepair');
const up = require('../utils/upstreamBase');
const cfg = require('../lib/selfheal/config');
const history = require('../lib/selfheal/history');
const cloud = require('../lib/selfheal/cloudConfig');

cloud.enqueue = () => {};

const BUILTIN = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'routes', 'resolve-config.json'), 'utf8'));
const MAPPLE = BUILTIN.mapple;
const NEW = { encryptPath: '/api/media/sign', sessionPath: '/api/ui/start' };
const WAS = { encryptPath: MAPPLE.encryptPath, sessionPath: MAPPLE.sessionPath };

// autoProof: the AUTO_PROOF switch of deviceRepair.js. Off (production) makes
// mode auto act as review; tests of the auto gates turn it on.
function harness({ mode = 'auto', autoProof = false } = {}) {
    const store = openStore(':memory:');
    _setStore(store);
    up._reset();
    history._reset();
    cfg.shared._setRemote(null);
    cfg.shared.setCloud(null);
    up.allFields(); // reload from the fresh store and publish to the config (drops the last test's heals)
    let t = Date.now();
    let m = mode;
    const logs = [];
    const repairs = dr.createDeviceRepair({ store: () => store, now: () => t, log: (l) => logs.push(l), mode: () => m, autoProof });
    const ingest = createEventIngest({ store: () => store, now: () => t, log: () => {}, timer: false,
        knownProvider: () => true, repairs });
    let n = 0;
    const id = () => `evt-${String(++n).padStart(8, '0')}-${Math.random().toString(36).slice(2, 8)}`;
    const send = (ip, ev, { shared = false } = {}) => ingest(parseBatch({ v: 1, app: '1.2.109', events: [{ id: id(), at: t, ...ev }] }, { now: t }), { ip, shared });
    const fail = (ip, step = 'session', code = 403, opts) => send(ip, { kind: 'provider', provider: 'mapple', outcome: 'error', note: `mapple ${step}: HTTP ${code}`, fail: { step, code, cls: 'path' } }, opts);
    const ok = (ip, opts) => send(ip, { kind: 'provider', provider: 'mapple', outcome: 'ok' }, opts);
    const report = (ip, paths = NEW, was = WAS, opts = {}) => send(ip, { kind: 'heal', provider: opts.provider || 'mapple', field: 'paths', paths, was, proofTitle: 579974 }, opts);
    // An act alert for mapple session: 3 errors from 2 nets.
    const alert = () => { fail('192.0.2.1'); fail('192.0.2.2'); fail('198.51.100.1'); };
    const served = (p = 'mapple') => cfg.snapshot()[p];
    return { store, repairs, logs, ingest, send, fail, ok, report, alert, served,
        now: () => t, at: (x) => { t = x; }, advance: (ms) => { t += ms; }, setMode: (x) => { m = x; },
        close: () => { try { store.close(); } catch { /* closed */ } } };
}

module.exports = { harness, BUILTIN, MAPPLE, NEW, WAS };
