'use strict';
// Client self-heal S4/S5 (spec 4.6, 4.9): a shared repair is served in
// /api/resolve-config, changes the revision, hides in mode off, and loses to
// a later human edit (admin save, remote or cloud change). Also the served
// deviceRepair switch.
const { test } = require('node:test');
const a = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { harness, NEW, WAS, MAPPLE, BUILTIN } = require('./_deviceRepairHarness');
const cfg = require('../lib/selfheal/config');
const rc = require('../routes/resolveConfig');
const up = require('../utils/upstreamBase');

function shareNew(h) {
    h.alert();
    h.report('192.0.2.10');
    h.report('198.51.100.20');
    const [r] = h.repairs.list().all;
    a.equal(r.state, 'shared');
    return r;
}

test('a shared repair is served, the revision changes, and mode off hides it', () => {
    const h = harness({ autoProof: true });
    const prev = process.env.DEVICE_REPAIRS;
    try {
        process.env.DEVICE_REPAIRS = 'auto';
        const before = rc.currentRevision();
        shareNew(h);
        a.equal(h.served().sessionPath, NEW.sessionPath);
        a.equal(h.served().encryptPath, NEW.encryptPath);
        a.equal(h.served().mediaSessionPath, MAPPLE.mediaSessionPath, 'unrepaired fields stay');
        const after = rc.currentRevision();
        a.notEqual(after, before);
        process.env.DEVICE_REPAIRS = 'off';
        a.equal(h.served().sessionPath, MAPPLE.sessionPath);
        a.notEqual(rc.currentRevision(), after);
        process.env.DEVICE_REPAIRS = 'review';
        a.equal(h.served().sessionPath, NEW.sessionPath, 'review still serves an accepted repair');
    } finally {
        if (prev === undefined) delete process.env.DEVICE_REPAIRS; else process.env.DEVICE_REPAIRS = prev;
        h.close();
    }
});

test('a server heal on a device field is not served to apps (only device repairs are)', () => {
    const h = harness({ autoProof: true });
    try {
        up.setField('mapple', 'sessionPath', '/api/ui/server', 'server heal');
        a.equal(h.served().sessionPath, MAPPLE.sessionPath);
    } finally { h.close(); }
});

test('an admin save on the field drops the repair', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'devrep-admin-')), 'rc.json');
    fs.writeFileSync(file, JSON.stringify(BUILTIN));
    let admin = { all: {}, served: {} };
    const dropped = [];
    const c = cfg.createConfig({ builtin: file, admin: () => admin, onDropHeal: (p, f) => dropped.push(`${p}.${f}`) });
    c.setHeals({ vaplayer: { fields: { vaSrcPath: { value: '/embed/va_new.php', how: 'device-repair 2 nets', over: null, verifiedAt: Date.now() } } } });
    a.equal(c.snapshot().vaplayer.vaSrcPath, '/embed/va_new.php');
    admin = { all: { vaplayer: { vaSrcPath: '/embed/admin.php' } }, served: { vaplayer: { vaSrcPath: '/embed/admin.php' } } };
    a.equal(c.snapshot().vaplayer.vaSrcPath, '/embed/admin.php');
    a.deepEqual(dropped, ['vaplayer.vaSrcPath']);
});

test('a stale cloud path loses to an accepted repair; a later cloud change drops the repair', () => {
    const h = harness({ mode: 'review' });
    try {
        const stale = { encryptPath: '/api/encrypt', sessionPath: '/api/ui/session' };
        a.equal(cfg.shared.setCloud({ version: BUILTIN.version, mapple: { ...stale } }), true);
        a.equal(h.served().sessionPath, stale.sessionPath, 'the stale cloud value wins over the built-in file');
        // Devices on the stale cloud value find the built-in (right) paths.
        h.report('192.0.2.10', WAS, stale);
        const [r] = h.repairs.list().all;
        a.equal(r.state, 'pending');
        const acc = h.repairs.accept(r.id, { by: 'tester' });
        a.equal(acc.ok, true, JSON.stringify(acc));
        a.equal(h.served().sessionPath, WAS.sessionPath);
        a.equal(h.served().encryptPath, WAS.encryptPath);
        a.equal(up.getField('mapple', 'sessionPath').over, stale.sessionPath);
        // A human changes the cloud row: the repair is dropped, the new value is served.
        cfg.shared.setCloud({ version: BUILTIN.version, mapple: { encryptPath: '/api/cloud/new', sessionPath: '/api/cloud/session' } });
        a.equal(h.served().sessionPath, '/api/cloud/session');
        a.equal(h.served().encryptPath, '/api/cloud/new');
        a.equal(up.getField('mapple', 'sessionPath'), null);
        const after = h.repairs.list().all.find((x) => x.id === r.id);
        a.equal(after.state, 'withdrawn');
        a.equal(after.live, false);
    } finally { cfg.shared.setCloud(null); h.close(); }
});

test('the served config carries the deviceRepair switch', () => {
    const prev = process.env.DEVICE_REPAIRS;
    try {
        delete process.env.DEVICE_REPAIRS;
        const doc = JSON.parse(JSON.stringify(require('../routes/resolveConfig')._servedDoc()));
        a.deepEqual(doc.deviceRepair, { enabled: true, mode: 'review', providers: ['mapple'] });
        process.env.DEVICE_REPAIRS = 'off';
        a.equal(require('../routes/resolveConfig')._servedDoc().deviceRepair.enabled, false);
        process.env.DEVICE_REPAIRS = 'nonsense';
        a.equal(require('../routes/resolveConfig')._servedDoc().deviceRepair.mode, 'review');
    } finally { if (prev === undefined) delete process.env.DEVICE_REPAIRS; else process.env.DEVICE_REPAIRS = prev; }
});
