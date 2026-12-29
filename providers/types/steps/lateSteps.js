'use strict';
// late.lateRows of step part "catalogue" at the call points (DESIGN 2.5, COVERAGE M17, M65-M68).
// A source the ask phase cut runs on; when it ends, its late sourceDone (P0B R7, D5) brings the
// rows it built, already labelled from the language plan. Rows this call did not have are kept
// per title (lateRows.js book: keepMs, titlesMax), added to the cached answer
// (languagesLater.rowsLater, anchored on the urls the title returned), and carried by the next
// call unless that source answered 2xx then. The partial mark of the answer goes
// (partialHeal.healed) when no ask was left out for a back-off (the ask part's skippedAsks mark),
// every unheard source was cut, no master of this call was dropped on a 5xx, timeout or network
// error (ctx.masterDrops), and each cut source answered 2xx late with no new master dropped on
// such an error (a 4xx or not-playable drop still heals). A config change during the call (ctx.sameConfig false) drops late
// rows and makes the answer obsolete. No server names here.
//
// In the call (lib/media/tagHost finishInCall: a host with no work after the answer or no memory between
// calls, the web's own host): nothing is kept or carried. finishRows waits for the cut sources inside the
// call, within the title's time left (tagHost.waitLeftMs), and adds the rows they built to this answer. The
// partial mark goes on the same rule as the heal above; a cut source still running at the time limit leaves
// the answer partial, so a row that could not finish is never lost silently (the fallback host fills in).
const L = require('./lateRows');
const { sourceKey } = require('../../../lib/providers/shared/sourceKey');
const languagesLater = require('../../../lib/media/languagesLater');
const partialHeal = require('../../../lib/mmhub/partialHeal');

const keyOf = (url) => sourceKey(url);
const tagHost = () => require('../../../lib/media/tagHost');
/** This call finishes its late rows itself: no book, no carry, no heal after the answer. */
const inCall = (ctx) => !ctx.trial && tagHost().finishInCall();
const titleKeyOf = (s) => `${s.title.type}:${s.title.tmdbId}:${s.title.season ?? ''}:${s.title.episode ?? ''}`;

/** This part's state for the title (ctx.title is one object per title run). */
function stateOf(ctx) {
    const t = ctx.title;
    if (!t.late) t.late = { infos: {}, seen: new Set(), cut: {}, built: [] };
    return t.late;
}

/** A deferred boolean: whether a cut source healed (resolved by its late call). */
function deferred() {
    let done;
    const p = new Promise((ok) => { done = ok; });
    return { p, done };
}

/** The on-time end of a source: what it answered (2xx, links), and a heal slot when the phase cut it. */
function onTime(ctx, info) {
    const st = stateOf(ctx);
    // failed: an error not from the phase cut. A source that answered with nothing usable was heard.
    st.infos[info.value] = { ok: info.ok, cut: Boolean(info.cut), failed: Boolean(info.error) && !info.cut };
    if (info.ok) for (const l of info.links) if (l && l.url) st.seen.add(keyOf(l.url));
    if (info.cut && !st.cut[info.value]) st.cut[info.value] = deferred();
}

/** A master dropped on a 5xx, timeout or network error (a 4xx or not-playable drop is not one). */
const blipIn = (drops) => Array.isArray(drops) && drops.some((d) => d && d.transient);

/**
 * The late end of a cut source: keep its new rows; true when it healed: a 2xx answer (links or none) and no new master
 * dropped on a blip. New = not among this call's own on-time links; rows already in the returned answer
 * (a carried late row) count as built but are not kept again.
 */
