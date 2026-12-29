'use strict';
// Provider canary (provider self-heal Task 7). Owner rules 2026-11-21: the
// canary drives auto-heal only. No alerts, no admin page, no notifications.
//
// The API process calls tick() every 10 min (timer unref'd). Each tick runs at
// most ONE provider: the enabled, non-excluded one whose next_due_at is the
// oldest and already due. Due rule (2026-12-19, heal ledger lib/selfheal/ledger.js):
//   pass                       +6 h
//   fail (not throttle)        the ledger back-off: 30 min, 1 h, 2 h ... 24 h
//   fail blocked               the back-off, at least +6 h
//   throttle | quota           the provider's Retry-After window, else back-off
//   partial (rows came back)   +30 min, not a failed heal
//   ledger state healing       due now (verify the applied heal)
// Never probed inside a Retry-After window (lib/runtime/metrics throttledUntil).
// Six failed heals in a row quarantine the provider (out of the request
// fan-out); the canary keeps probing it and one pass brings it back.
//
// A run: the provider's own resolve (the same registry path as a user
// request, so the same tagging) on its validation title: UPSTREAM.verifyTitle
// when it names one (RRR 579974 for vidrift, vidrock, onetouchtv: measured
// 0 rows on Inception, ledger I3), else Inception 27205. castletv,
// multimovies and vidrock also run Krack 784572. telugu_ok records whether a
// Telugu-tagged row came back on a Telugu title (579974, 784572); null when no
// Telugu title ran.
// Fail: classify, route by classify.js healRoute (the request path's rule):
// host|path -> heal(name,'host'), key -> heal(name,'key'), drift and wait ->
// no heal. Re-run the validation title once if a heal was applied; the
// ledger says ok only when that rerun passes.
//
// Never run: netmirror (CLAUDE.md #5: zero canary requests), mapple
// (APK-only, the VM is Cloudflare-blocked) and, since 2026-12-20, vaplayer
// (APK-only; 111 of 111 VM runs failed). The APK_ONLY_ON_VM path below stays
// for a provider put back in the canary: 6 h cadence, no heal.
// Its failure keeps its own class; only a Cloudflare or rateLimited answer
// (classify `blocked`) is recorded `blocked` (spec section 4, review I2),
// because `blocked` turns the server path off for APK callers (serveSkip).
//
// Logs (greppable): `[canary] run|pass|fail|heal|rerun|telugu|skip|idle|error`.

