'use strict';
// App path repairs (client self-heal spec 2026-12-26, sections 4 and 5).
//
// An app that found a provider's renamed paths in the site's own scripts, and
// proved them with a real play, reports the set in a `heal` event with
// `field: "paths"` (lib/events/schema.js). This module decides whether the
// server shares that set with every app through /api/resolve-config.
//
//   alerts     device_fail_window (counts per provider x step x class x
//              hour). 3+ errors on 2+ reporter networks in 6 h, under 2 ok:
//              `act`; on 1 network: `watch`. Shown on the admin page only
//              (owner rule: no messages).
//   candidate  (provider, sorted path set). Reporters agree on the whole set;
//              shared fields go all or none. State in device_repair:
//              pending | shared | rejected | withdrawn | stale | conflict.
//   reporters  IPv4 /24 or IPv6 /64 (titlePage.reporterNet). A request relayed
//              by the web (x-vercel-id) counts as no network. Memory only,
//              72 h, at most 8 per candidate, 500 candidates, 3 sets per net.
//              The store keeps a count, never a network.
//   share      mode `auto` acts as review while AUTO_PROOF is false. With it:
//              2+ nets, an act path alert for the provider, no live
//              overlapping set, no server heal on the field in 24 h, no other
//              set shared in 7 days, the same set not auto-shared in 24 h.
//              Mode `review` (the default) holds everything for Accept.
//   apply      upstreamBase.setField per field, how `device-repair ...`, 7 days.
//              Served by config.snapshot() for the record's heal.deviceFields.
//              A human edit of the field (admin, remote, cloud) drops it.
//   withdraw   auto-shared sets only: 3+ path errors at a repaired step from
//              2+ nets in 2 h, ok from under 2 nets: dropField, history
//              `expired`, no 30-day block. Admin-accepted sets raise an alert.
//   renew      once a day while apps on 2+ nets report ok (not in mode off): same-value setField (no row).
//
// DEVICE_REPAIRS=off|review|auto (default review). `off` takes no new
// candidates and stops serving repairs at once (config.snapshot).
// NetMirror is denied here whatever its record says (CLAUDE.md rule 5).

const crypto = require('crypto');
const records = require('../providers/records');

// records heal.deviceRepair: 'deny' (apps never repair it) or 'app' (the app repairs it on
// its own: served deviceRepair.providers). Vaplayer joins after its page capture (spec 2.10,
// build step A8); the server already accepts its fields.
const repairOf = (r) => (r.heal && typeof r.heal.deviceRepair === 'string' ? r.heal.deviceRepair : undefined);
const denied = records.live(() => new Set(records.idsWhere((r) => repairOf(r) === 'deny')));
const appProviders = records.live(() => records.idsWhere((r) => repairOf(r) === 'app'));
const MODES = new Set(['off', 'review', 'auto']);
const MAX_FIELDS = 4;
const STEP_FIELD = Object.freeze({ session: 'sessionPath', media: 'mediaSessionPath', encrypt: 'encryptPath', watch: 'watchPath', va_src: 'vaSrcPath', generate: 'generatePath' });
const PLACEHOLDERS = Object.freeze({ watchPath: ['type', 'id'] });

const HOUR = 3600000;
const DAY = 24 * HOUR;
const REPORT_WINDOW_MS = 72 * HOUR;
const MAX_NETS = 8;
// Reporter memory bounds (review 2026-12-26): at most 500 candidate sets, and
// one network holds reporter slots in at most 3 of them. When the map is full
// a new set is refused, never an old one evicted: a flood cannot push out a
// set that already has a real reporter. Expired entries leave after 72 h.
const MAX_CANDIDATES = 500;
const MAX_SETS_PER_NET = 3;
// Ok events clear an alert, block a withdrawal or renew a repair only from 2+ networks.
const OK_MIN_NETS = 2;
// Auto share needs proof that the reporters are distinct people. Network
// counts from the anonymous /api/events endpoint are not that proof, so while
// this is false DEVICE_REPAIRS=auto acts as review (one warning is logged).
const AUTO_PROOF = false;
const ALERT_WINDOW_MS = 6 * HOUR;
const ALERT_MIN_ERRORS = 3;
const ALERT_MIN_NETS = 2;
const CLEAR_OKS = 2;
const WITHDRAW_WINDOW_MS = 2 * HOUR;
const WITHDRAW_MIN_ERRORS = 3;
const SERVER_HEAL_FRESH_MS = DAY;
const AUTO_SAME_SET_MS = DAY;
const OTHER_SET_REVIEW_MS = 7 * DAY;
const FAIL_KEEP_MS = 14 * DAY;
const REPAIR_KEEP_MS = 90 * DAY;
const REPAIR_KEEP_ROWS = 200;
const TICK_MS = HOUR;
const MAX_RECENT = 500;

