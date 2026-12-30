'use strict';
// The admin's choices on the web's own host (review F4, owner hard rule).
//
// The VM learns admin changes from its provider store (SQLite + Supabase,
// lib/providers/store.js) and the cloud config (lib/selfheal/cloudConfig.js),
// and serves the merged result at GET /api/resolve-config: `providers`
// (on/off, admin order, favourite, surfaces) and one section per provider
// (moved addresses and heals, `enabled: false` when off). Web and APK already
// read that document. This host reads the same document, read only, with no
// credential: it never holds the Supabase key and never writes anywhere but
// its own temp file.
//
// Order of trust: a fresh served answer, or the last one any instance saw
// (Next's data cache: the request uses next.revalidate, and Vercel shares that
// cache across instances, recheck N4) > the last one seen in this process >
// the last one seen on this host's disk (os.tmpdir(), survives a warm restart)
// > the build snapshot (the served config as of the deploy, written by a
// switch-on `next build`, web/next.config.mjs) > the shipped copy (no snapshot:
// next dev). So an "off" this host has seen holds while our server is down.
// A cold instance can still miss one thing: an "off" set after the deploy,
// while the data cache is empty and our server is down.
//
// The document is applied in process: provider fields as a records overlay
// (lib/providers/records.js setOverlay, memory only; `recordChanges` carries
// the server-only address, host routes and limits an admin changed, recheck N3), sections as the config's
// cloud layer (lib/selfheal/config.js setCloud, memory only). The engine
// (lib/pipeline/engineCore.js), ownServerIds, vmGapIds and the ranking then
// all follow the admin, as on the VM.

const fs = require('fs');
const os = require('os');
const path = require('path');

const TTL_MS = 60 * 1000;
const TIMEOUT_MS = 1500;
const DEFAULT_FILE = path.join(os.tmpdir(), 'chitram-web-host-config.json');
// Served keys that are not provider config: never laid into the config layer.
const NOT_SECTIONS = new Set(['providers', 'revision', 'routes', 'deviceRepair', 'tmdb', 'recordChanges']);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** A served document worth applying: an object with a `providers` list and a version not older than ours. */
function validDoc(doc) {
    if (!isObj(doc) || !Array.isArray(doc.providers)) return false;
    const shipped = Number(require('../providers/records').configVersion) || 0;
    return !(Number(doc.version) < shipped);
}

/** Overlay rows for the shipped records from the served `providers` list. */
function overlayRows(doc) {
    const records = require('../providers/records');
    const out = [];
    for (const p of doc.providers) {
        if (!isObj(p) || typeof p.id !== 'string') continue;
        const base = records.shippedOf(p.id);
        // Custom providers run on the VM only (no source is served): not own here.
        if (!base) continue;
        const changes = { schemaVersion: records.SCHEMA_VERSION };
        if (['on', 'off', 'testing'].includes(p.state)) changes.state = p.state;
        if (p.order === null || (typeof p.order === 'number' && Number.isFinite(p.order))) changes.order = p.order;
        changes.favourite = p.favourite === true;
        // Admin surface and proxy switches, merged so fields the served list leaves out stay as shipped.
        if (isObj(p.surfaces)) changes.surfaces = { ...base.surfaces, ...pickBools(p.surfaces, ['web', 'apk']) };
        if (isObj(p.needsProxy)) changes.needsProxy = { ...base.needsProxy, ...pickBools(p.needsProxy, ['web', 'apk']) };
        Object.assign(changes, serverFields(doc.recordChanges, base.id));
        out.push({ id: base.id, changes, isCustom: false, revision: 0, updatedBy: 'served-config', updatedAt: null, deletedAt: null });
    }
    return out;
}
/**
 * Review N11: a record the VM lists as `{ changed: true }` (it has secrets, so its changed fields are
 * never served) differs from the shipped copy here in ways this host cannot see. It is a gap: the VM
 * answers for it (lib/web/ownStreams.js notOwnBecause). Cleared when a document without it is applied.
 */
let stale = new Set();
function changedOnly(all, id) {
    return isObj(all) && isObj(all[id]) && all[id].changed === true;
}
/** True when the served document says this record changed on our server in fields it does not serve. */
function changedOnServer(id) {
    return stale.has(String(id || '').toLowerCase());
}
/** The admin's address, host routes and limits of one record from `recordChanges`; a field of the wrong shape is left out. */
function serverFields(all, id) {
    const c = isObj(all) && isObj(all[id]) ? all[id] : {};
    const out = {};
    if (isObj(c.source)) out.source = c.source;
    if (Array.isArray(c.hostRoutes)) out.hostRoutes = c.hostRoutes;
    if (isObj(c.limits)) out.limits = c.limits;
    return out;
}
function pickBools(o, keys) {
    return Object.fromEntries(keys.filter((k) => typeof o[k] === 'boolean').map((k) => [k, o[k]]));
}
function sectionsOf(doc) {
    return Object.fromEntries(Object.entries(doc).filter(([k]) => !NOT_SECTIONS.has(k)));
}

