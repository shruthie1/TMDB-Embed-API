'use strict';
// Variant exploration (false-dead review 2026-12-19,
// docs/diagnostics/2026-12-19-selfheal-false-dead.md).
//
// An upstream that offers several servers or sources (VidBolt atlas, vega,
// dracula; ShowsSt s4, s1, s3, s2, the bare route) is asked in a learned
// order, kept per provider in SQLite (lib/selfheal/storeSection.js):
//
//   order     base order, except: a promoted variant goes first, a demoted
//             one goes last. Nothing is ever skipped: a demoted variant is
//             still asked when the ones before it have nothing.
//   demote    DEMOTE_AFTER failures in a row (refused, error, null while
//             another variant answered the same title). Slow (timeout) is
//             never a failure.
//   re-probe  a demoted variant whose window ran out goes FIRST for one call,
//             then waits REPROBE_MS again. At most MAX_REPROBES_PER_CALL per
//             call, so a provider never sends more than one extra request
//             per call for re-probing. One pass restores it.
//   promote   the canary saw a variant play (media bytes) while the main path
//             missed it: it goes first until it is demoted.
//
// Every change is one greppable line: `[selfheal] variant <what> <provider> <variant> ...`.

const DEMOTE_AFTER = 3;
const REPROBE_MS = 6 * 60 * 60 * 1000;
const MAX_REPROBES_PER_CALL = 1;

const keyOf = (v) => (v == null || v === '' ? 'default' : String(v));

function createVariantBook({ store = null, now = Date.now, log = (l) => console.log(l), demoteAfter = DEMOTE_AFTER, reprobeMs = REPROBE_MS } = {}) {
    const st = () => store || require('../../utils/store').getStore();
    const rows = (provider) => {
        const m = new Map();
        try { for (const r of st().selfhealVariantList(provider)) m.set(r.variant, r); } catch { /* no store: base order */ }
        return m;
    };
    const blank = (provider, variant) => ({ provider: String(provider).toLowerCase(), variant, ok: 0, fail: 0, streak_fail: 0,
        last_ok_at: null, last_fail_at: null, last_reason: null, promoted_at: null, demoted_until: null, probed_at: null });
    const get = (provider, variant) => rows(provider).get(variant) || blank(provider, variant);
    const put = (r) => { try { st().selfhealVariantPut(r); } catch (e) { log(`[selfheal] variant store failed: ${e.message}`); } };
    const demoted = (r) => Boolean(r && r.demoted_until);

    /** `base` in the learned order. Items may be any value; null is the `default` variant. */
    function order(provider, base) {
        const t = now();
        const m = rows(provider);
        const at = (x) => m.get(keyOf(x));
        const due = [];
        for (const x of base) {
            const r = at(x);
            if (due.length >= MAX_REPROBES_PER_CALL) break;
            if (demoted(r) && Number(r.demoted_until) <= t) {
                due.push(x);
                put({ ...r, demoted_until: t + reprobeMs, probed_at: t });
                log(`[selfheal] variant reprobe ${provider} ${keyOf(x)} (demoted, streak ${r.streak_fail}; next window +${Math.round(reprobeMs / 60000)}m)`);
            }
        }
        const rest = base.filter((x) => !due.includes(x));
        const promoted = rest.filter((x) => !demoted(at(x)) && at(x) && at(x).promoted_at)
            .sort((a, b) => Number(at(b).promoted_at) - Number(at(a).promoted_at));
        const normal = rest.filter((x) => !demoted(at(x)) && !promoted.includes(x));
        const last = rest.filter((x) => demoted(at(x)));
        return [...due, ...promoted, ...normal, ...last];
    }

    function ok(provider, variant, why = null) {
        const k = keyOf(variant);
        const r = get(provider, k);
        if (demoted(r)) log(`[selfheal] variant restored ${provider} ${k} (${why || 'answered'}; was demoted after ${r.streak_fail} fails)`);
        put({ ...r, ok: r.ok + 1, streak_fail: 0, last_ok_at: now(), demoted_until: null, last_reason: why ? String(why).slice(0, 120) : r.last_reason });
    }

    function fail(provider, variant, reason) {
        const k = keyOf(variant);
        const r = get(provider, k);
        const streak = r.streak_fail + 1;
        const next = { ...r, fail: r.fail + 1, streak_fail: streak, last_fail_at: now(), last_reason: String(reason || 'fail').slice(0, 120) };
        if (streak >= demoteAfter && !demoted(r)) {
            next.demoted_until = now() + reprobeMs;
            next.promoted_at = null;
            log(`[selfheal] variant demoted ${provider} ${k} after ${streak} fails (${reason}); re-probe in ${Math.round(reprobeMs / 60000)}m, still asked last`);
        }
        put(next);
    }

    /** Slow (timeout, no answer yet) is not dead: recorded, never counted. */
    function slow(provider, variant, why = 'slow') {
        const r = get(provider, keyOf(variant));
        put({ ...r, last_reason: String(why).slice(0, 120) });
    }

    function promote(provider, variant, why) {
        const k = keyOf(variant);
        const r = get(provider, k);
        log(`[selfheal] variant promoted ${provider} ${k} (${why})`);
        put({ ...r, promoted_at: now(), demoted_until: null, streak_fail: 0 });
    }

    function list(provider) { return [...rows(provider).values()]; }

    return { order, ok, fail, slow, promote, list, keyOf };
}

let shared = null;
/** The process-wide book over the shared store. */
function variantBook() { return shared || (shared = createVariantBook()); }

module.exports = { createVariantBook, variantBook, keyOf, DEMOTE_AFTER, REPROBE_MS, MAX_REPROBES_PER_CALL };