const HEALTHY_MS = 6 * 60 * 60 * 1000;
const FAILING_MS = 30 * 60 * 1000;
const TICK_MS = 10 * 60 * 1000;
// vaplayer (review 2026-12-20): 111 of 111 VM runs failed "no apiToken on
// the player page"; it resolves on the device only and nothing in the
// fan-out reads its VM result, so the VM canary no longer runs it.
// The sets and SECOND_TITLE below come from each record's `checks`
// (lib/providers/records.json): canary false, canaryOnDeviceOnly, teluguTitles,
// secondTitle, runtime. The reasons stay here.
const records = require('../providers/records');
// Live lists (records.live): they follow admin changes.
const excluded = records.live(() => new Set(records.idsWhere((r) => !r.checks.canary)));
const apkOnlyOnVm = records.live(() => new Set(records.idsWhere((r) => r.checks.canaryOnDeviceOnly === true)));
const teluguExtra = records.live(() => new Set(records.idsWhere((r) => r.checks.teluguTitles)));
const KRACK = '784572';
const INCEPTION = '27205';
// 1709391: the HubCloud canary title (the hubcloud record in lib/providers/records.json);
// its row lists Telugu, so telugu_ok is read there too (review 2026-12-20).
const TELUGU_TITLES = new Set(['579974', KRACK, '1709391']);
// A second mainstream title, run only when the validation title came back
// empty. ShowsSt check 2026-12-19: HTTP 200 JSON source:null for Inception on
// 27 canary runs (Dec 12..18) while the upstream served other titles; prod
// logs Dec 12..19 show 634649 (Spider-Man: No Way Home) 3 passes, 0 nulls.
// Both titles source:null (notListed) is "upstream empty": not drift, not a
// host move, no heal. At most 2 upstream resolves per tick.
const secondTitle = records.live(() => Object.freeze(records.mapOf((r) => r.checks.secondTitle)));
// A5 (VM 2026-11-22): a wrong-cut castletv row on Krack (102m vs 154m) failed
// 5 plays while the canary passed: it checked rows only. Providers here get
// each row's duration checked against the TMDB runtime, with the client's
// rule (android PlayPolicy.runtimeVerdict, RUNTIME_MIN_RATIO 0.82). A wrong
// cut is not a host move: kind drift, rule runtime, no heal, next +6 h.
// insertunit/vidout: keyed by IMDb id / a community catalogue, so a wrong
// mapping is a real risk (2026-11-24).
const runtimeChecked = records.live(() => new Set(records.idsWhere((r) => r.checks.runtime)));
const RUNTIME_MIN_RATIO = 0.82;
const RUNTIME_MAX_ROWS = 6;
/** 'ok' | 'mismatch' | 'unknown', the client's rule. */
function runtimeVerdict(seconds, runtimeMin) {
    if (!(Number(seconds) > 0) || !(Number(runtimeMin) > 0)) return 'unknown';
    return seconds / 60 >= runtimeMin * RUNTIME_MIN_RATIO ? 'ok' : 'mismatch';
}
// Two levels for a film (android PlayPolicy.lengthVerdict with strict off, web
// runtimeCheck.lengthVerdict): from 0.6 of the runtime, and at least 40 min (or
// 0.6 x runtime for a film under 40 min), up to 0.82 is a shorter copy, kept.
// Leo 949229: every Telugu copy is 0.66. Below that floor: wrong film.
const SHORTER_MIN_RATIO = 0.6;
const SHORTER_FLOOR_MIN = 40;
/** 'ok' | 'shorter' | 'mismatch' | 'unknown' for a film. */
function filmLengthVerdict(seconds, runtimeMin) {
    const v = runtimeVerdict(seconds, runtimeMin);
    if (v !== 'mismatch') return v;
    const min = seconds / 60;
    const floor = Math.min(SHORTER_FLOOR_MIN, runtimeMin * SHORTER_MIN_RATIO);
    return min >= floor && min >= runtimeMin * SHORTER_MIN_RATIO ? 'shorter' : 'mismatch';
}
const { healRoute } = require('./classify');
// Selfheal D (2026-12-19): a row list is not proof of media. The canary reads
// real media bytes (TS 0x47, fMP4 ftyp/moof, MP4 ftyp; lib/media/segmentVerify)
// for the first row of each variant, at most CANARY_BYTES_MAX per run, so one
// run costs at most 6 small segment reads. VidBolt 1384528 (2026-12-19) passed
// on rows while every kept row's segments answered 403.
const CANARY_BYTES_MAX = 6;
function variantOf(row) { return String((row && (row.variant || row.title)) || 'default'); }
// Our own filters dropped rows the upstream listed (lib/selfheal/dropAccount).
function oursDropped(drops) {
    if (!drops) return false;
    if (drops.state === 'dropped-all') return true;
    try {
        const { reasonClass } = require('./dropAccount');
        return Object.keys(drops.drops || {}).some((r) => reasonClass(r) === 'ours');
    } catch { return false; }
}

function isTelugu(row) {
    let canon;
    try { canon = require('../../utils/streamSchema').canonicalLanguage; } catch { canon = (v) => v; }
    const te = (v) => v && canon(String(v)) === 'Telugu';
    return Boolean(row) && ((Array.isArray(row.languages) && row.languages.some(te))
        || (Array.isArray(row.audio) && row.audio.some((a) => a && (te(a.language) || te(a.name)))));
}

/**
 * providers(): [{ name, enabled, verifyTitle?, resolve(tmdbId) -> rows }]
 * store: utils/store.js (canaryGet/canaryAll/canaryPut)
 * classify(input) -> kind; explain-style input { message, status }
 * heal(name, kind) -> { applied, how }
 * recordOutcome(name, 'hit')
 */