const PATH_RE = /^\/[A-Za-z0-9._/{}-]{1,80}$/;
const TOKEN_SEGMENT = /^[A-Za-z0-9+/=_-]{24,}$/;
const SECRET_VALUE = /^(?![a-z]+:\/\/)[A-Za-z0-9+/=_-]{32,}$/; // lib/selfheal/history.js SECRET_VALUE
const CAPTCHA_RE = /captcha|turnstile|hcaptcha|recaptcha|just a moment|cf-mitigated|cloudflare/i;
const DOWN_RE = /timeout|timed out|reset|ENOTFOUND|ECONN|EAI_AGAIN|TLS|certificate|socket hang up/i;
const NOTE_RE = /^\s*[a-z0-9+._-]+\s+(watch|session|media|encrypt|master|va_src|player|api|generate)\b[^:]*:\s*(.*)$/i;

const deviceFields = records.live(() => records.mapOf((r) => (r.heal && Array.isArray(r.heal.deviceFields) ? r.heal.deviceFields : undefined)));
const isSecretField = (k) => { try { return require('./history').isSecret(k, ''); } catch { return true; } };
const isDeviceHow = (how) => /^device-repair\b/.test(String(how || ''));

/** The path fields an app may repair for `provider` (records heal.deviceFields). */
function fieldsOf(provider) {
    const p = String(provider || '').toLowerCase();
    if (denied().has(p)) return [];
    const f = deviceFields()[p];
    return Array.isArray(f) ? f.filter((k) => typeof k === 'string' && !isSecretField(k)) : [];
}

/** Why `v` cannot be a repaired value of `field`, or null (spec 4.2). */
function repairPathError(field, v) {
    if (typeof v !== 'string' || !PATH_RE.test(v)) return 'a path of / and letters, digits . _ - { }, up to 80';
    if (v.includes('..') || v.includes('//')) return 'no .. or //';
    if (v.split('/').some((s) => TOKEN_SEGMENT.test(s)) || SECRET_VALUE.test(v)) return 'looks like a token';
    const allowed = PLACEHOLDERS[field] || [];
    const used = [...v.matchAll(/\{([^}]*)\}/g)].map((m) => m[1]);
    if (/[{}]/.test(v.replace(/\{[^}]*\}/g, '')) || used.some((p) => !allowed.includes(p))) return 'bad placeholder';
    if (allowed.some((p) => !used.includes(p))) return `needs ${allowed.map((p) => `{${p}}`).join(', ')}`;
    return null;
}
/** `was` is only compared with the served value, so it needs a path shape, nothing more. */
function wasPathError(v) {
    return typeof v === 'string' && v.startsWith('/') && v.length <= 200 && /^[\x21-\x7e]+$/.test(v) ? null : 'not a path';
}

/**
 * { step, code, cls } from the note of an APK that sends no `fail` field
 * (2026-12 StepException format, "mapple session: HTTP 403 ...").
 */
function parseFailNote(note) {
    const m = NOTE_RE.exec(String(note || ''));
    if (!m) return { step: 'other', code: 0, cls: 'other' };
    const rest = m[2] || '';
    const h = /HTTP (\d{3})/.exec(rest);
    const code = h ? Number(h[1]) : 0;
    let cls = 'other';
    if (CAPTCHA_RE.test(rest)) cls = 'blocked';
    else if (code === 429 || /rate.?limit/i.test(rest)) cls = 'rate';
    else if (code >= 500 || (!code && DOWN_RE.test(rest))) cls = 'down';
    else if (code === 401 || code === 403 || code === 404 || code === 405) cls = 'path';
    return { step: m[1].toLowerCase(), code, cls };
}

/** DEVICE_REPAIRS, read per call: off | review | auto (default review). */
function modeFromEnv() {
    const m = String(process.env.DEVICE_REPAIRS || '').trim().toLowerCase();
    return MODES.has(m) ? m : 'review';
}

