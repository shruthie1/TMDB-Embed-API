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
const L = require('./lateRows');
const { sourceKey } = require('../../../lib/providers/shared/sourceKey');
const languagesLater = require('../../../lib/media/languagesLater');
const partialHeal = require('../../../lib/mmhub/partialHeal');

const keyOf = (url) => sourceKey(url);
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

/** finishRows: obsolete on a config change; else carry kept late rows and watch the heal. */
function finishRows(s, ctx, rows) {
    const set = ctx.settings.late;
    if (!set) return rows;
    if (!ctx.sameConfig()) {
        console.log(`${s.tag} configuration changed during lookup of ${s.desc}: obsolete`);
        return Object.assign([], { obsolete: true, upstreamError: `${s.rec.id} configuration changed during lookup` });
    }
    const st = stateOf(ctx);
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