function createCanary({ providers, store, classify, explain, heal, recordOutcome, now = Date.now, log = (l) => console.warn(l), rowSeconds = null, runtimeMinutes = null, ledger = null, throttledUntil = () => null, bytes = null, variants = null }) {
    let inFlight = false;
    const saidOnce = new Set();
    const once = (line) => { if (!saidOnce.has(line)) { saidOnce.add(line); log(line); } };
    const why = explain || ((input) => ({ kind: classify(input), rule: 'classify' }));
    // The heal ledger (lib/selfheal/ledger.js): back-off, verified ok, quarantine.
    const L = ledger || require('./ledger').createLedger({ store, now, log });
    const waitUntil = (name) => { try { return Number(throttledUntil(name)) || 0; } catch { return 0; } };

    function titlesFor(p) {
        const primary = String((p.verifyTitle && p.verifyTitle.tmdbId) || INCEPTION);
        return { primary, extra: teluguExtra().has(p.name) && primary !== KRACK ? [KRACK] : [] };
    }

    // Due time: the canary row's next_due_at; a ledger "healing" provider is
    // due now (verify the applied heal); never inside the provider's
    // Retry-After window (2026-12-19 audit item 4).
    function pick() {
        const t = now();
        const due = [];
        for (const p of providers()) {
            if (excluded().has(p.name)) { once(`[canary] skip ${p.name} (excluded)`); continue; }
            if (!p.enabled) { once(`[canary] skip ${p.name} (disabled)`); continue; }
            const row = store.canaryGet(p.name);
            let at = row && row.next_due_at != null ? Number(row.next_due_at) : -Infinity;
            const l = L.get(p.name);
            if (l.state === 'healing') at = Math.min(at, Number(l.last_attempt_at) || t);
            const tu = waitUntil(p.name);
            if (tu > t) { at = Math.max(at, tu); once(`[canary] skip ${p.name} (throttled until ${new Date(tu).toISOString()})`); }
            if (at <= t) due.push({ p, at });
        }
        due.sort((a, b) => a.at - b.at || a.p.name.localeCompare(b.p.name));
        return due.length ? due[0].p : null;
    }

    async function attempt(p, tmdbId) {
        try {
            const rows = await p.resolve(tmdbId);
            const list = Array.isArray(rows) ? rows : [];
            const drops = (rows && rows.drops) || null;
            if(rows?.upstreamError)return {ok:false,kind:'down',rule:'partial',rows:list,drops,message:`incomplete answer for ${tmdbId}`};
            if (list.length) return { ok: true, rows: list, drops };
            // Selfheal A: the upstream listed rows and our own filters kept no
            // usable one. Not upstream-empty, not a dead provider, no heal.
            if (drops && drops.state === 'dropped-all') {
                return { ok: false, kind: 'drift', rule: 'dropped-all', drops, message: `dropped-all for ${tmdbId}: upstream listed ${drops.found}, kept ${drops.kept}, usable ${drops.usable}` };
            }
            // Review M1: the registry deadline answers [] with timedOut.
            if (rows && rows.timedOut) return { ok: false, kind: 'down', rule: 'timeout', message: `provider deadline for ${tmdbId}` };
            return { ok: false, kind: 'drift', rule: 'empty', message: `0 rows for ${tmdbId}`, notListed: Boolean(rows && rows.notListed === true) };
        } catch (e) {
            // A linked provider whose child failed (e.failedProvider, review
            // 2026-12-26 F2): the child's own canary judges the child. For
            // the parent it is 'partial': no heal, no ledger fail, never a
            // quarantine.
            const child = e && typeof e.failedProvider === 'string' && e.failedProvider !== p.name ? e.failedProvider : null;
            if (child) return { ok: false, kind: 'down', rule: 'partial', rows: [], failedProvider: child, message: `child ${child} failed for ${tmdbId}: ${String(e.message || e).slice(0, 240)}` };
            const r = why({ message: e && e.message, status: e && e.status, base: e && e.hostFailure === true });
            return { ok: false, kind: r.kind, rule: r.rule, message: String((e && e.message) || e).slice(0, 300) };
        }
    }

    // A title fails when every row whose duration could be read is a wrong
    // cut. One wrong-cut row beside right-length rows is a catalogue fact the
    // client already filters (PlayPolicy.runtimeVerdict), not a broken
    // provider: prod 2026-11-24..12-19 castletv failed every run on Krack
    // row 2 (99m vs 154m) beside rows 0-1 (151m) while serving 490 of 492
    // requests. A provider mapping the title to the wrong film fails all rows.
    // A duration that cannot be read is logged and skipped, never a fail.
    async function runtimeCheck(p, rowsByTitle) {
        if (!runtimeChecked().has(p.name) || !rowSeconds || !runtimeMinutes) return null;
        for (const [id, rows] of rowsByTitle) {
            const want = await runtimeMinutes(id).catch(() => null);
            if (!(want > 0)) { log(`[canary] runtime ${p.name} ${id} unknown (no TMDB runtime)`); continue; }
            const seen = new Set();
            const list = rows.filter((r) => r && r.url && !seen.has(r.url) && seen.add(r.url)).slice(0, RUNTIME_MAX_ROWS);
            let okRows = 0;
            const wrong = [];
            for (let i = 0; i < list.length; i++) {
                let secs = null;
                try { secs = await rowSeconds(list[i]); } catch (e) { log(`[canary] runtime ${p.name} ${id} row${i} unknown (${String(e && e.message).slice(0, 80)})`); continue; }
                const v = runtimeVerdict(secs, want);
                log(`[canary] runtime ${p.name} ${id} row${i} ${v} ${secs ? Math.round(secs / 60) : '-'}m vs ${want}m`);
                if (v === 'ok') okRows++;
                if (v === 'mismatch') wrong.push({ i, m: Math.round(secs / 60) });
            }
            if (wrong.length && !okRows) {
                return { ok: false, kind: 'drift', rule: 'runtime', message: `runtime mismatch: ${wrong.length} of ${wrong.length} rows (${wrong[0].m}m vs ${want}m) title=${id} row=${wrong[0].i}` };
            }
            if (wrong.length) log(`[canary] wrong-cut ${p.name} ${id} ${wrong.length} of ${wrong.length + okRows} rows (${wrong.map((w) => `row${w.i} ${w.m}m`).join(', ')} vs ${want}m); pass`);
        }
        return null;
    }

    // Selfheal D: real media bytes for the first row of each variant, at
    // most CANARY_BYTES_MAX reads. Records each variant in the learned book.
    async function byteCheck(p, title, rows) {
        if (!bytes) return null;
        const groups = new Map();
        for (const r of rows) {
            if (!r || !r.url) continue;
            const v = variantOf(r);
            if (!groups.has(v)) groups.set(v, r);
        }
        const out = [];
        for (const [v, row] of [...groups].slice(0, CANARY_BYTES_MAX)) {
            let verdict;
            try { verdict = (await bytes(row)) || { ok: false, reason: 'no verdict' }; } catch (e) { verdict = { ok: false, reason: String((e && e.message) || e).slice(0, 120) }; }
            const slow = !verdict.ok && /timeout|timed out|abort|network|reset|econn|socket/i.test(String(verdict.reason || ''));
            if (verdict.ok) log(`[canary] bytes ${p.name} ${title} ${v} ok container=${verdict.container || '-'}`);
            else log(`[canary] bytes ${p.name} ${title} ${v} ${slow ? 'slow' : 'fail'} reason=${String(verdict.reason || '-').slice(0, 120)}`);
            if (variants && row.variant) {
                try {
                    if (verdict.ok) variants.ok(p.name, row.variant, `canary bytes ${verdict.container || 'ok'}`);
                    else if (slow) variants.slow(p.name, row.variant, String(verdict.reason || 'slow'));
                    else variants.fail(p.name, row.variant, String(verdict.reason || 'refused'));
                } catch (e) { log(`[canary] error ${p.name} variant book ${e.message}`); }
            }
            out.push({ variant: v, ok: Boolean(verdict.ok), slow, reason: verdict.reason || null });
        }
        return out;
    }

    // Selfheal B/D: the main path gave nothing that plays. Ask every variant
    // once (p.explore, no segment reads), then read bytes for each answering
    // variant. A working variant the main path missed is promoted.
    async function exploreMissed(p, title) {
        if (typeof p.explore !== 'function') return null;
        let rows = [];
        try { rows = (await p.explore(title)) || []; } catch (e) { log(`[canary] explore ${p.name} ${title} error ${String(e && e.message).slice(0, 120)}`); return null; }
        log(`[canary] explore ${p.name} ${title} variants=${[...new Set(rows.map(variantOf))].join(',') || '-'}`);
        if (!rows.length) return null;
        const checks = (await byteCheck(p, title, rows)) || rows.map((r) => ({ variant: variantOf(r), ok: true }));
        const good = checks.find((c) => c.ok);
        if (!good) return null;
        if (variants) { try { variants.promote(p.name, good.variant, `canary explore: media bytes on ${title}`); } catch (e) { log(`[canary] error ${p.name} promote ${e.message}`); } }
        log(`[canary] variant-missed ${p.name} ${good.variant} title=${title}: the main path kept nothing, this variant serves media; promoted`);
        return { ok: false, kind: 'drift', rule: 'dropped-all', message: `variant-missed: ${good.variant} serves media on ${title}; main path kept nothing` };
    }

    async function runOne(p) {
        const { primary, extra } = titlesFor(p);
        const prev = store.canaryGet(p.name) || { runs: 0, fails: 0 };
        const startedAt = now();
        log(`[canary] run ${p.name} titles=${[primary, ...extra].join(',')}`);
        let res = await attempt(p, primary);
        let healHow = prev.heal_how || null;
        let healAt = prev.heal_at || null;
        let kind = res.ok ? null : res.kind;
        const apkOnly = apkOnlyOnVm().has(p.name);
        // How this run's heal went: null (none ran), 'recorded' (the heal run
        // wrote the ledger itself: a host rediscover), 'applied', 'none'.
        let healed = null;
        let title = primary;
        const second = !res.ok && res.rule === 'empty' ? (p.secondTitle || secondTitle()[p.name] || null) : null;
        if (second) {
            log(`[canary] empty ${p.name} title=${primary}${res.notListed ? ' (source null)' : ''}; trying ${second}`);
            const r2 = await attempt(p, second);
            if (r2.ok) {
                res = r2; title = second; kind = null;
            } else if (res.notListed && r2.notListed) {
                res = { ok: false, kind: 'empty', rule: 'upstream-empty', message: `upstream empty: answered with no source for ${primary} and ${second}` };
                kind = 'empty';
                log(`[canary] upstream-empty ${p.name} titles=${primary},${second} (no drift, no heal)`);
            } else {
                res = r2; title = second; kind = r2.kind;
            }
        }
        // Selfheal D: rows came back; read media bytes per variant. No
        // playable variant while our own filters dropped rows = dropped-all
        // (no heal, no failed heal); otherwise the upstream refused media.
        if (res.ok) {
            const checks = await byteCheck(p, title, res.rows);
            if (checks && checks.length && !checks.some((c) => c.ok)) {
                const allSlow = checks.every((c) => c.slow);
                const first = checks[0];
                res = oursDropped(res.drops)
                    ? { ok: false, kind: 'drift', rule: 'dropped-all', drops: res.drops, message: `dropped-all: ${checks.length} variant(s) without media (${first.variant}: ${first.reason}); upstream listed ${res.drops.found}, we dropped ${Object.entries(res.drops.drops || {}).map(([k, n]) => `${k}:${n}`).join(',')}` }
                    : { ok: false, kind: allSlow ? 'down' : 'drift', rule: allSlow ? 'slow' : 'refused', rows: res.rows, message: `no media bytes from ${checks.length} variant(s) (${first.variant}: ${first.reason})` };
                kind = res.kind;
            }
        }
        if (!res.ok && (res.rule === 'empty' || res.rule === 'upstream-empty' || res.rule === 'dropped-all' || res.rule === 'refused')) {
            const missed = await exploreMissed(p, title);
            if (missed) { res = missed; kind = missed.kind; }
        }
        if (!res.ok) {
            log(`[canary] fail ${p.name} kind=${res.kind} rule=${res.rule} title=${title}${apkOnly ? ' (apk-only, no heal)' : ''}${second ? ' (second title ran, no heal: 2-call cap)' : ''} msg=${res.message}`);
            // One route per failure class, shared with the request path
            // (classify.js healRoute): host, key and path heal; drift and wait never do.
            const route = healRoute({ kind: res.kind, rule: res.rule });
            if (!apkOnly && !second && (route === 'host' || route === 'key' || route === 'path')) {
                const healKind = route === 'key' ? 'key' : 'host';
                const before = L.get(p.name).attempts;
                let h = { applied: false };
                try { h = (await heal(p.name, healKind)) || { applied: false }; } catch (e) {
                    log(`[canary] heal ${p.name} ${healKind} error ${e.message}`);
                }
                log(`[canary] heal ${p.name} ${healKind} applied=${Boolean(h.applied)}${h.how ? ` how=${h.how}` : ''}`);
                healed = h.applied ? 'applied' : (L.get(p.name).attempts > before ? 'recorded' : 'none');
                if (h.applied) {
                    healHow = h.how || healKind;
                    healAt = now();
                    res = await attempt(p, primary);
                    log(`[canary] rerun ${p.name} ${res.ok ? 'pass' : `fail kind=${res.kind} rule=${res.rule}`}`);
                    if (!res.ok) kind = res.kind;
                }
            }
        }
        const rowsByTitle = new Map();
        if (res.ok) {
            rowsByTitle.set(title, res.rows);
            for (const id of extra) {
                const r = await attempt(p, id);
                if(r.ok)rowsByTitle.set(id,r.rows);
                if (!r.ok) log(`[canary] telugu ${p.name} ${id} no rows (${r.kind} ${r.rule})`);
            }
        }
        if (res.ok) {
            const bad = await runtimeCheck(p, rowsByTitle);
            if (bad) {
                log(`[canary] fail ${p.name} kind=${bad.kind} rule=${bad.rule} msg=${bad.message}`);
                res = bad;
                kind = bad.kind;
            }
        }
        const teluguRan = [...rowsByTitle.keys()].filter((id) => TELUGU_TITLES.has(id));
        const teluguOk = teluguRan.length ? (teluguRan.some((id) => rowsByTitle.get(id).some(isTelugu)) ? 1 : 0) : null;
        const t = now();
        if (res.ok) {
            try { recordOutcome(p.name, 'hit'); } catch (e) { log(`[canary] error ${p.name} recordOutcome ${e.message}`); }
            // A heal is ok only here: the failing check reran and passed.
            L.recordOk(p.name, healed === 'applied' ? 'canary-heal' : 'canary-pass');
            store.canaryPut(p.name, {
                state: 'ok', kind: null, last_run_at: startedAt, last_ok_at: t, next_due_at: t + HEALTHY_MS,
                last_error: null, telugu_ok: teluguOk ?? prev.telugu_ok ?? null, heal_how: healHow, heal_at: healAt, runs: (prev.runs || 0) + 1,
                fails: prev.fails || 0,
            });
            log(`[canary] pass ${p.name} rows=${res.rows.length} telugu_ok=${teluguOk === null ? '-' : teluguOk} next=+6h`);
            return;
        }
        // Spec section 6: vaplayer with an empty apiToken on the VM is an IP gate -> blocked.
        if (apkOnly && kind === 'token') kind = 'blocked';
        // Review 2026-12-20: a partial answer (rows came back) is 'partial',
        // not 'down', and is not counted in `fails`.
        const state = res.rule === 'dropped-all' ? 'dropped-all' : (res.rule === 'partial' ? 'partial' : kind);
        let next;
        if (res.rule === 'dropped-all' || res.rule === 'refused' || res.rule === 'slow') {
            // Selfheal A/D: the provider answered; our filter dropped what it
            // listed, or its media refused / was slow. Not a failed heal and
            // not a host move: no ledger fail, look again in 30 min.
            next = t + FAILING_MS;
            if (res.rule === 'dropped-all') log(`[canary] dropped-all ${p.name} title=${title} (no heal, no ledger fail): ${res.message}`);
            if (Array.isArray(res.rows) && res.rows.length && L.isQuarantined(p.name)) {
                L.recordOk(p.name, 'canary-partial');
                log(`[canary] ${res.rule} ${p.name} rows=${res.rows.length}: quarantine released`);
            }
        } else if (res.rule === 'upstream-empty') {
            // The host answered JSON for two mainstream titles: nothing to
            // heal and not a failed heal. No ledger write; re-probe in 6 h.
            next = t + HEALTHY_MS;
        } else if (apkOnly) {
            // APK-only on the VM: its own 6 h cadence, never in the ledger.
            next = t + HEALTHY_MS;
        } else if (res.rule === 'partial') {
            // Rows came back, some upstream part failed: served, not a failed heal.
            next = t + FAILING_MS;
            // Review 2 2026-12-19 N3: usable rows prove the provider serves.
            // A quarantine must end here, or a provider that always answers
            // partial (MultiMovies with an unheard VidBolt server) stays out
            // of the fan-out for good while it serves Telugu.
            if (Array.isArray(res.rows) && res.rows.length && L.isQuarantined(p.name)) {
                L.recordOk(p.name, 'canary-partial');
                log(`[canary] partial ${p.name} rows=${res.rows.length} telugu=${res.rows.some(isTelugu) ? 1 : 0}: quarantine released`);
            }
        } else if (res.rule === 'throttle' || res.rule === 'quota') {
            // The provider asked us to wait: its Retry-After window, else back-off.
            next = Number(L.recordWait(p.name, { until: waitUntil(p.name) || null, error: res.message }).next_allowed_at);
        } else {
            if (healed !== 'recorded') {
                // Review 2026-12-24: a moved upstream that this provider has no
                // heal for (hubcloud, gdmirror, cineverse read the mmhub site)
                // is not its host failing: never quarantined for it. The admin
                // page still reads the stored error as "moved".
                const ownMove = res.rule === 'moved' && healed === 'none';
                L.recordFail(p.name, { kind: ownMove ? 'drift' : kind, error: res.message, attempt: healed !== 'applied',
                    result: healed === 'applied' ? 'rerun-failed' : (healed === 'none' ? 'heal-none' : 'reverify-failed') });
            }
            next = Number(L.get(p.name).next_allowed_at) || t + FAILING_MS;
            // Blocked: requests will not fix it either; at most every 6 h.
            if (kind === 'blocked') next = Math.max(next, t + HEALTHY_MS);
        }
        store.canaryPut(p.name, {
            state, kind, last_run_at: startedAt, last_ok_at: prev.last_ok_at || null, next_due_at: next,
            last_error: res.message, telugu_ok: teluguOk === null ? (prev.telugu_ok ?? null) : teluguOk,
            heal_how: healHow, heal_at: healAt, runs: (prev.runs || 0) + 1, fails: (prev.fails || 0) + (res.rule === 'partial' ? 0 : 1),
        });
        log(`[canary] next ${p.name} state=${state} in ${Math.round((next - t) / 60000)}m${L.isQuarantined(p.name) ? ' (quarantined)' : ''}`);
    }

    async function tick() {
        if (inFlight) { log('[canary] skip tick (a run is in flight)'); return null; }
        inFlight = true;
        try {
            const p = pick();
            if (!p) { log('[canary] idle (nothing due)'); return null; }
            await runOne(p);
            return p.name;
        } catch (e) {
            log(`[canary] error ${e && e.message}`);
            return null;
        } finally {
            inFlight = false;
        }
    }

    return { tick, _pick: pick };
}

