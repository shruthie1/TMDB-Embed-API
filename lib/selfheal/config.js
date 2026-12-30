'use strict';
// Provider config in three layers, merged per read:
//
//   built-in  routes/resolve-config.json (repo)
//     < remote  RESOLVE_CONFIG_URL (fetched; last good kept in data/)
//     < cloud   Supabase Chitram configuration (SQLite last-good cache)
//     < heals   verified provider state (SQLite + JSON compatibility mirror)
//
// Providers read through cfg(provider, field, fallback) at call time, so a
// refresh needs no restart. Today's constants are the `fallback`: with no
// remote and no heal every provider behaves exactly as before.
//
// A heal records the remote value it replaced (`over`). When the remote value
// of that field changes, the heal is dropped: a human edit wins over an old
// heal. A value of the wrong type (compared to the fallback) falls to the
// layer below, the same rule ResolveConfig.kt uses.
//
// Admin settings (2026-12-26, Providers page): a shipped provider's address,
// path or time limit set by an admin (lib/providers/records adminSettings)
// sits above cloud and remote and below heals:
//   built-in < remote < cloud < admin < heals
// remoteField() answers the admin value first, so the existing heal rules
// apply to it as to any human edit: a heal made over another value is dropped
// when the admin saves (a human edit wins over an older heal), and a heal
// proven after the save records the admin value as `over` and wins until the
// admin edits again. docs/provider-architecture.md section 1, "Which value wins".
// With no admin setting every read and the snapshot are unchanged.
//
// An admin test of unsaved settings runs in a child process of its own
// (lib/providers/testChild.js), never in this one.
//
// No timer here; the caller schedules refresh(). Spec:
// docs/superpowers/specs/2026-11-21-provider-selfheal-design.md section 1.

const fs = require('fs');
const path = require('path');

const TIMEOUT_MS = 4000;
const DEFAULT_TTL_SEC = 21600;
const records = require('../providers/records');
// The provider field a healed base (utils/upstreamBase.js) goes in front of,
// when not `bases`: record heal.baseField.
const baseField = records.live(() => records.mapOf((r) => r.heal.baseField));
// Review I4: /api/resolve-config serves a heal only for a provider the APK
// resolves on the device, and only its host list. Never mapple (owner rule:
// no server-side heal for mapple). Keys and paths stay on the server.
// Source: record heal.servedToApk.
const servedHostHeals = records.live(() => new Set(records.idsWhere((r) => r.heal.servedToApk)));
// Review M5: remote host lists are https only and short. netmirror.domains
// may not grow past the built-in count (CLAUDE.md #5: no newtv sweeps).
const MAX_LIST = 10;
// Record heal.servedFields (wave 1 K10): healed fields served to the apps by
// the snapshot. origin: a public base. hex64List: 64-hex values, lowercased,
// healed first, then the served list, deduped, at most `max` (1 to 8).
const HEX64 = /^[a-f0-9]{64}$/i;
const SERVED_SHAPES = Object.freeze(['origin', 'hex64List']);
const SERVED_MAX = 8;
/** Why a record's heal.servedFields is refused, or null. */
function servedFieldsError(list) {
    if (!Array.isArray(list) || list.length < 1 || list.length > 4) return 'heal.servedFields: 1 to 4 entries';
    for (const [i, e] of list.entries()) {
        if (!isObj(e) || typeof e.field !== 'string' || !/^[a-zA-Z][a-zA-Z0-9]{0,39}$/.test(e.field)) return `heal.servedFields.${i}.field: a config field name`;
        if (!SERVED_SHAPES.includes(e.shape)) return `heal.servedFields.${i}.shape: one of 'origin', 'hex64List'`;
        if (e.shape === 'hex64List' ? !(Number.isInteger(e.max) && e.max >= 1 && e.max <= SERVED_MAX) : e.max !== undefined) return `heal.servedFields.${i}.max: 1 to ${SERVED_MAX}, only with hex64List`;
        if (Object.keys(e).some((k) => !['field', 'shape', 'max'].includes(k))) return `heal.servedFields.${i}: only field, shape, max`;
    }
    return null;
}
const servedFields = records.live(() => records.mapOf((r) => (r.heal && r.heal.servedFields !== undefined ? r.heal.servedFields : undefined)));
// Record heal.growCapped: list fields a remote may not grow.
const growCapped = records.live(() => records.mapOf((r) => r.heal.growCapped));
// App path repairs (client self-heal 2026-12-26, lib/selfheal/deviceRepair.js):
// a shared repair of a record heal.deviceFields field is served to apps, as a
// heal over the built-in, remote, cloud and admin values. Only heals made by
// a device repair (how `device-repair ...`), and none in DEVICE_REPAIRS=off.
const deviceRepair = () => require('./deviceRepair');

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const same = (a, b) => JSON.stringify(a === undefined ? null : a) === JSON.stringify(b === undefined ? null : b);

