'use strict';
// Fold a parsed device-event batch (lib/events/schema.js) into existing state.
//
//   play      store.recordPlayback (source_stats) and store.putAudioEvidence
//             (audio_evidence). Only `langOk:true` + `wantLang` is stored:
//             device-grade, positive only, and it can only name a track
//             nothing trusted names (mp4AudioProbe.applyEvidence).
//             `heardLangs` is never stored (review 2 2026-12-19 N1: one
//             anonymous event could otherwise rename or null a Telugu track).
//             `langOk:false` is never stored as a refutation.
//             One ok and one fail per hour per IP + title + provider are
//             written (a failure also evicts the cached row), and one IP
//             writes at most PLAY_PER_IP_PER_DAY plays a day (N2).
//   provider  the DEVICE dimension (device_provider_stats), at most one
//             outcome per hour per IP + provider (review 2 N5). Never
//             recordProviderOutcome: in lib/runtime/metrics.js a hit clears the
//             server breaker and a timeout or skip counts toward tripping it,
//             even with countsTowardBreaker=false.
//   heal      a hint only. vidrift and vidbolt hosts are offered to the next
//             heal run (lib/selfheal/titlePage.offer); providers/registry.js
//             adopts a candidate only after validate + titleProven /
//             proof.titleProof. Mapple stays device-only (owner rule): recorded.
//             `field: "paths"` (client self-heal 2026-12-26): an app path
//             repair, judged by lib/selfheal/deviceRepair.js offer().
//   provider  also feeds the app failure window (deviceRepair
//             noteProviderEvent), behind the same hourly gate.
//
// Every event id is marked in event_seen first; a write failure unmarks it so
// the device retry lands.

const { MAX_AGE_MS } = require('./schema');

const FAIL_WINDOW_MS = 3600000;
const PRUNE_EVERY_MS = 3600000;
const MAX_FAIL_KEYS = 20000;
const NET_PER_HOUR = 4; // provider or heal events per network (IPv4 /24, IPv6 /64) and provider an hour: see netTake
// Review 2 2026-12-19 N2: one IP writes at most this many plays a day. A
// request through the Vercel rewrite (many viewers behind few egress IPs,
// apiServer eventsRateLimit) gets SHARED_FACTOR times as many.
const PLAY_PER_IP_PER_DAY = 500;
const SHARED_FACTOR = 10;
const DAY_MS = 86400000;

/**
 * Per-IP play budget, shared by /api/events and /api/playback-report.
 * Memory only; no IP is stored. take(ip, at, {shared}) -> false when spent.
 */
/**
 * A play that worked without the language it was meant for: the row's own
 * tags lack the preferred language (prefOk false, PREFERRED_AUDIO_LANGUAGE,
 * default Telugu), or the tracks read on the device lack the language asked
 * for (langOk false), whatever that language is (review home-rows 2026-12-19
 * 3b: a Hindi request with no Hindi track is not a play "in hi").
 * Unknown (null) is not "without": an untagged row still confirms.
 * `preferred` is kept for callers; the langOk rule no longer depends on it.
 */
// eslint-disable-next-line no-unused-vars
function playedWithoutPreferred(ok, prefOk, langOk, wantLang, preferred = process.env.PREFERRED_AUDIO_LANGUAGE || 'Telugu') {
    if (ok !== true) return false;
    if (prefOk === false) return true;
    return langOk === false && Boolean(wantLang);
}

function createPlayGuard({ perDay = PLAY_PER_IP_PER_DAY, maxKeys = MAX_FAIL_KEYS } = {}) {
    const spent = new Map(); // ip -> { since, n }
    return {
        take(ip, at, { shared = false } = {}) {
            const key = String(ip || 'unknown');
            let e = spent.get(key);
            if (!e || at - e.since >= DAY_MS) {
                if (!e && spent.size >= maxKeys) {
                    for (const [k, v] of spent) if (at - v.since >= DAY_MS) spent.delete(k);
                    if (spent.size >= maxKeys) spent.delete(spent.keys().next().value);
                }
                e = { since: at, n: 0 };
                spent.set(key, e);
            }
            if (e.n >= perDay * (shared ? SHARED_FACTOR : 1)) return false;
            e.n++;
            return true;
        },
    };
}
const records = require('../providers/records');
// Device heal provider -> the heal run that consumes titlePage offers: a record with
// heal.titlePageOffers, found by its id or by a name installed apps send for it (heal.deviceNames).
const namesOf = (r) => (r.heal && Array.isArray(r.heal.deviceNames) ? r.heal.deviceNames.map(String) : []);
const offerTargets = records.live(() => new Map(records.all()
    .filter((r) => r.heal && r.heal.titlePageOffers === true)
    .flatMap((r) => [r.id, ...namesOf(r)].map((n) => [n, r.id]))));