/** The served `deviceRepair` block (routes/resolveConfig.js servedDoc). */
function servedBlock(mode = modeFromEnv()) {
    if (mode === 'auto' && !AUTO_PROOF) mode = 'review';
    return { enabled: mode !== 'off', mode, providers: appProviders().filter((p) => fieldsOf(p).length) };
}

const canonical = (paths) => Object.fromEntries(Object.keys(paths).sort().map((k) => [k, paths[k]]));
const idOf = (provider, paths) => `dr-${crypto.createHash('sha256').update(`${provider}|${JSON.stringify(canonical(paths))}`).digest('hex').slice(0, 12)}`;
const parse = (s) => { try { const v = JSON.parse(s); return v && typeof v === 'object' ? v : {}; } catch { return {}; } };
const overlaps = (a, b) => Object.keys(a).some((k) => Object.prototype.hasOwnProperty.call(b, k));

function createDeviceRepair({ store = null, now = Date.now, log = (l) => console.warn(l), mode = null,
    config = null, upstream = null, history = null, autoProof = AUTO_PROOF } = {}) {
    const st = () => (store ? store() : require('../../utils/store').getStore());
    const cfg = () => config || require('./config');
    const up = () => upstream || require('../../utils/upstreamBase');
    const hist = () => history || require('./history').history();
    let warnedAuto = false;
    const modeOf = () => {
        const m = mode ? mode() : modeFromEnv();
        if (m === 'auto' && !autoProof) {
            if (!warnedAuto) { warnedAuto = true; log('[device-repair] DEVICE_REPAIRS=auto acts as review: network counts from /api/events are not proof of distinct reporters'); }
            return 'review';
        }
        return MODES.has(m) ? m : 'review';
    };
    // A request relayed by the web (x-vercel-id) is no network at all: the
    // relay leaves from many IPs, and a caller who fakes the header only
    // removes their own evidence. The APK posts to the VM directly.
    const netOf = (ip, shared) => (shared ? null : require('./titlePage').reporterNet(ip));

    // Memory only: no network ever reaches the store or a log line.
    let curHour = -1;
    const hourNets = new Map();     // provider|step|cls -> Set(net), this hour
    const windowNets = new Map();   // provider|step|cls -> Map(net -> at), 6 h
    const recent = new Map();       // provider -> [{ at, net, ok, step }]
    const reporters = new Map();    // candidate id -> Map(net -> at), 72 h, at most MAX_CANDIDATES
    const okNets = new Map();       // provider -> Map(net -> at), 24 h
    let prunedAt = 0;
    let lastRenew = 0;
    let timer = null;

    function served(provider) {
        try { const s = cfg().snapshot(); return (s && s[provider]) || {}; } catch { return {}; }
    }
    function rowOut(r) {
        if (!r) return null;
        const paths = parse(r.paths_json);
        return { id: r.id, provider: r.provider, paths, was: parse(r.was_json), state: r.state, reporters: r.reporters,
            conflict: Boolean(r.conflict), proofTitle: r.proof_title ?? null, firstAt: r.first_at, lastAt: r.last_at,
            sharedAt: r.shared_at ?? null, decidedBy: r.decided_by ?? null, live: r.state === 'shared' && isLive(r.provider, paths) };
    }
    function isLive(provider, paths) {
        return Object.keys(paths).every((k) => {
            const h = up().getField(provider, k);
            return Boolean(h) && h.value === paths[k] && isDeviceHow(h.how);
        });
    }
    // Shared rows are never pruned, so the list reads past the prune cap.
    function rows(provider = null) { return st().deviceRepairList({ provider, limit: REPAIR_KEEP_ROWS * 5 }); }
    /** Distinct networks that sent ok for `provider` in the last `ms`: memory, or one hour row if more. */
    function okNetCount(provider, at, ms) {
        const m = okNets.get(provider);
        const mem = m ? [...m.values()].filter((t) => at - t < ms).length : 0;
        let hourly = 0;
        try { for (const r of st().deviceFailSince(Math.floor((at - ms) / HOUR))) if (r.provider === provider && r.cls === 'ok') hourly = Math.max(hourly, r.nets); } catch { /* none */ }
        return Math.max(mem, hourly);
    }
    /** App failures at a shared row's steps since it was shared (2 h window): path class only. */
    function failingAfterShare(r, at) {
        const paths = parse(r.paths_json);
        const steps = new Set(Object.entries(STEP_FIELD).filter(([, f]) => f in paths).map(([s]) => s));
        const from = Math.max(Number(r.shared_at) || 0, at - WITHDRAW_WINDOW_MS);
        const win = (recent.get(r.provider) || []).filter((x) => x.at > from);
        const errs = win.filter((x) => !x.ok && x.cls === 'path' && steps.has(x.step));
        const nets = new Set(errs.map((x) => x.net)).size;
        const oks = new Set(win.filter((x) => x.ok).map((x) => x.net)).size;
        return { errors: errs.length, nets, oks, step: errs.length ? errs[errs.length - 1].step : null,
            since: errs.length ? errs[0].at : null, failing: errs.length >= WITHDRAW_MIN_ERRORS && nets >= ALERT_MIN_NETS && oks < OK_MIN_NETS };
    }
    const byAdmin = (r) => /^admin:/.test(String(r.decided_by || ''));
    function put(r) { st().deviceRepairPut(r); }

    /** A shared row whose heal is gone (TTL, a human edit, a newer heal) becomes withdrawn. */
    function reconcile(provider = null) {
        for (const r of rows(provider)) {
            if (r.state !== 'shared' || isLive(r.provider, parse(r.paths_json))) continue;
            put({ ...r, state: 'withdrawn', decided_by: 'ended: the value was replaced or expired' });
            log(`[device-repair] ${r.provider} ${r.id} ended (no longer live)`);
        }
    }

    function prune(at = now()) {
        prunedAt = at;
        try { st().deviceFailPrune(Math.floor((at - FAIL_KEEP_MS) / HOUR)); } catch (e) { log(`[device-repair] prune failed: ${e.message}`); }
        try { st().deviceRepairPrune({ before: at - REPAIR_KEEP_MS, max: REPAIR_KEEP_ROWS }); } catch { /* next time */ }
        for (const [k, m] of windowNets) { for (const [n, t] of m) if (at - t >= ALERT_WINDOW_MS) m.delete(n); if (!m.size) windowNets.delete(k); }
        for (const [k, m] of reporters) { for (const [n, t] of m) if (at - t >= REPORT_WINDOW_MS) m.delete(n); if (!m.size) reporters.delete(k); }
        for (const [k, m] of okNets) { for (const [n, t] of m) if (at - t >= DAY) m.delete(n); if (!m.size) okNets.delete(k); }
        for (const [p, list] of recent) { const keep = list.filter((e) => at - e.at < ALERT_WINDOW_MS); if (keep.length) recent.set(p, keep); else recent.delete(p); }
    }

    /**
     * One device `provider` event that passed the ingest hourly gate.
     * Writes device_fail_window and may withdraw a live repair.
     */
    function noteProviderEvent({ provider, outcome, fail = null, note = null, ip = 'unknown', shared = false } = {}) {
        if (!['ok', 'error', 'timeout'].includes(outcome)) return null;
        const net = netOf(ip, shared);
        if (!net) return null;
        const at = now();
        const hour = Math.floor(at / HOUR);
        let step = '*';
        let cls = 'ok';
        let code = 0;
        if (outcome !== 'ok') {
            const f = fail || parseFailNote(note);
            step = f.step; code = f.code;
            cls = outcome === 'timeout' && !fail ? 'down' : f.cls;
        }
        if (hour !== curHour) { hourNets.clear(); curHour = hour; }
        const key = `${provider}|${step}|${cls}`;
        if (!hourNets.has(key)) hourNets.set(key, new Set());
        hourNets.get(key).add(net);
        const row = st().deviceFailAdd({ provider, step, cls, code, hour, nets: hourNets.get(key).size });
        if (outcome !== 'ok') {
            if (!windowNets.has(key)) windowNets.set(key, new Map());
            windowNets.get(key).set(net, at);
        } else {
            if (!okNets.has(provider)) okNets.set(provider, new Map());
            okNets.get(provider).set(net, at);
        }
        const list = recent.get(provider) || [];
        list.push({ at, net, ok: outcome === 'ok', step, cls });
        if (list.length > MAX_RECENT) list.splice(0, list.length - MAX_RECENT);
        recent.set(provider, list);
        if (outcome !== 'ok') maybeWithdraw(provider, at);
        if (at - prunedAt >= HOUR) prune(at);
        return row;
    }

    /** Active app failure alerts, worst first (spec 5.1). */
    function alerts({ provider = null } = {}) {
        const at = now();
        const since = Math.floor((at - ALERT_WINDOW_MS) / HOUR);
        let list;
        try { list = st().deviceFailSince(since); } catch { return []; }
        const oks = {};
        const groups = new Map();
        for (const r of list) {
            if (provider && r.provider !== provider) continue;
            if (r.cls === 'ok') { oks[r.provider] = (oks[r.provider] || 0) + r.events; continue; }
            const k = `${r.provider}|${r.step}|${r.cls}`;
            const g = groups.get(k) || { provider: r.provider, step: r.step, cls: r.cls, errors: 0, hourNets: 0, code: 0, firstHour: r.hour, lastHour: -1 };
            g.errors += r.events;
            g.hourNets = Math.max(g.hourNets, r.nets);
            if (r.hour >= g.lastHour) { g.lastHour = r.hour; g.code = r.code || g.code; }
            g.firstHour = Math.min(g.firstHour, r.hour);
            groups.set(k, g);
        }
        const out = [];
        for (const [k, g] of groups) {
            const ok = oks[g.provider] || 0;
            if (g.errors < ALERT_MIN_ERRORS || (ok >= CLEAR_OKS && okNetCount(g.provider, at, ALERT_WINDOW_MS) >= OK_MIN_NETS)) continue;
            const live = windowNets.get(k);
            const liveNets = live ? [...live.values()].filter((t) => at - t < ALERT_WINDOW_MS).length : 0;
            const nets = Math.max(g.hourNets, liveNets);
            const first = (recent.get(g.provider) || []).filter((e) => !e.ok && e.step === g.step && e.cls === g.cls && at - e.at < ALERT_WINDOW_MS).map((e) => e.at);
            const sinceAt = first.length ? Math.min(...first) : g.firstHour * HOUR;
            out.push({ provider: g.provider, step: g.step, cls: g.cls, code: g.code, errors: g.errors, nets, ok,
                severity: nets >= ALERT_MIN_NETS ? 'act' : 'watch', since: sinceAt,
                text: `Apps: ${g.provider} fails at ${g.step}${g.code ? ` (HTTP ${g.code})` : ''} on ${nets} network${nets === 1 ? '' : 's'}` });
        }
        // An admin-accepted repair is never withdrawn by app reports: the admin is told instead.
        // That alert replaces the plain path alert for the same step (shown once).
        const repairAlerts = [];
        try {
            for (const r of rows(provider)) {
                if (r.state !== 'shared' || !byAdmin(r) || !isLive(r.provider, parse(r.paths_json))) continue;
                const f = failingAfterShare(r, at);
                if (!f.failing) continue;
                repairAlerts.push({ provider: r.provider, step: f.step, cls: 'path', code: 0, errors: f.errors, nets: f.nets, ok: f.oks,
                    severity: 'act', since: f.since, repairId: r.id,
                    text: `Apps: ${r.provider} fails at ${f.step} after the accepted repair, ${f.errors} reports on ${f.nets} networks. Check it or Undo.` });
            }
        } catch { /* store not ready */ }
        const covered = new Set(repairAlerts.map((x) => `${x.provider}|${x.step}`));
        const merged = out.filter((x) => !(x.cls === 'path' && covered.has(`${x.provider}|${x.step}`))).concat(repairAlerts);
        return merged.sort((x, y) => (x.severity === y.severity ? y.errors - x.errors : x.severity === 'act' ? -1 : 1));
    }
    const pathAlert = (provider) => alerts({ provider }).some((x) => x.severity === 'act' && (x.cls === 'path' || x.cls === 'other'));

    /** Share a row now: every field, or none. by: 'auto' | 'admin:<user>'. */
    function apply(r, by, how) {
        const paths = parse(r.paths_json);
        const keys = Object.keys(paths);
        if (keys.some((k) => hist().blocked(r.provider, k, paths[k]))) return { ok: false, status: 409, error: 'BLOCKED' };
        const at = now();
        const u = up();
        for (const k of keys) u.setField(r.provider, k, paths[k], how, undefined, { ttlMs: u.TTL_MS, evidence: { played: r.proof_title ?? null, nets: r.reporters } });
        put({ ...r, state: 'shared', shared_at: at, decided_by: by, conflict: 0, last_at: Math.max(r.last_at || 0, at) });
        for (const o of rows(r.provider)) {
            if (o.id === r.id || !overlaps(parse(o.paths_json), paths)) continue;
            if (o.state === 'shared') put({ ...o, state: 'withdrawn', decided_by: `replaced by ${r.id}` });
            else if (o.state === 'pending') put({ ...o, state: 'conflict', conflict: 1 });
        }
        log(`[device-repair] ${r.provider} shared ${keys.join(',')} (${r.id}) by ${by}`);
        return { ok: true, id: r.id, state: 'shared' };
    }

    /** The auto-share gates (spec 4.4, 4.5). Returns the offer status. */
    function decide(r) {
        if (modeOf() !== 'auto' || r.reporters < ALERT_MIN_NETS || !pathAlert(r.provider)) return r.state;
        const at = now();
        const paths = parse(r.paths_json);
        const keys = Object.keys(paths);
        const others = rows(r.provider).filter((o) => o.id !== r.id);
        if (others.some((o) => o.state === 'shared' && overlaps(parse(o.paths_json), paths) && isLive(o.provider, parse(o.paths_json)))) {
            put({ ...r, state: 'conflict', conflict: 1 });
            return 'conflict';
        }
        const serverHeal = keys.some((k) => { const h = up().getField(r.provider, k); return h && !isDeviceHow(h.how) && at - Number(h.verifiedAt || 0) < SERVER_HEAL_FRESH_MS; });
        const otherShared = others.some((o) => o.shared_at && at - o.shared_at < OTHER_SET_REVIEW_MS);
        const sameRecent = r.shared_at && r.decided_by && at - r.shared_at < AUTO_SAME_SET_MS;
        if (serverHeal || otherShared || sameRecent) return 'held';
        const done = apply(r, 'auto', `device-repair ${r.reporters} nets`);
        return done.ok ? 'shared' : 'refused';
    }

    /**
     * A parsed `heal` event with field "paths" (lib/events/ingest.js).
     * Returns the status kept with the heal hint: off | unsupported | renewed |
     * stale | refused | pending | conflict | held | shared.
     */
    function offer(e, { ip = 'unknown', shared = false } = {}) {
        const p = String(e.provider || '').toLowerCase();
        const allowed = fieldsOf(p);
        const paths = canonical(e.paths || {});
        const was = canonical(e.was || {});
        const keys = Object.keys(paths);
        if (!allowed.length || !keys.length || keys.some((k) => !allowed.includes(k))) return 'unsupported';
        if (modeOf() === 'off') return 'off';
        const at = now();
        const cur = served(p);
        const id = idOf(p, paths);
        reconcile(p);
        let r = st().deviceRepairGet(id);
        if (keys.every((k) => cur[k] === paths[k])) {
            if (r && r.state === 'shared') {
                const u = up();
                for (const k of keys) u.setField(p, k, paths[k], r.decided_by === 'auto' ? `device-repair ${r.reporters} nets` : 'device-repair admin-accepted', undefined, { ttlMs: u.TTL_MS });
            }
            return 'renewed';
        }
        const net = netOf(ip, shared);
        if (!net) return 'relayed';
        const base = r || { id, provider: p, paths_json: JSON.stringify(paths), was_json: JSON.stringify(was), state: 'pending',
            reporters: 0, conflict: 0, proof_title: e.proofTitle ?? null, first_at: at, last_at: at, shared_at: null, decided_by: null };
        if (keys.some((k) => cur[k] !== was[k])) {
            // A stale set never seen before writes no row (a flood of them must not fill the table).
            if (r && r.state === 'stale') put({ ...r, last_at: at });
            return 'stale';
        }
        if (keys.some((k) => hist().blocked(p, k, paths[k]))) return 'refused';
        if (r && r.state === 'rejected') return 'refused';
        let nets = reporters.get(id);
        if (!nets) {
            if (reporters.size >= MAX_CANDIDATES) prune(at);
            if (reporters.size >= MAX_CANDIDATES) return 'limited';
            nets = new Map();
        }
        for (const [n, t] of nets) if (at - t >= REPORT_WINDOW_MS) nets.delete(n);
        if (!nets.has(net)) {
            let held = 0;
            for (const m of reporters.values()) { const t = m.get(net); if (t != null && at - t < REPORT_WINDOW_MS) held++; }
            if (held >= MAX_SETS_PER_NET) return 'limited';
        }
        if (nets.has(net) || nets.size < MAX_NETS) nets.set(net, at);
        reporters.set(id, nets);
        const state = !r || r.state === 'stale' || r.state === 'withdrawn' ? 'pending' : r.state;
        r = { ...base, was_json: JSON.stringify(was), state, reporters: nets.size, proof_title: e.proofTitle ?? base.proof_title, last_at: at };
        put(r);
        return decide(r);
    }

    function maybeWithdraw(provider, at = now()) {
        for (const r of rows(provider)) {
            // Admin-accepted rows are never auto-withdrawn: alerts() raises an admin alert instead.
            if (r.state !== 'shared' || byAdmin(r)) continue;
            if (!isLive(provider, parse(r.paths_json))) continue;
            const f = failingAfterShare(r, at);
            if (f.failing) withdraw(r.id, `withdrawn: ${f.errors} app failures`);
        }
    }

    /** Take a shared set down with no block (a site outage must not ban the right value). */
    function withdraw(id, reason = 'withdrawn') {
        const r = st().deviceRepairGet(id);
        if (!r || r.state !== 'shared') return { ok: false, status: 409, error: 'NOT_SHARED' };
        const paths = parse(r.paths_json);
        const u = up();
        for (const [k, v] of Object.entries(paths)) {
            const h = u.getField(r.provider, k);
            if (!h || h.value !== v) continue;
            hist().record({ provider: r.provider, field: k, status: 'expired', oldValue: v, newValue: h.over ?? null, how: String(reason).slice(0, 80), key: h.verifiedAt });
            u.dropField(r.provider, k, 'withdrawn');
        }
        put({ ...r, state: 'withdrawn', decided_by: String(reason).slice(0, 60) });
        log(`[device-repair] ${r.provider} ${r.id} ${reason}`);
        return { ok: true, id, state: 'withdrawn' };
    }

    const notFound = { ok: false, status: 404, error: 'NOT_FOUND' };

    /** Admin Accept: share a pending set now; 1 reporter is enough. */
    function accept(id, { by = 'admin' } = {}) {
        const r0 = st().deviceRepairGet(id);
        if (!r0) return notFound;
        reconcile(r0.provider);
        const r = st().deviceRepairGet(id);
        if (modeOf() === 'off') return { ok: false, status: 409, error: 'MODE_OFF' };
        if (r.state === 'shared') return { ok: false, status: 409, error: 'ALREADY_SHARED' };
        if (r.state === 'rejected') return { ok: false, status: 409, error: 'REJECTED' };
        const paths = parse(r.paths_json);
        const was = parse(r.was_json);
        const cur = served(r.provider);
        if (Object.keys(paths).some((k) => cur[k] !== was[k] && cur[k] !== paths[k])) return { ok: false, status: 409, error: 'STALE' };
        return apply(r, `admin:${String(by).slice(0, 40)}`, 'device-repair admin-accepted');
    }

    /** Admin Reject: the set's values are refused for history BLOCK_MS (30 days). */
    function reject(id, { by = 'admin' } = {}) {
        const r = st().deviceRepairGet(id);
        if (!r) return notFound;
        if (!['pending', 'conflict', 'stale'].includes(r.state)) return { ok: false, status: 409, error: 'NOT_PENDING' };
        const cur = served(r.provider);
        const at = now();
        for (const [k, v] of Object.entries(parse(r.paths_json))) {
            hist().record({ provider: r.provider, field: k, status: 'undone', oldValue: v, newValue: cur[k] ?? null, how: `device-repair rejected by ${String(by).slice(0, 40)}`, key: at });
        }
        put({ ...r, state: 'rejected', decided_by: `admin:${String(by).slice(0, 40)}` });
        log(`[device-repair] ${r.provider} ${r.id} rejected by admin`);
        return { ok: true, id, state: 'rejected' };
    }

    /** Admin Undo of a shared set: upstreamBase.undo per field (the value is then blocked 30 days). */
    function undo(id, { by = 'admin' } = {}) {
        const r0 = st().deviceRepairGet(id);
        if (!r0) return notFound;
        reconcile(r0.provider);
        const r = st().deviceRepairGet(id);
        if (r.state !== 'shared') return { ok: false, status: 409, error: 'NOT_SHARED' };
        const paths = parse(r.paths_json);
        const u = up();
        for (const [k, v] of Object.entries(paths)) {
            const h = u.getField(r.provider, k);
            if (h && h.value === v) u.undo(r.provider, k, { by });
        }
        put({ ...r, state: 'withdrawn', decided_by: `undo by ${String(by).slice(0, 40)}` });
        const cur = served(r.provider);
        log(`[device-repair] ${r.provider} ${r.id} undone by admin`);
        return { ok: true, id, state: 'withdrawn', restored: Object.fromEntries(Object.keys(paths).map((k) => [k, cur[k] ?? null])) };
    }

    /** Admin view: { mode, alerts, pending, shared, history, all }. */
    function list({ provider = null } = {}) {
        served(provider || appProviders()[0]); // a snapshot runs the drop rules for human edits first
        try { reconcile(provider); } catch { /* store not ready */ }
        let all = [];
        try { all = rows(provider).map(rowOut); } catch { all = []; }
        const fieldSet = (p) => new Set(fieldsOf(p));
        const providersWith = provider ? [provider] : Object.keys(deviceFields()).filter((p) => fieldsOf(p).length);
        let history = [];
        for (const p of providersWith) {
            const f = fieldSet(p);
            try { history = history.concat(hist().list({ provider: p, limit: 200 }).filter((x) => f.has(x.field))); } catch { /* none */ }
        }
        history = history.sort((a, b) => b.at - a.at).slice(0, 200).map((x) => ({ id: x.id, provider: x.provider, status: x.status, field: x.field,
            old: x.old_value, new: x.new_value, how: x.how, proof: x.proof, at: x.at }));
        return {
            mode: modeOf(),
            alerts: alerts({ provider }),
            pending: all.filter((x) => x.state === 'pending' || x.state === 'conflict'),
            shared: all.filter((x) => x.state === 'shared'),
            history,
            all,
        };
    }

    /** Hourly: end rows whose heal is gone, prune; renew live sets while apps report ok. */
    function tick({ renew = true } = {}) {
        const at = now();
        let renewed = 0;
        try {
            served(appProviders()[0]);
            reconcile();
            if (renew && modeOf() !== 'off') {
                lastRenew = at;
                for (const r of rows()) {
                    if (r.state !== 'shared' || okNetCount(r.provider, at, DAY) < OK_MIN_NETS) continue;
                    const paths = parse(r.paths_json);
                    if (!isLive(r.provider, paths)) continue;
                    const u = up();
                    for (const [k, v] of Object.entries(paths)) {
                        const h = u.getField(r.provider, k);
                        u.setField(r.provider, k, v, h.how, undefined, { ttlMs: u.TTL_MS, ...(h.evidence ? { evidence: h.evidence } : {}) });
                    }
                    renewed++;
                }
            }
            prune(at);
        } catch (e) { log(`[device-repair] tick failed: ${e.message}`); }
        return { renewed };
    }

    function start() {
        if (timer) return;
        timer = setInterval(() => tick({ renew: now() - lastRenew >= DAY }), TICK_MS);
        timer.unref?.();
    }
    function stop() { clearInterval(timer); timer = null; }

    const stats = () => ({ candidates: reporters.size });
    return { noteProviderEvent, offer, alerts, list, accept, reject, undo, withdraw, tick, prune, start, stop, stats, mode: modeOf };
}

let inst = null;
let instStore = null;
let forced = null;
/** Process-wide instance over utils/store getStore(); rebuilt when the store is swapped (tests). */
function deviceRepair() {
    if (forced) return forced;
    const s = require('../../utils/store').getStore();
    if (!inst || instStore !== s) { if (inst) inst.stop(); inst = createDeviceRepair({ store: () => s }); instStore = s; }
    return inst;
}
/** Test seam: route deviceRepair() to `x` (null restores the default). */
function _use(x) { forced = x || null; }

module.exports = {
    createDeviceRepair, deviceRepair, _use, fieldsOf, repairPathError, wasPathError, parseFailNote, servedBlock,
    mode: modeFromEnv, isDeviceHow, idOf, appProviders, STEP_FIELD, MAX_FIELDS, denied,
    ALERT_WINDOW_MS, REPORT_WINDOW_MS, WITHDRAW_WINDOW_MS, AUTO_PROOF, MAX_CANDIDATES, MAX_SETS_PER_NET,
};