// ---- wiring (Task 8) ----

/** The /api/status `heal` object for one provider, or null with no canary row. Read-only. */
function healStatus(store, name) {
    let r = null;
    try { r = store.canaryGet(name); } catch { return null; }
    if (!r) return null;
    let l = null;
    try { l = require('./ledger').ledger().get(name); } catch { /* no ledger */ }
    return {
        state: r.state, kind: r.kind, lastOkAt: r.last_ok_at, lastRunAt: r.last_run_at, nextDueAt: r.next_due_at,
        teluguOk: r.telugu_ok === null || r.telugu_ok === undefined ? null : r.telugu_ok === 1, healHow: r.heal_how,
        lastError: r.last_error,
        ...(l ? { ledgerState: l.state, failedHeals: l.failed, quarantined: l.state === 'quarantined' } : {}),
    };
}

/**
 * True when the server should not run `name` for this caller: not a web
 * caller (the APK or an unknown one), the provider resolves on the device for
 * the APK (onDevice(name)), and its last canary said `blocked`. A canary pass
 * clears it. Logs `[canary] serve-skip <name> (blocked, apk on-device)` once
 * each time the provider enters `blocked` (not per request).
 */
const skipLogged = new Set();
function serveSkip(name, surface, store, onDevice, { newtvBlockedMs = null } = {}) {
    if (surface === 'web') return false;
    // Review 2026-12-20: the VM IP is refused by newtv (403) and the Netflix
    // mirrors, so each VM netmirror error kept the APK answer out of the
    // memo. The APK resolves NetMirror on the device; while the server's
    // newtv block holds, non-web callers skip it here. The web keeps it.
    // No newtv request is made: this reads the guard's stored block only.
    if (name === 'netmirror') {
        let blockedMs = 0;
        try { blockedMs = Number((newtvBlockedMs || require('../../utils/netmirrorGuard').guard.newtvBlockedMs)()) || 0; } catch { blockedMs = 0; }
        if (blockedMs <= 0) { skipLogged.delete(name); return false; }
        if (!skipLogged.has(name)) {
            skipLogged.add(name);
            console.warn(`[canary] serve-skip netmirror (newtv blocked ${Math.round(blockedMs / 60000)}m, apk on-device)`);
        }
        return true;
    }
    if (!onDevice(name)) return false;
    let r = null;
    try { r = store.canaryGet(name); } catch { return false; }
    if (!r || r.state !== 'blocked') { skipLogged.delete(name); return false; }
    // Review M3: one line per provider per blocked state change.
    if (!skipLogged.has(name)) {
        skipLogged.add(name);
        console.warn(`[canary] serve-skip ${name} (blocked, apk on-device)`);
    }
    return true;
}