async function lateEnd(s, ctx, info) {
    const set = ctx.settings.late;
    const st = stateOf(ctx);
    // A late 2xx answer with no usable link was heard: none new, it heals (info.heard).
    if (ctx.trial || !ctx.sameConfig() || !(info.ok || info.heard)) return false;
    const drops = Array.isArray(info.drops) ? info.drops : [];
    // An error with no master drop failed elsewhere (not its reads): no heal.
    if (info.error && !drops.length) return false;
    const fresh = info.links.filter((l) => l && l.url && !st.seen.has(keyOf(l.url)));
    if (inCall(ctx)) return lateInCall(s, info, st, fresh, drops);
    const returned = await ctx.returnedUrls();
    if (!ctx.sameConfig()) return false;
    const built = (info.rows || []).filter((r) => r && r.url && !st.seen.has(keyOf(r.url)));
    const back = new Set(returned.map(keyOf));
    const rows = built.filter((r) => !back.has(keyOf(r.url)));
    if (!fresh.length) {
        console.log(`${s.tag} late ${info.value} for ${s.desc}: ${info.links.length} link(s), none new`);
        return true;
    }
    if (!built.length) {
        console.log(`${s.tag} late ${info.value} for ${s.desc}: ${fresh.length} new link(s), no row built`);
        return !blipIn(drops);
    }
    st.built.push(...built.map((r) => ({ ...r })));
    if (!rows.length) {
        console.log(`${s.tag} late ${info.value} for ${s.desc}: ${built.length} row(s), already in the answer`);
        return !blipIn(drops);
    }
    const book = L.lateBook(ctx.books, set);
    L.remember(book, titleKeyOf(s), rows.map((r) => ({ key: keyOf(r.url), row: { ...r }, source: info.value })), set.keepMs);
    if (returned.length) languagesLater.rowsLater(s.rec.id, s.title.tmdbId, returned, rows.map((r) => ({ ...r })), set.keepMs);
    console.log(`${s.tag} late ${info.value} for ${s.desc}: ${rows.length} row(s) kept ${Math.round(set.keepMs / 1000)}s`
        + ` (${rows.map((r) => (r.languages || []).join('/') || '?').join(', ')})${returned.length ? ', added to the cached answer' : ''}`);
    return !blipIn(drops);
}

/** lateEnd in the call: the rows a cut source built join st.built while finishRows still waits; true when it healed. */
function lateInCall(s, info, st, fresh, drops) {
    const built = (info.rows || []).filter((r) => r && r.url && !st.seen.has(keyOf(r.url)));
    if (!fresh.length) {
        // Links this answer already has: nothing is missing. An empty late answer does not heal here: with no
        // memory between calls this host cannot rule out rows the source gave before, which the fallback
        // host still holds (its book); the answer stays partial and the fallback fills in.
        console.log(`${s.tag} late ${info.value} for ${s.desc}: ${info.links.length} link(s), none new (in the call${info.links.length ? '' : ', empty: stays partial'})`);
        return info.links.length > 0;
    }
    if (st.closed) {
        console.log(`${s.tag} late ${info.value} for ${s.desc}: ${built.length} row(s) after the call ended, not kept (the answer was partial)`);
        return false;
    }
    st.built.push(...built.map((r) => ({ ...r })));
    console.log(`${s.tag} late ${info.value} for ${s.desc}: ${built.length} row(s) in the call`
        + ` (${built.map((r) => (r.languages || []).join('/') || '?').join(', ')})`);
    return !blipIn(drops);
}

/** sourceDone: on time, note the source; late, keep its rows and settle its heal slot. */
async function sourceDone(s, ctx, info) {
    if (!ctx.settings.late) return;
    if (!info.late) return onTime(ctx, info);
    const st = stateOf(ctx);
    const slot = st.cut[info.value] || (st.cut[info.value] = deferred());
    let healed = false;
    try { healed = await lateEnd(s, ctx, info); } finally { slot.done(healed); }
}

/**
 * The partial answer heals when no ask was left out for a back-off (skipped: the ask part's mark),
 * every source not heard on time was cut by the phase (none failed; an empty 2xx answer was heard), no master of this call was
 * dropped on a blip, and each cut source then healed. Waits in the background; reports once.
 */
function watchHeal(s, ctx, st, skipped) {
    const unheard = Object.entries(st.infos).filter(([, i]) => !i.ok && (i.cut || i.failed));
    if (skipped || !unheard.length || unheard.some(([, i]) => !i.cut)) return;
    Promise.all([ctx.returnedUrls(), ...unheard.map(([v]) => st.cut[v].p)]).then(([anchors, ...oks]) => {
        if (!ctx.sameConfig()) return;
        const blip = blipIn(ctx.masterDrops());
        if (blip || !L.healsAll(oks)) {
            console.log(`${s.tag} partial stays for ${s.desc}: late answers incomplete (${unheard.filter((u, i) => !oks[i]).map(([v]) => v).join(',') || 'master dropped'})`);
            return;
        }
        console.log(`${s.tag} partial-healed for ${s.desc}: ${unheard.map(([v]) => v).join(',')} answered late, ${st.built.length} late row(s)`);
        partialHeal.healed({ provider: s.rec.id, tmdbId: String(s.title.tmdbId), type: s.title.type, season: s.title.season ?? null,
            episode: s.title.episode ?? null, anchors, rows: st.built.map((r) => ({ ...r })) });
    }).catch((e) => console.log(`${s.tag} partial-heal check for ${s.desc} failed: ${String(e && e.message).slice(0, 120)}`));
}