let applied = null;
/**
 * Lay a served document over the engine's records and config, in memory.
 * null restores the shipped copy. A document equal to the applied one changes nothing.
 */
function applyServedConfig(doc) {
    const key = doc ? JSON.stringify(doc) : null;
    if (key === applied) return;
    const records = require('../providers/records');
    const { shared } = require('../selfheal/config');
    // Not a config section: only the lookups' key, used when this host has none of its own.
    require('../../utils/tmdbKey').setServedTmdbKey(doc && isObj(doc.tmdb) ? doc.tmdb.apiKey : null);
    stale = new Set(doc && isObj(doc.recordChanges)
        ? Object.keys(doc.recordChanges).filter((id) => changedOnly(doc.recordChanges, id) && records.shippedOf(id)).map((id) => id.toLowerCase())
        : []);
    if (!doc) {
        records.setOverlay([]);
        shared.setCloud(null);
    } else {
        records.setOverlay(overlayRows(doc));
        shared.setCloud(sectionsOf(doc));
    }
    applied = key;
}

function readFile(file) {
    try {
        const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
        return saved && validDoc(saved.doc) ? saved : null;
    } catch { return null; }
}
function readSnapshot(file) {
    if (!file) return null;
    try {
        const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
        return validDoc(doc) ? doc : null;
    } catch { return null; }
}
function writeFile(file, doc, at) {
    try {
        const tmp = `${file}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify({ at, doc }));
        fs.renameSync(tmp, file);
    } catch { /* memory still holds it; the file is a cold-start aid only */ }
}

/**
 * origin     the VM (API_ORIGIN); its /api/resolve-config is read
 * ttlMs      how long one answer is used before asking again
 * timeoutMs  the longest a request waits for the VM; then the last seen state stands
 * file       the last seen answer on this host's disk
 * snapshotFile  the served config as of the deploy (build snapshot), or null
 */
function createHostConfig({ origin = process.env.API_ORIGIN, fetchImpl = (...a) => globalThis.fetch(...a), ttlMs = TTL_MS,
    timeoutMs = TIMEOUT_MS, file = DEFAULT_FILE, now = Date.now, log = console.log, apply = applyServedConfig,
    snapshotFile = null } = {}) {
    const url = origin ? `${String(origin).replace(/\/+$/, '')}/api/resolve-config` : null;
    let last = null;         // { doc, at } of the newest answer seen
    let source = 'shipped';
    let askedAt = -Infinity;
    let inflight = null;

    function use(doc, at, from) {
        last = { doc, at };
        source = from;
        apply(doc);
    }

    async function ask() {
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), timeoutMs);
        try {
            // next.revalidate: Next's data cache keeps the last good answer, shared by every
            // instance on Vercel; with our server down it serves that one (stale) instead of failing.
            // Outside Next the field is ignored. Globals are read at call time: Next patches fetch late.
            const res = await fetchImpl(url, { headers: { accept: 'application/json' }, signal: ctl.signal,
                next: { revalidate: Math.max(1, Math.round(ttlMs / 1000)) } });
            if (!res.ok) throw new Error(`status ${res.status}`);
            const doc = await res.json();
            if (!validDoc(doc)) throw new Error('not a served config, or older than the shipped one');
            return doc;
        } finally { clearTimeout(timer); }
    }

    async function refreshNow() {
        askedAt = now();
        try {
            if (!url) throw new Error('no API_ORIGIN');
            const doc = await ask();
            const at = now();
            use(doc, at, 'served');
            writeFile(file, doc, at);
            return;
        } catch (e) {
            if (last) {
                if (source === 'served') source = 'memory';
                log(`[host-config] served config unreachable (${e.message}): keeping the last seen one (${source})`);
                return;
            }
            const saved = readFile(file);
            if (saved) {
                use(saved.doc, saved.at, 'file');
                log(`[host-config] served config unreachable (${e.message}): using the last seen one from ${file}`);
                return;
            }
            const snap = readSnapshot(snapshotFile);
            if (snap) {
                use(snap, null, 'build');
                log(`[host-config] served config unreachable (${e.message}): using the build snapshot`);
                return;
            }
            source = 'shipped';
            log(`[host-config] served config unreachable (${e.message}): shipped copy`);
        }
    }

    /** Make sure the applied config is at most ttlMs old. One ask at a time; never throws. */
    function refresh() {
        if (inflight) return inflight;
        if (now() - askedAt < ttlMs) return Promise.resolve();
        inflight = refreshNow().finally(() => { inflight = null; });
        return inflight;
    }

    function current() { return { source, at: last ? last.at : null, doc: last ? last.doc : null }; }

    return { refresh, current };
}

module.exports = { createHostConfig, applyServedConfig, overlayRows, changedOnServer };