/**
 * Start the 10-min canary timer (unref'd) in the API process. registry:
 * providers/registry.js; recordOutcome: lib/runtime/metrics
 * recordProviderOutcome. Returns the canary.
 */
function startCanary({ registry, store, recordOutcome, tickMs = TICK_MS }) {
    const { classify, explain } = require('./classify');
    const canary = createCanary({
        providers: () => registry.listProviders().map((p) => ({
            name: p.name,
            enabled: p.enabled,
            verifyTitle: typeof registry.verifyTitleOf === 'function' ? registry.verifyTitleOf(p.name) : null,
            resolve: (tmdbId) => registry.getProvider(p.name).fetch({ tmdbId: String(tmdbId), type: 'movie' }),
            explore: typeof registry.exploreOf === 'function' && registry.exploreOf(p.name)
                ? (tmdbId) => registry.exploreOf(p.name)(String(tmdbId), 'movie') : null,
        })),
        store,
        classify,
        explain,
        heal: (name, kind) => (typeof registry.healNow === 'function' ? registry.healNow(name, kind) : { applied: false }),
        recordOutcome: (name, outcome) => recordOutcome(name, outcome, 0, 1),
        // The process-wide ledger: the same rows the request path's
        // rediscover writes (utils/upstreamBase.js triggerRediscover).
        ledger: require('./ledger').ledger(),
        throttledUntil: (name) => require('../runtime/metrics').throttledUntil(name),
        // A5: 2 GETs per row at most (master + first variant, or one MP4 head).
        rowSeconds: (row) => require('./proof').hlsRowSeconds([row], require('./proof').proofFetch()),
        runtimeMinutes: (id) => require('./proof').runtimeMinutes(id),
        // Selfheal D: one segment read per variant, at most CANARY_BYTES_MAX.
        bytes: (row) => require('../media/segmentVerify').verifyOne(row, { attemptMs: 8000 }),
        variants: require('./variants').variantBook(),
    });
    const timer = setInterval(() => { canary.tick(); }, tickMs);
    timer.unref?.();
    console.warn(`[canary] start every ${Math.round(tickMs / 60000)}m (one provider per tick)`);
    return canary;
}

module.exports = { CANARY_BYTES_MAX, get SECOND_TITLE() { return secondTitle(); }, createCanary, startCanary, healStatus, serveSkip, isTelugu, runtimeVerdict, filmLengthVerdict,
    get RUNTIME_CHECK() { return runtimeChecked(); }, HEALTHY_MS, FAILING_MS, TICK_MS,
    get EXCLUDED() { return excluded(); }, get APK_ONLY_ON_VM() { return apkOnlyOnVm(); }, get TELUGU_EXTRA() { return teluguExtra(); } };