const obsolete = (s) => {
    console.log(`${s.tag} configuration changed during lookup of ${s.desc}: obsolete`);
    return Object.assign([], { obsolete: true, upstreamError: `${s.rec.id} configuration changed during lookup` });
};

/**
 * finishRows in the call: wait for the cut sources within the title's time left, add the rows they built
 * (not a url this answer has), and heal the partial mark on watchHeal's rule. A cut source not ended or not
 * healed by then leaves the answer partial, marked if it was not.
 */
async function finishInCall(s, ctx, rows, st) {
    const cut = Object.entries(st.infos).filter(([v, i]) => !i.ok && i.cut && st.cut[v]);
    // An empty answer that is not partial was trusted as empty (as the carry rule).
    if (!cut.length || !(rows.length || rows.upstreamError)) return rows;
    const ms = tagHost().waitLeftMs(s);
    const t0 = Date.now();
    const r = await tagHost().within(Promise.all(cut.map(([v]) => st.cut[v].p)), ms);
    st.closed = true;
    if (!ctx.sameConfig()) return obsolete(s);
    const seenKeys = new Set(rows.map((x) => x && x.url && keyOf(x.url)).filter(Boolean));
    const added = [];
    for (const row of st.built) {
        const k = keyOf(row.url);
        if (seenKeys.has(k)) continue;
        seenKeys.add(k);
        added.push({ ...row });
    }
    const out = added.length ? [...rows, ...added] : rows;
    const unheard = Object.entries(st.infos).filter(([, i]) => !i.ok && (i.cut || i.failed));
    const healed = r.done && !rows.skippedAsks && unheard.every(([, i]) => i.cut) && !blipIn(ctx.masterDrops()) && L.healsAll(r.value);
    const names = cut.map(([v]) => v).join(',');
    if (healed) {
        // Own property: the parts' mark copy (jsonSourceSteps finishRows) keeps it cleared.
        out.upstreamError = undefined;
        console.log(`${s.tag} partial-healed in the call for ${s.desc}: ${names} answered late, ${added.length} late row(s) in ${Date.now() - t0}ms`);
    } else {
        if (!rows.upstreamError) out.upstreamError = `${s.label}: some sources were unavailable`;
        console.log(`${s.tag} partial stays for ${s.desc}: ${r.done ? 'late answers incomplete' : `still running after ${ms}ms in the call`} (${names}), ${added.length} late row(s)`);
    }
    return out;
}

/** finishRows: obsolete on a config change; else carry kept late rows and watch the heal (in the call: finishInCall). */
function finishRows(s, ctx, rows) {
    const set = ctx.settings.late;
    if (!set) return rows;
    if (!ctx.sameConfig()) return obsolete(s);
    const st = stateOf(ctx);
    if (inCall(ctx)) return finishInCall(s, ctx, rows, st);
    let out = rows;
    // An empty answer that is not partial was trusted as empty: nothing is carried into it.
    if (rows.length || rows.upstreamError) {
        const seenKeys = new Set(rows.map((r) => r && r.url && keyOf(r.url)).filter(Boolean));
        const carried = L.carry(L.lateBook(ctx.books, set), titleKeyOf(s), set.keepMs, { seenKeys, answeredOk: (v) => Boolean(st.infos[v] && st.infos[v].ok) });
        if (carried.length) {
            console.log(`${s.tag} late rows carried for ${s.desc}: ${carried.length}`);
            out = [...rows, ...carried];
        }
    }
    if (rows.upstreamError && !ctx.trial) watchHeal(s, ctx, st, Boolean(rows.skippedAsks));
    return out;
}

module.exports = { sourceDone, finishRows, titleKeyOf };
