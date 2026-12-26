'use strict';
// The one place that knows which providers exist and what is true about each.
// records.json ships the defaults (docs/provider-architecture.md, section 1).
// Every other list of provider names, labels, routes or flags is built from
// here; test/providerRecords.test.js compares them with the lists they replaced.
//
// Live records (step 9): the admin changes (lib/providers/store.js) sit on top
// of the shipped records, field by field: an admin change wins over the shipped
// value. A shipped release never wipes a change, because changes live in the
// store, not in this file. A proven host repair still wins for hosts: repairs
// apply through lib/selfheal/config at call time, after this merge.
//
// The merged list changes while the server runs. `revision()` rises on every
// change; a list built from the records is cached per revision with live(),
// so a module never keeps an import-time copy. With no admin change every
// function returns exactly what it returned before step 9.
//
// This file must not import providers/ or lib/selfheal: they import it.

const shipped = require('./records.json');

const freeze = (v) => {
    if (v && typeof v === 'object' && !Object.isFrozen(v)) { Object.freeze(v); Object.values(v).forEach(freeze); }
    return v;
};
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const SHIPPED = freeze(shipped.providers);
const SHIPPED_BY_ID = new Map(SHIPPED.map((r) => [r.id, r]));
const norm = (id) => String(id || '').toLowerCase();
// Deleted providers ({ id, deletedAt, why }). Their ids stay reserved, and old
// APKs get each as a turned-off section (lib/providers/clientDoc.js).
const RETIRED = freeze(Array.isArray(shipped.retired) ? shipped.retired : []);
const RETIRED_IDS = new Set(RETIRED.map((r) => r.id));
function isRetired(id) { return RETIRED_IDS.has(norm(id)); }

// What a custom (admin-made, data type) record carries before its own fields.
// It runs on the server only; the device has no code for it.
const CUSTOM_DEFAULTS = freeze({
    group: null, state: 'off', order: null, favourite: false, entry: null,
    surfaces: { server: true, web: true, apk: true }, resolveOn: 'server',
    needsProxy: { web: false, apk: false }, proxyReason: null, routeCheckedAt: null,
    client: { race: true, muxedTs: false }, languages: { from: 'master', tagsOnly: true },
    linkedPage: false, scored: false,
    checks: { canary: false, teluguTitles: false, runtime: true, secondTitle: null },
    heal: { auto: [], path: 'none', why: 'custom provider: no heal path', servedToApk: false },
    hostRoutes: [], config: {}, source: {}, limits: null,
});

// id -> { id, changes, isCustom, revision, deletedAt, updatedBy, updatedAt }
let overlay = new Map();
let rev = 0;
let view = { at: 0, list: SHIPPED, byId: SHIPPED_BY_ID };
const listeners = new Set();

function customRecord(o) {
    const c = o.changes || {};
    return { ...clone(CUSTOM_DEFAULTS), ...clone(c),
        surfaces: { ...CUSTOM_DEFAULTS.surfaces, ...(c.surfaces || {}) },
        needsProxy: { ...CUSTOM_DEFAULTS.needsProxy, ...(c.needsProxy || {}) },
        checks: { ...CUSTOM_DEFAULTS.checks, ...(c.checks || {}) },
        id: o.id };
}

// A shipped record with its admin changes. `config` and `source` changes are
// partial (only the fields an admin set, lib/providers/configFields.js), so
// they merge field by field; every other change replaces the field.
function shippedWith(r, changes) {
    const c = clone(changes) || {};
    const out = { ...r, ...c, id: r.id };
    for (const k of ['config', 'source']) if (c[k]) out[k] = { ...(r[k] || {}), ...c[k] };
    return out;
}

function build() {
    if (!overlay.size) return { list: SHIPPED, byId: SHIPPED_BY_ID };
    const list = SHIPPED.map((r) => {
        const o = overlay.get(r.id);
        if (!o || o.isCustom || !o.changes || !Object.keys(o.changes).length) return r;
        return freeze(shippedWith(r, o.changes));
    });
    const custom = [...overlay.values()].filter((o) => o.isCustom && !o.deletedAt && !SHIPPED_BY_ID.has(o.id))
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    for (const o of custom) list.push(freeze(customRecord(o)));
    freeze(list);
    return { list, byId: new Map(list.map((r) => [r.id, r])) };
}
function current() {
    if (view.at !== rev) view = { at: rev, ...build() };
    return view;
}

/** Every live record: shipped order, then custom records by id. */
function all() { return current().list; }
/** One live record by id, any case, or null. */
function get(id) { return current().byId.get(norm(id)) || null; }
/** Ids of the records that pass `test`. */
function idsWhere(test) { return all().filter(test).map((r) => r.id); }
/** { id: pick(record) }, without the ids whose value is undefined or null. */
function mapOf(pick) {
    return Object.fromEntries(all().map((r) => [r.id, pick(r)]).filter(([, v]) => v !== undefined && v !== null));
}
/**
 * Ids in the order the server has always run them: the old providers/ file
 * scan, sorted by name (libuv scandir uses strcmp). Order can decide ties.
 */
function serverOrder() { return all().map((r) => r.id).sort(); }
/** Only `on` reaches viewers. An unknown id is not on. */
function isOn(id) { const r = get(id); return Boolean(r && r.state === 'on'); }