// Device-only names the APK may send that are not a registry file (records heal.deviceNames).
const deviceOnly = records.live(() => new Set(records.all().flatMap(namesOf)));

// Review 2026-12-19 finding 4: provider and heal events name a provider the
// server knows, or they are rejected (the endpoint is open; an arbitrary name
// would grow device_provider_stats / device_heal_hint without bound).
function registryProvider(name) {
    if (deviceOnly().has(name)) return true;
    try { return require('../../providers/registry').listProviders().some((p) => p.name === name); } catch { return false; }
}

/**
 * timer: (fn, ms) => handle, the prune timer seam (default setInterval,
 * unref'd); false for none. knownProvider: name -> bool allow-list.
 */
function createEventIngest({ store, evict = () => {}, offerHeal = () => {}, now = Date.now, log = console.log,
    knownProvider = registryProvider, timer = setInterval, playGuard = createPlayGuard(), plays = null, repairs = null } = {}) {
    // App path repairs and the failure window (lib/selfheal/deviceRepair.js).
    const rep = () => repairs || require('../selfheal/deviceRepair').deviceRepair();
    const lastFail = new Map(); // ip|kind|title|provider -> at (memory only, no IP is stored)
    let prunedAt = 0;

    function prune(at = now()) {
        prunedAt = at;
        try { store().pruneEvents({ before: at - MAX_AGE_MS, at }); } catch (err) { log(`[events] prune failed: ${err.message}`); }
    }
    // Age prune on a timer as well as on traffic: a quiet hour still prunes.
    if (timer) {
        const h = timer(() => prune(), PRUNE_EVERY_MS);
        if (h && typeof h.unref === 'function') h.unref();
    }

    const failCounts = (ip, e, at) => onceAnHour(`${ip}|${e.ok ? 'ok' : 'fail'}|${e.type}:${e.tmdbId}:${e.season}:${e.episode}|${e.provider}`, at);
    function onceAnHour(key, at) {
        const prev = lastFail.get(key);
        if (prev != null && at - prev < FAIL_WINDOW_MS) return false;
        if (lastFail.size >= MAX_FAIL_KEYS) {
            for (const [k, t] of lastFail) if (at - t >= FAIL_WINDOW_MS) lastFail.delete(k);
            if (lastFail.size >= MAX_FAIL_KEYS) lastFail.delete(lastFail.keys().next().value);
        }
        lastFail.set(key, at);
        return true;
    }

    // Per-network budget (IPv4 /24, IPv6 /64) for direct provider and heal
    // events, on top of the per-IP gates. 4 an hour per network and provider:
    // a home with a phone, a TV and a tablet, or a few users behind one
    // carrier /24, still land (each address is already once an hour), while
    // one host rotating IPv6 addresses in its /64 counts as at most 4.
    // Relayed (x-vercel-id) traffic is skipped here: the relay shares a few
    // egress networks, and its events add no device repair evidence anyway.
    const netSpent = new Map(); // net|kind|provider -> { since, n } (memory only)
    function netTake(ip, kind, provider, at) {
        const key = `${require('../selfheal/titlePage').reporterNet(ip)}|${kind}|${provider}`;
        let e = netSpent.get(key);
        if (!e || at - e.since >= FAIL_WINDOW_MS) {
            if (!e && netSpent.size >= MAX_FAIL_KEYS) {
                for (const [k, v] of netSpent) if (at - v.since >= FAIL_WINDOW_MS) netSpent.delete(k);
                if (netSpent.size >= MAX_FAIL_KEYS) netSpent.delete(netSpent.keys().next().value);
            }
            e = { since: at, n: 0 };
            netSpent.set(key, e);
        }
        if (e.n >= NET_PER_HOUR) return false;
        e.n++;
        return true;
    }

    function applyPlay(s, e, ip, at, shared) {
        const title = { tmdbId: e.tmdbId, type: e.type, season: e.season, episode: e.episode };
        const counts = failCounts(ip, e, at);
        const wantsEvidence = Boolean(e.identity && e.wantLang && e.langOk === true);
        if (!counts && !wantsEvidence) return 'fail_window';
        if (!playGuard.take(ip, at, { shared })) return 'ip_cap';
        const r = { ...title, provider: e.provider, mediaIdentity: e.identity, ok: e.ok, reason: e.reason,
            startupMs: e.startupMs, waitMs: e.waitMs, stallCount: e.stallCount, stallMs: e.stallMs,
            recoveryCount: e.recoveryCount, device: null, connection: e.connection,
            // source_stats.audio_lang has always been the language asked for.
            audioLang: e.wantLang,
            noPreferred: playedWithoutPreferred(e.ok, e.prefOk, e.langOk, e.wantLang) };
        // A shorter copy refused only because the same-name lookup was
        // unsettled is no proof against the file (filmIdentity.unsettledRefusal).
        if (counts && require('../media/filmIdentity').unsettledRefusal(r)) {
            log(`[events] play unsettled ${e.type}/${e.tmdbId} ${e.provider} - same-name state not found, not stored`);
            return 'unsettled';
        }
        if (counts) s.recordPlayback(r);
        if (wantsEvidence) {
            // Review 2026-12-19 finding 1 and review 2 N1: langOk is computed
            // on the device from track TAGS (EventQueue.kt langOk), and this
            // endpoint is open. So only a true for the wanted language is
            // stored, marked by:'device': positive only, and it can never
            // change or clear a label (CLAUDE.md rule 1). heardLangs are not
            // stored at all.
            s.putAudioEvidence({ ...title, provider: e.provider, mediaIdentity: e.identity, lang: e.wantLang,
                source: 'manifest', detail: { by: 'device' } });
        }
        if (!e.ok && counts) evict(r);
        return counts ? 'applied' : 'fail_window';
    }

    function applyHeal(s, e, ip, shared) {
        if (e.field === 'paths') {
            // The status is kept with the hint; a store failure rejects the event (store_failed) so the app resends.
            const status = !shared && !netTake(ip, 'heal', e.provider, now()) ? 'net_window' : rep().offer(e, { ip, shared });
            s.recordDeviceHealHint({ provider: e.provider, field: 'paths', value: JSON.stringify(e.paths), status });
            log(`[events] heal paths ${e.provider} ${Object.keys(e.paths).join(',')} ${status}`);
            return status;
        }
        const target = offerTargets().get(e.provider);
        const status = target && !shared ? 'offered' : 'recorded';
        s.recordDeviceHealHint({ provider: e.provider, field: e.field, value: e.value, status });
        // The reporter lets titlePage require a second, distinct reporter
        // before an offer is ever checked (review 2 N4).
        // A relayed request (x-vercel-id) is no reporter: the relay leaves from
        // many IPs and the header is client-set (review 2026-12-26).
        if (target && !shared) offerHeal(target, e.value, { reporter: ip });
        log(`[events] heal hint ${e.provider} ${e.field}=${e.value} ${status}`);
        return status;
    }

    /** Apply a parseBatch() result. Returns { accepted, duplicates, rejected }. */
    return function ingest(parsed, { ip = 'unknown', shared = false } = {}) {
        const s = store();
        const at = now();
        if (at - prunedAt >= PRUNE_EVERY_MS) prune(at);
        let accepted = 0;
        let duplicates = 0;
        const rejected = [];
        const kinds = {};
        const dropped = {};
        // appVersion and resolvePath are logged, not stored (no events table holds raw events).
        const paths = {};
        const versions = {};
        const tally = (m, k) => { m[k || '-'] = (m[k || '-'] || 0) + 1; };
        for (const item of parsed.items) {
            if (item.error) { rejected.push({ i: item.i, id: item.id, error: item.error }); continue; }
            const e = item.event;
            tally(versions, e.appVersion);
            if (e.kind === 'play') tally(paths, e.resolvePath);
            if ((e.kind === 'provider' || e.kind === 'heal') && !knownProvider(e.provider)) {
                rejected.push({ i: item.i, id: e.id, error: 'unknown_provider' });
                continue;
            }
            if (!s.markEventSeen(e.id, at)) { duplicates++; continue; }
            try {
                let how = 'applied';
                if (e.kind === 'play') {
                    how = applyPlay(s, e, ip, at, shared);
                    // A device whose UI froze during this play (lib/plays/jank.js): one line.
                    const jank = require('../plays/jank').jankLine(e);
                    if (jank) log(`[events] play ${e.type}/${e.tmdbId} ${e.provider}${jank} app=${parsed.envelope.app || '-'} dev=${parsed.envelope.dev || '-'}`);
                    // A failed play: one line with the device's reason, so APK and web
                    // failures can be read from the VM log (reason is URL-masked by schema).
                    if (e.ok === false) log(`[events] play-fail ${e.type}/${e.tmdbId}${e.season ? ` S${e.season}E${e.episode}` : ''} ${e.provider} reason="${String(e.reason || 'unknown').replace(/["\r\n]/g, ' ')}" path=${e.resolvePath || '-'} app=${e.appVersion || parsed.envelope.app || '-'} dev=${parsed.envelope.dev || '-'}`);
                    // Play counts (lib/plays/counter.js): one session outcome, not
                    // one report. Counted even past the report guard (ip_cap):
                    // the counter has its own per-IP new-session budget (review
                    // 2026-12-19 M2). A count failure never rejects the event.
                    if (plays) {
                        try { plays.recordEvent(e, { ip, app: parsed.envelope.app, shared }); } catch (err) { log(`[plays] count failed: ${err.message}`); }
                    }
                }
                else if (e.kind === 'provider') {
                    // A device resolver that failed: one line with its note (not gated).
                    if (e.outcome === 'error' || e.outcome === 'timeout') log(`[events] provider-fail ${e.provider} outcome=${e.outcome}${e.tmdbId ? ` tmdb=${e.tmdbId}` : ''} note="${String(e.note || '-').slice(0, 120).replace(/["\r\n]/g, ' ')}" app=${e.appVersion || parsed.envelope.app || '-'} dev=${parsed.envelope.dev || '-'}`);
                    // Review 2 N5: one outcome per hour per IP + provider, so
                    // one client cannot bury a provider in the device ranking.
                    if (onceAnHour(`${ip}|provider|${e.provider}`, at) && (shared || netTake(ip, 'provider', e.provider, at))) {
                        s.recordDeviceProviderOutcome({ provider: e.provider, outcome: e.outcome, ms: e.ms, note: e.note });
                        // The app failure window (client self-heal 5.1): never rejects the event.
                        try { rep().noteProviderEvent({ provider: e.provider, outcome: e.outcome, fail: e.fail || null, note: e.note, ip, shared }); }
                        catch (err) { log(`[events] fail window ${e.provider} failed: ${err.message}`); }
                    } else how = 'provider_window';
                    // Selfheal F: the device's drop account. Stored as the
                    // latest apk account per provider (one row, overwritten),
                    // so it needs no hourly gate; shown beside the server's.
                    if (e.drops) {
                        try {
                            const da = require('../selfheal/dropAccount');
                            da.record(da.fromEvent(e.provider, e.drops, e.tmdbId), { source: 'apk', store: s, log });
                        } catch (err) { log(`[events] drops ${e.provider} failed: ${err.message}`); }
                    }
                } else applyHeal(s, e, ip, shared);
                if (how === 'ip_cap' || how === 'provider_window') dropped[how] = (dropped[how] || 0) + 1;
                accepted++;
                kinds[e.kind] = (kinds[e.kind] || 0) + 1;
            } catch (err) {
                try { s.unmarkEventSeen(e.id); } catch { /* the retry is then a duplicate */ }
                log(`[events] ${e.kind} ${e.id} write failed: ${err.message}`);
                rejected.push({ i: item.i, id: e.id, error: 'store_failed' });
            }
        }
        log(`[events] batch app=${parsed.envelope.app || '-'} dev=${parsed.envelope.dev || '-'} cfgRev=${parsed.envelope.cfgRev || '-'} `
            + `accepted=${accepted} ${Object.entries(kinds).map(([k, n]) => `${k}=${n}`).join(' ')} duplicates=${duplicates} rejected=${rejected.length}`
            + (rejected.length ? ` why=${Object.entries(rejected.reduce((m, r) => { m[r.error] = (m[r.error] || 0) + 1; return m; }, {})).map(([k, n]) => `${k}:${n}`).join(',')}` : '')
            + Object.entries(dropped).map(([k, n]) => ` ${k}=${n}`).join('')
            + (Object.keys(paths).length ? ` path=${Object.entries(paths).map(([k, n]) => `${k}:${n}`).join(',')}` : '')
            + (Object.keys(versions).length ? ` appv=${Object.entries(versions).map(([k, n]) => `${k}:${n}`).join(',')}` : '')
            // A wrong device clock, corrected by schema.js: how far off, and how many events.
            + (parsed.clock ? ` clock=${parsed.clock.offMs > 0 ? '+' : ''}${Math.round(parsed.clock.offMs / 60000)}m fixed=${parsed.clock.fixed}` : ''));
        return { accepted, duplicates, rejected };
    };
}

module.exports = { createEventIngest, createPlayGuard, playedWithoutPreferred, registryProvider, FAIL_WINDOW_MS, offerTargets, PLAY_PER_IP_PER_DAY };