function kindOf(v) {
    if (v === null || v === undefined) return 'none';
    if (Array.isArray(v)) {
        if (v.length && v.every((x) => typeof x === 'string')) return 'string[]';
        return 'array';
    }
    return typeof v; // string | number | boolean | object
}

// True when v may stand in for fallback. A fallback list of strings needs a
// non-empty list of strings; an empty fallback list takes any array.
function typeOk(v, fallback) {
    if (v === null || v === undefined) return false;
    if (fallback === undefined || fallback === null) return true;
    const fk = kindOf(fallback);
    const vk = kindOf(v);
    if (fk === 'string[]') return vk === 'string[]';
    if (fk === 'array') return Array.isArray(v);
    if (fk === 'object') return isObj(v);
    return fk === vk;
}

function readJson(file) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
        if (e.code !== 'ENOENT') console.warn(`[selfheal-config] unreadable ${file}: ${e.message}`);
        return null;
    }
}

function writeAtomic(file, obj) {
    try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const tmp = `${file}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
        fs.renameSync(tmp, file);
        return true;
    } catch (e) {
        console.warn(`[selfheal-config] could not write ${file}: ${e.message}`);
        return false;
    }
}

const looksUrl = (x) => typeof x === 'string' && /^[a-z]+:\/\//i.test(x);
const httpsOnly = (x) => {
    if (looksUrl(x)) return /^https:\/\//i.test(x);
    if (isObj(x)) return Object.values(x).every((v) => !looksUrl(v) || /^https:\/\//i.test(v));
    return true;
};
const hasUrl = (x) => looksUrl(x) || (isObj(x) && Object.values(x).some(looksUrl));

/**
 * Trim every host list in a remote doc: https entries only, at most MAX_LIST
 * (GROW_CAPPED lists: at most the built-in count). Logs `remote trim`.
 */
function sanitizeRemote(d, builtin) {
    for (const [provider, sec] of Object.entries(d)) {
        if (!isObj(sec)) continue;
        for (const [field, list] of Object.entries(sec)) {
            if (!Array.isArray(list) || !list.some(hasUrl)) continue;
            const b = isObj(builtin) && isObj(builtin[provider]) ? builtin[provider][field] : null;
            const cap = (growCapped()[provider] || []).includes(field)
                ? (Array.isArray(b) ? b.length : MAX_LIST)
                : MAX_LIST;
            const kept = list.filter(httpsOnly).slice(0, cap);
            if (kept.length !== list.length) {
                console.warn(`[selfheal-config] remote trim ${provider}.${field} ${list.length}->${kept.length} (https only, cap ${cap})`);
                sec[field] = kept;
            }
        }
    }
    return d;
}

/**
 * builtin  object, or a path read on each snapshot/cfg (mtime-cached)
 * url      remote JSON; null/empty = no fetch
 * fetch    fetch(url, { signal }) -> { ok, status, text() }
 * file     last good remote copy on disk
 * onDropHeal(provider, field)  called when a remote edit drops a heal
 */
function createConfig({ builtin, url = null, fetch: fetchFn, file = null, onDropHeal = null, timeoutMs = TIMEOUT_MS, admin = null } = {}) {
    // admin() -> { all: { provider: { field } }, served: { provider: { field } } } (records.adminSettings)
    const adminDoc = () => { try { return (admin && admin()) || null; } catch { return null; } };
    function adminField(provider, field) {
        const a = adminDoc();
        const sec = a && a.all && a.all[provider];
        return sec && Object.prototype.hasOwnProperty.call(sec, field) ? sec[field] : undefined;
    }
    let remote = null; // last good remote doc
    let fileTried = false;
    let heals = {};
    const warnedType = new Set();
    let builtinCache = { mtimeMs: -1, doc: {} };

    // cfg() falls back to the code constants on a broken built-in file;
    // snapshot() throws so /api/resolve-config answers 500 (review M3).
    function builtinDoc(strict = false) {
        if (isObj(builtin)) return builtin;
        if (typeof builtin !== 'string') return {};
        try {
            const st = fs.statSync(builtin);
            if (st.mtimeMs !== builtinCache.mtimeMs) {
                const doc = readJson(builtin);
                builtinCache = { mtimeMs: st.mtimeMs, doc: isObj(doc) ? doc : {}, bad: !isObj(doc) };
                if (!isObj(doc)) console.warn(`[selfheal-config] built-in unreadable ${builtin}`);
            }
        } catch (e) {
            if (builtinCache.mtimeMs === -1) console.warn(`[selfheal-config] built-in missing ${builtin}: ${e.message}`);
            builtinCache = { mtimeMs: -2, doc: {}, bad: true };
        }
        if (strict && builtinCache.bad) throw new Error(`built-in config unreadable: ${builtin}`);
        return builtinCache.doc;
    }

    // Review M1: the last good copy counts only while a remote URL is set. A
    // stale file in data/ never changes a "no remote" deploy.
    function loadLastGood() {
        if (fileTried || !file || !url) return;
        fileTried = true;
        const d = readJson(file);
        if (isObj(d) && !remote && (Number(d.version) || 0) >= (Number(builtinDoc().version) || 0)) {
            remote = sanitizeRemote(d, builtinDoc());
            console.log(`[selfheal-config] last-good loaded version ${d.version} from ${file}`);
        }
    }

    async function refresh() {
        loadLastGood();
        if (!url) return { ok: false, why: 'no-url' };
        const f = fetchFn || globalThis.fetch;
        let res;
        try {
            res = await f(url, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: 'application/json' } });
        } catch (e) {
            console.warn(`[selfheal-config] remote keep-last-good fetch ${e.message}`);
            return { ok: false, why: 'fetch' };
        }
        if (!res.ok) {
            console.warn(`[selfheal-config] remote keep-last-good http ${res.status}`);
            return { ok: false, why: 'http' };
        }
        let d;
        try { d = JSON.parse(await res.text()); } catch (e) {
            console.warn(`[selfheal-config] remote keep-last-good parse ${e.message}`);
            return { ok: false, why: 'parse' };
        }
        if (!isObj(d)) {
            console.warn('[selfheal-config] remote keep-last-good parse not an object');
            return { ok: false, why: 'parse' };
        }
        const v = Number(d.version) || 0;
        const last = Math.max(Number(builtinDoc().version) || 0, remote ? Number(remote.version) || 0 : 0);
        if (v < last) {
            console.warn(`[selfheal-config] remote keep-last-good older version ${v} < ${last}`);
            return { ok: false, why: 'older' };
        }
        remote = sanitizeRemote(d, builtinDoc());
        if (file) writeAtomic(file, remote);
        console.log(`[selfheal-config] remote ok version ${v}`);
        return { ok: true };
    }

    let cloud = null;
    function setCloud(doc) {
        if (isObj(doc) && Number(doc.version) < Number(builtinDoc().version)) return false;
        cloud = isObj(doc) ? sanitizeRemote(JSON.parse(JSON.stringify(doc)), builtinDoc()) : null;
        return true;
    }
    function remoteField(provider, field) {
        const a = adminField(provider, field);
        if (a !== undefined) return a;
        if (cloud && isObj(cloud[provider]) && cloud[provider][field] !== undefined) return cloud[provider][field];
        return remote && isObj(remote[provider]) ? remote[provider][field] : undefined;
    }

    // The heal for provider.field, or undefined. Drops it when the remote
    // value it replaced has changed since.
    function healField(provider, field) {
        const h = heals[provider] && heals[provider].fields && heals[provider].fields[field];
        if (!h) return undefined;
        // Review I2: a field heal expires with its TTL (upstreamBase TTL_MS).
        if (h.expiresAt && Date.now() >= Number(h.expiresAt)) return undefined;
        // Review M2: only a loaded remote doc can drop a heal. A missing or
        // failed remote keeps it.
        // An admin setting counts as a loaded human value too (2026-12-26).
        if ((remote !== null || cloud !== null || adminField(provider, field) !== undefined) && !same(h.over, remoteField(provider, field))) {
            delete heals[provider].fields[field];
            console.warn(`[selfheal-config] drop-heal ${provider}.${field} (remote changed)`);
            if (onDropHeal) { try { onDropHeal(provider, field); } catch { /* store logs its own */ } }
            return undefined;
        }
        return h;
    }

    function pick(layer, provider, field, v, fallback) {
        if (v === undefined || v === null) return undefined;
        if (typeOk(v, fallback)) return v;
        const k = `${layer}:${provider}.${field}`;
        if (!warnedType.has(k)) {
            warnedType.add(k);
            console.warn(`[selfheal-config] skip-type ${layer} ${provider}.${field} (${kindOf(v)}, want ${kindOf(fallback)})`);
        }
        return undefined;
    }

    function cfg(provider, field, fallback) {
        loadLastGood();
        const h = healField(provider, field);
        let v = pick('heal', provider, field, h && h.value, fallback);
        if (v !== undefined) return v;
        v = pick('remote', provider, field, remoteField(provider, field), fallback);
        if (v !== undefined) return v;
        const b = builtinDoc();
        v = pick('builtin', provider, field, isObj(b[provider]) ? b[provider][field] : undefined, fallback);
        if (v !== undefined) return v;
        return fallback;
    }

    function snapshot() {
        loadLastGood();
        const b = builtinDoc(true);
        const out = JSON.parse(JSON.stringify(b || {}));
        for (const [k, v] of Object.entries({ ...(remote || {}), ...(cloud || {}) })) {
            if (isObj(v) && isObj(out[k])) out[k] = { ...out[k], ...v };
            else out[k] = JSON.parse(JSON.stringify(v));
        }
        const adm = adminDoc();
        const served = (adm && adm.served) || {};
        for (const [k, v] of Object.entries(served)) {
            if (isObj(v) && Object.keys(v).length) out[k] = { ...(isObj(out[k]) ? out[k] : {}), ...JSON.parse(JSON.stringify(v)) };
        }
        for (const provider of Object.keys(heals)) {
            if (provider === 'mmhub') {
                const h = healField(provider, 'site');
                if (h && typeof h.value === 'string' && /^https:\/\//.test(h.value)) {
                    out.mmhub = { ...(out.mmhub || {}), site: h.value };
                }
                continue;
            }
            // Record heal.servedFields (wave 1 K10): only these fields, by shape.
            // Example: a rotated seal secret (scripts/hubcloud-secret-discover.js
            // setField) and a proven player-host move (redirectMove) reach the
            // app's own resolve.
            const sf = servedFields()[provider];
            if (sf !== undefined && !servedFieldsError(sf)) {
                for (const f of sf) {
                    const h = healField(provider, f.field);
                    if (f.shape === 'origin') {
                        if (h && typeof h.value === 'string' && require('../mmhub/publishedSources').publicBase(h.value) === h.value) {
                            out[provider] = isObj(out[provider]) ? out[provider] : {};
                            out[provider][f.field] = h.value;
                        }
                        continue;
                    }
                    const hex = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && HEX64.test(x)).map((x) => x.toLowerCase()) : []);
                    const healed = hex(h && h.value);
                    if (!healed.length) continue;
                    out[provider] = isObj(out[provider]) ? out[provider] : {};
                    out[provider][f.field] = [...new Set([...healed, ...hex(out[provider][f.field])])].slice(0, f.max);
                }
                continue;
            }
            const devFields = deviceRepair().fieldsOf(provider);
            if (devFields.length && deviceRepair().mode() !== 'off') {
                for (const field of devFields) {
                    const h = healField(provider, field);
                    if (!h || typeof h.value !== 'string' || !deviceRepair().isDeviceHow(h.how) || deviceRepair().repairPathError(field, h.value)) continue;
                    out[provider] = isObj(out[provider]) ? out[provider] : {};
                    out[provider][field] = h.value;
                }
            }
            if (!servedHostHeals().has(provider)) continue;
            const entry = heals[provider] || {};
            const hostField = baseField()[provider] || 'bases';
            const h = healField(provider, hostField);
            if (h) {
                out[provider] = isObj(out[provider]) ? out[provider] : {};
                out[provider][hostField] = h.value;
            }
            // A host heal made over another first address than the admin's: the
            // admin's wins, as providers read it (utils/upstreamBase getBase seed rule).
            const adminHosts = served[provider] && served[provider][baseField()[provider] || 'bases'];
            const adminFirst = Array.isArray(adminHosts) && adminHosts.length ? (typeof adminHosts[0] === 'string' ? adminHosts[0] : adminHosts[0] && adminHosts[0].api) : null;
            const overAdmin = adminFirst && entry.base && String(entry.base.seed || '').replace(/\/+$/, '') !== String(adminFirst).replace(/\/+$/, '');
            const base = !overAdmin && entry.base && !entry.base.legacy && (!entry.base.expiresAt || Date.now() < Number(entry.base.expiresAt)) && entry.base.base;
            if (typeof base === 'string' && base) {
                const f = baseField()[provider] || 'bases';
                out[provider] = isObj(out[provider]) ? out[provider] : {};
                const list = Array.isArray(out[provider][f]) ? out[provider][f] : [];
                // A `mirrors` base field (record heal.baseField) holds { api, player } pairs.
                if (f === 'mirrors') {
                    if ((!entry.base.seed || list[0]?.api === entry.base.seed) && typeof entry.base.player === 'string' && /^https:\/\//.test(entry.base.player)) {
                        out[provider][f] = [{ api: base, player: entry.base.player }, ...list.filter((x) => x && typeof x.api === 'string' && typeof x.player === 'string' && x.api !== base)];
                    }
                } else if (list.every((x) => typeof x === 'string')) {
                    out[provider][f] = [base, ...list.filter((x) => x.replace(/\/+$/, '') !== base)];
                }
            }
        }
        // prewarm.md: `<provider>.prewarm` (details-page on-device resolve in the APK)
        // passes through from built-in/remote as a boolean only; anything else is
        // dropped, and the APK then uses its built-in default for that section
        // (ResolveConfig.kt DEFAULT_PREWARM). Heals never set it.
        for (const sec of Object.values(out)) {
            if (isObj(sec) && 'prewarm' in sec && typeof sec.prewarm !== 'boolean') delete sec.prewarm;
        }
        return out;
    }

    function setHeals(map) { heals = isObj(map) ? JSON.parse(JSON.stringify(map)) : {}; }

    function ttlMs() {
        const t = Number((remote && remote.ttlSec) || builtinDoc().ttlSec) || DEFAULT_TTL_SEC;
        return Math.max(60, t) * 1000;
    }

    // Test seam: install a remote doc as if fetched (null clears it).
    function _setRemote(d) { remote = isObj(d) ? d : null; fileTried = true; }

    /** Copies of the remote and cloud docs (an admin test's child process starts from them). */
    function layers() { return JSON.parse(JSON.stringify({ remote, cloud })); }

    return { cfg, snapshot, refresh, setHeals, setCloud, ttlMs, remoteField, adminField, layers, _setRemote };
}

// Module default instance: the repo built-in file, RESOLVE_CONFIG_URL, and
// the last good copy in data/.
const DEFAULT_BUILTIN = path.join(__dirname, '..', '..', 'routes', 'resolve-config.json');
const DEFAULT_FILE = path.join(__dirname, '..', '..', 'data', 'resolve-config.remote.json');
const shared = createConfig({
    builtin: DEFAULT_BUILTIN,
    url: process.env.RESOLVE_CONFIG_URL || null,
    file: process.env.RESOLVE_CONFIG_FILE || DEFAULT_FILE,
    onDropHeal: (p, f) => { try { require('../../utils/upstreamBase').dropField(p, f, 'remote-edit'); } catch { /* not wired */ } },
    admin: () => records.adminSettings(),
});

let restored = false;
function restoreHeals() {
    if (restored) return;
    restored = true;
    try { shared.setHeals(require('../../utils/upstreamBase').allFields()); }
    catch (e) { restored = false; console.warn(`[selfheal-config] restore failed: ${e.message}`); }
}
let timer = null;
// Fetch now and every ttlSec. unref'd: never holds the process open.
function start() {
    if (timer) return;
    restoreHeals();
    require('./cloudConfig').start();
    // Repair history push/pull/expiry sweep and the daily learning copy
    // (2026-12-23). Both are unref'd timers off the resolve path; with no
    // Supabase credentials they only keep the local SQLite tables.
    try { require('./history').history().start(); } catch (e) { console.warn(`[selfheal-config] history start failed: ${e.message}`); }
    try { require('./learningShare').shared().start(); } catch (e) { console.warn(`[selfheal-config] learning share start failed: ${e.message}`); }
    // App path repairs: hourly end/prune, daily renewal (lib/selfheal/deviceRepair.js). unref'd.
    try { require('./deviceRepair').deviceRepair().start(); } catch (e) { console.warn(`[selfheal-config] device repair start failed: ${e.message}`); }
    const tick = () => {
        shared.refresh().catch((e) => console.warn(`[selfheal-config] refresh failed ${e.message}`))
            .finally(() => { timer = setTimeout(tick, shared.ttlMs()); timer.unref?.(); });
    };
    tick();
}

module.exports = {
    createConfig, typeOk, start, sanitizeRemote, servedFieldsError, get SERVED_HOST_HEALS() { return servedHostHeals(); }, get BASE_FIELD() { return baseField(); }, get GROW_CAPPED() { return growCapped(); }, MAX_LIST,
    cfg: (...args) => { restoreHeals(); return shared.cfg(...args); }, snapshot: () => { restoreHeals(); return shared.snapshot(); }, refresh: shared.refresh,
    setHeals: shared.setHeals, ttlMs: shared.ttlMs, shared,
};
