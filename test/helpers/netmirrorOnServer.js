'use strict';
// NetMirror resolves in the app only since 2026-12-26 (lib/providers/records.json:
// resolveOn device, surfaces.web false), so the server fan-out skips it. Tests that
// use NetMirror as a server fan-out member load this first: it puts the record
// back the way an admin change can (resolveOn both, web on), so those paths stay tested.
const records = require('../../lib/providers/records');
const ON_SERVER = { resolveOn: 'both', surfaces: { server: true, web: true, apk: true } };
// Keeps any other change a test makes to the record (a favourite, an order).
const reapply = () => {
    if (records.get('netmirror').resolveOn === 'both') return;
    const o = records.overlayOf('netmirror');
    records.applyRow({ id: 'netmirror', isCustom: false, revision: o ? o.revision : 1, changes: { ...(o && o.changes), ...ON_SERVER } });
};
reapply();
// apiServer's store load replaces every admin row with SQLite's (empty in tests): put it back.
records.onChange(reapply);
module.exports = { reapply };