const DIRECT = 'direct';
const PROXY = 'proxy';
const word = (needsProxy) => (needsProxy ? PROXY : DIRECT);
function routeWords(e) {
    return { web: word(e.needsProxy.web), apk: word(e.needsProxy.apk),
        ...(e.webReferrer ? { webReferrer: e.webReferrer } : {}),
        ...(e.note ? { proxyReason: e.note } : {}) };
}

/** The proxy/direct table lib/routing/providerRoutes.js reads. */
function routeTable() {
    return mapOf((r) => {
        // Only the shipped note (public today) is served. An admin-written note,
        // on a custom or a shipped record, is never served: its code is
        // (review 2026-12-26, finding 6).
        const sh = shippedOf(r.id);
        const shippedNote = sh && sh.proxyReason && r.proxyReason && r.proxyReason.code === sh.proxyReason.code && r.proxyReason.note === sh.proxyReason.note;
        const why = r.proxyReason ? (shippedNote ? sh.proxyReason.note : r.proxyReason.code) : null;
        const out = { ...routeWords(r), proxyReason: why, checkedAt: r.routeCheckedAt };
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

// ---- live state --------------------------------------------------------------

/** Rises on every admin change applied in this process. */
function revision() { return rev; }

/** `compute()` cached until the records change. Use it instead of an import-time copy. */
function live(compute) {
    let at = -1;
    let value;
    return () => {
        if (at !== rev) { value = compute(); at = rev; }
        return value;
    };
}

/** Called after every change with the ids that changed. Returns an unsubscribe function. */
function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }

function normRow(row) {
    return {
        id: norm(row.id), changes: clone(row.changes || {}), isCustom: Boolean(row.isCustom),
        revision: Number(row.revision) || 0, deletedAt: row.deletedAt || null,
        updatedBy: row.updatedBy || null, updatedAt: row.updatedAt || null,
    };
}
function changed(ids) {
    rev += 1;
    // The content watcher keeps when each provider's streams or on/off state
    // changed, in SQLite. It must see every change, so it is loaded here, not
    // only when a reader first asks (review round 2, 2026-12-26).
    require('./contentVersion');
    for (const fn of [...listeners]) { try { fn(ids); } catch (e) { console.warn(`[records] change listener failed: ${e.message}`); } }
}

/** Replace every admin change (store load). */
function setOverlay(rows) {
    const before = new Set(overlay.keys());
    overlay = new Map((rows || []).map((r) => normRow(r)).map((r) => [r.id, r]));
    changed([...new Set([...before, ...overlay.keys()])]);
}
/** Apply one stored row (a write, an undo). */
function applyRow(row) {
    const r = normRow(row);
    overlay.set(r.id, r);
    changed([r.id]);
}
/** The stored row of one id, or null (a shipped record with no change has none). */
function overlayOf(id) { const o = overlay.get(norm(id)); return o ? clone(o) : null; }
/** Every stored row, deleted ones included. */
function overlayRows() { return [...overlay.values()].map(clone); }
/** The shipped record of an id, or null for a custom one. */
function shippedOf(id) { return SHIPPED_BY_ID.get(norm(id)) || null; }
function isShipped(id) { return SHIPPED_BY_ID.has(norm(id)); }
function isCustom(id) { const o = overlay.get(norm(id)); return Boolean(o && o.isCustom && !SHIPPED_BY_ID.has(o.id)); }
/** A custom record built from a draft row, without storing it (admin test). */
function draftRecord(row) {
    const o = normRow(row);
    if (SHIPPED_BY_ID.has(o.id)) return freeze(shippedWith(SHIPPED_BY_ID.get(o.id), o.changes));
    return freeze(customRecord(o));
}

/**
 * Admin-set settings of shipped providers, for lib/selfheal/config.js:
 *   all     { id: { field: value } }  config and source fields; cfg() reads them
 *   served  { id: { field: value } }  config fields only; /api/resolve-config serves them
 * Empty with no admin change, so the served document stays as it was.
 */
const adminSettings = live(() => {
    const all = {};
    const served = {};
    for (const o of overlay.values()) {
        if (o.isCustom || o.deletedAt || !SHIPPED_BY_ID.has(o.id) || !o.changes) continue;
        const cfg = o.changes.config && typeof o.changes.config === 'object' ? o.changes.config : null;
        const src = o.changes.source && typeof o.changes.source === 'object' ? o.changes.source : null;
        if (cfg && Object.keys(cfg).length) served[o.id] = clone(cfg);
        if ((cfg && Object.keys(cfg).length) || (src && Object.keys(src).length)) all[o.id] = { ...clone(src || {}), ...clone(cfg || {}) };
    }
    return freeze({ all, served });
});

/**
 * The run limits a data type reads from `record.limits` (review 2026-12-26,
 * finding 9): budgetMs and stepTimeoutMs, only those set.
 */
function runLimits(record) {
    const l = (record && record.limits) || {};
    const out = {};
    for (const k of ['budgetMs', 'stepTimeoutMs']) if (Number.isFinite(l[k])) out[k] = l[k];
    return out;
}

module.exports = {
    runLimits,
    all, get, idsWhere, mapOf, serverOrder, isOn, routeTable, deviceSurfaces,
    linkFinder: freeze(shipped.linkFinder), configVersion: shipped.configVersion, ttlSec: shipped.ttlSec,
    retired: RETIRED, isRetired,
    revision, live, onChange, setOverlay, applyRow, overlayOf, overlayRows, shippedOf, isShipped, isCustom,
    draftRecord, CUSTOM_DEFAULTS, adminSettings,
};
