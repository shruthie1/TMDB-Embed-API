'use strict';
// The one place that knows which providers exist and what is true about each.
// records.json ships the defaults (docs/provider-architecture.md, section 1).
// Every other list of provider names, labels, routes or flags is built from
// here; test/providerRecords.test.js compares them with the lists they replaced.
//
// This file must not import providers/ or lib/selfheal: they import it.

const shipped = require('./records.json');

const freeze = (v) => {
    if (v && typeof v === 'object' && !Object.isFrozen(v)) { Object.freeze(v); Object.values(v).forEach(freeze); }
    return v;
};
const LIST = freeze(shipped.providers);
const BY_ID = new Map(LIST.map((r) => [r.id, r]));
const norm = (id) => String(id || '').toLowerCase();

const DIRECT = 'direct';
const PROXY = 'proxy';
const word = (needsProxy) => (needsProxy ? PROXY : DIRECT);

/** Every record, in shipped order. */
function all() { return LIST; }
/** One record by id, any case, or null. */
function get(id) { return BY_ID.get(norm(id)) || null; }
/** Ids of the records that pass `test`. */
function idsWhere(test) { return LIST.filter(test).map((r) => r.id); }
/** { id: pick(record) }, without the ids whose value is undefined or null. */
function mapOf(pick) {
    return Object.fromEntries(LIST.map((r) => [r.id, pick(r)]).filter(([, v]) => v !== undefined && v !== null));
}
/**
 * Ids in the order the server has always run them: the old providers/ file
 * scan, sorted by name (libuv scandir uses strcmp). Order can decide ties.
 */
function serverOrder() { return LIST.map((r) => r.id).sort(); }
/** Only `on` reaches viewers. An unknown id is not on. */
function isOn(id) { const r = get(id); return Boolean(r && r.state === 'on'); }

function routeWords(e) {
    return { web: word(e.needsProxy.web), apk: word(e.needsProxy.apk),
        ...(e.webReferrer ? { webReferrer: e.webReferrer } : {}),
        ...(e.note ? { proxyReason: e.note } : {}) };
}

/** The proxy/direct table lib/routing/providerRoutes.js reads. */
function routeTable() {
    return mapOf((r) => {
        const out = { ...routeWords(r), proxyReason: r.proxyReason ? r.proxyReason.note : null, checkedAt: r.routeCheckedAt };
        if (r.limits && r.limits.segmentTimeoutMs) out.segmentTimeoutMs = r.limits.segmentTimeoutMs;
        for (const e of r.hostRoutes || []) {
            if (e.host) (out.hosts ||= {})[e.host] = routeWords(e);
            else if (e.hostPattern) (out.hostPatterns ||= []).push({ re: new RegExp(e.hostPattern), ...routeWords(e) });
            else if (e.pathPattern) (out.pathPatterns ||= []).push({ re: new RegExp(e.pathPattern), ...routeWords(e) });
        }
        return out;
    });
}

/** Providers that only a device can resolve: { id: { web: 'none', apk: 'on-device' } }. */
function deviceSurfaces() {
    return mapOf((r) => (r.resolveOn === 'device' ? { web: r.surfaces.web ? undefined : 'none', apk: 'on-device' } : null));
}

module.exports = { all, get, idsWhere, mapOf, serverOrder, isOn, routeTable, deviceSurfaces, linkFinder: freeze(shipped.linkFinder), configVersion: shipped.configVersion, ttlSec: shipped.ttlSec };
