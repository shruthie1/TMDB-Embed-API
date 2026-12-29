'use strict';
// What web and APK receive from the records.
// - configDoc(): today's /api/resolve-config built-in, section for section, so
//   installed APKs keep working.
// - providerList(): the `providers` list new clients read. No config, no notes.

const records = require('./records');

/** The built-in resolve-config document. `enabled` is false when the record is not on. */
function configDoc() {
    const doc = { version: records.configVersion, ttlSec: records.ttlSec, mmhub: records.linkFinder.config };
    for (const r of records.all()) {
        // A custom provider runs on the server only: no config section.
        if (records.isCustom(r.id)) continue;
        // A private config field (source.privateFields) is never served.
        const section = { ...require('./privateConfig').publicConfig(r, r.config) };
        if (r.state !== 'on') section.enabled = false;
        if (Object.keys(section).length) doc[r.id] = section;
    }
    // A deleted provider: installed APKs turn on a section that is missing
    // (ResolveConfig.kt `?: d.insertunit`), so they get it turned off.
    for (const r of records.retired) if (!records.get(r.id)) doc[r.id] = { enabled: false };
    return doc;
}

/**
 * The source an app receives: a copy without heal.startHost (where the server starts a title; installed
 * apps refuse an unknown key), and without heal when nothing else is left in it.
 */
function deviceSource(source) {
    const out = JSON.parse(JSON.stringify(source));
    if (out.heal && typeof out.heal === 'object') {
        delete out.heal.startHost;
        if (!Object.keys(out.heal).length) delete out.heal;
    }
    return out;
}

/** The public facts of one record. */
function publicRecord(r) {
    // A record with private config fields is server only, as one with secrets: its source is never sent.
    const sendsSource = r.type === 'json-source' && (r.resolveOn === 'device' || r.resolveOn === 'both') && r.source && !r.source.secrets && !r.source.privateFields;
    // client.engineLimits (wave 2 F5): the app engine runs this record with its own budgetMs and stepTimeoutMs,
    // served as `limits` beside the source. The flag itself is not served; without it the app keeps its defaults.
    const { engineLimits, ...client } = r.client || {};
    const lim = engineLimits === true && sendsSource && r.limits
        ? Object.fromEntries(['budgetMs', 'stepTimeoutMs'].filter((k) => Number.isFinite(r.limits[k])).map((k) => [k, r.limits[k]])) : null;
    return { id: r.id, label: r.label, group: r.group, order: r.order, state: r.state,
        surfaces: { web: r.surfaces.web, apk: r.surfaces.apk }, resolveOn: r.resolveOn,
        needsProxy: r.needsProxy, client: r.client ? client : r.client,
        // Admin favourite (owner 2026-12-26). Sent only when true: clients read a missing field as false,
        // and the shipped records carry none, so the list stays as it was until an admin sets one.
        ...(r.favourite === true ? { favourite: true } : {}),
        // A json-source record the app runs itself (resolveOn device or both) carries its type and
        // source for the Kotlin engine (docs/provider-engine-spec.md). A record with secrets is server only: never sent.
        ...(sendsSource ? { type: r.type, source: deviceSource(r.source) } : {}),
        ...(lim && Object.keys(lim).length ? { limits: lim } : {}) };
}
function providerList() { return records.all().map(publicRecord); }

/**
 * The served document with on/off applied everywhere. A provider is off when
 * its record, the config layer (`enabled: false`) or this server's own flag
 * says so; then its section says `enabled: false` (old APKs obey that) and its
 * entry in `providers` says `off`.
 */
function withProviders(doc, serverFlag = () => true) {
    // `ordering`: the weights web and APK use for favourites and direct play (lib/ordering/lift.js).
    const out = { ...doc, ordering: require('../ordering/lift').weightsOf(doc && doc.ordering) };
    out.providers = providerList().map((p) => {
        // A private config field never leaves the server, whichever layer (built-in, remote, cloud) holds it.
        const rec = records.get(p.id);
        if (rec && out[p.id]) out[p.id] = require('./privateConfig').publicConfig(rec, out[p.id]);
        const section = out[p.id];
        const on = p.state === 'on' && !(section && section.enabled === false) && serverFlag(p.id) !== false;
        if (on) return p;
        // A custom provider has no section for old APKs: its `providers` entry says it all.
        if (section || !records.isCustom(p.id)) out[p.id] = { ...section, enabled: false };
        return { ...p, state: p.state === 'on' ? 'off' : p.state };
    });
    return out;
}

/**
 * `recordChanges` (web host, recheck N3): { id: { source?, hostRoutes?, limits? } } for each shipped
 * json-source record whose address, host routes or time limits an admin changed. These fields are
 * server only in `providers`; the web's own host (lib/web/hostConfig.js) needs them to run the record
 * as the VM does. Empty when nothing changed, so the served doc stays as before. A record with a
 * private field (source.privateFields) is never listed: it runs on the VM only. A record with
 * secrets (source.secrets, server only in publicRecord) is listed as `{ changed: true }` only:
 * never its source, host routes, limits or env names (review N11). The web host then leaves it
 * to the VM (lib/web/hostConfig.js changedOnServer).
 */
const SERVER_FIELDS = ['source', 'hostRoutes', 'limits'];
const hasSecrets = (rec) => Boolean(rec && rec.source && rec.source.secrets);
function recordChanges() {
    const out = {};
    for (const r of records.all()) {
        const shipped = records.shippedOf(r.id);
        if (!shipped || records.isCustom(r.id) || r.type !== 'json-source') continue;
        if (r.source && Array.isArray(r.source.privateFields) && r.source.privateFields.length) continue;
        const changed = SERVER_FIELDS.filter((f) => r[f] !== undefined && JSON.stringify(r[f]) !== JSON.stringify(shipped[f]));
        if (!changed.length) continue;
        out[r.id] = hasSecrets(r) || hasSecrets(shipped) ? { changed: true }
            : Object.fromEntries(changed.map((f) => [f, JSON.parse(JSON.stringify(r[f]))]));
    }
    return out;
}

module.exports = { configDoc, withProviders, providerList, publicRecord, recordChanges };
