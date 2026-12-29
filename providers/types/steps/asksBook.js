'use strict';
// Part A: what is remembered per item (sources.sourceCoolDown, sources.learnOrder). Books are per
// record id (jsonSourceBooks); a trial call's books are never kept. No server names here.

const { variants } = require('./asksPlan');

const healthOf = (ctx) => ctx.books.book('health', { ttlMs: null, max: 500 });
const pausesOf = (ctx, cd) => ctx.books.book('pause', { ttlMs: cd.pause429Ms || 60000, max: 500 });
const hostPauseOf = (ctx, cd) => ctx.books.book('hostPause', { ttlMs: cd.hostPause429Ms || 60000, max: 1 });

const ownCut = (s, e) => Boolean(e && (e.name === 'AbortError' || e.name === 'TimeoutError') && ((s.signal && s.signal.aborted) || /cancel/i.test(String(e.message))));
const statusOf = (e) => (e && Number.isInteger(e.status) ? e.status : null);

/** True while the plain ask's 429 pause runs: only the plain ask is asked. */
const hostPaused = (ctx, cd) => Boolean(cd && cd.hostPause429Ms && hostPauseOf(ctx, cd).get('until') > Date.now());

/** A plain ask answered while the plain ask's 429 pause ran: the pause is over. */
const endHostPause = (ctx, cd) => { if (cd && cd.hostPause429Ms) hostPauseOf(ctx, cd).set('until', 0); };

/**
 * Whether item `id` is asked now: 'paused' (own 429), 'cooled' (streak, until coolMs ends; then one
 * probe at a time), or 'ask'. A probe marks the item probing until its outcome is booked.
 */
function gate(ctx, cd, id, now = Date.now()) {
    if (cd.pause429Ms && (pausesOf(ctx, cd).get(id) || 0) > now) return 'paused';
    if (cd.never.includes(id)) return 'ask';
    const h = healthOf(ctx).get(id);
    if (!h || h.streak < cd.streak) return 'ask';
    if (now < h.until || h.probing) return 'cooled';
    healthOf(ctx).set(id, { ...h, probing: true });
    return 'ask';
}

/** Books one item's outcome: answered = no error; a 429 only ends a probe and starts the pause. */
function bookItem(ctx, cd, id, { error, plain }, now = Date.now()) {
    const status = statusOf(error);
    if (status === 429) {
        if (plain) { if (cd.hostPause429Ms) hostPauseOf(ctx, cd).set('until', now + cd.hostPause429Ms); } else if (cd.pause429Ms) pausesOf(ctx, cd).set(id, now + cd.pause429Ms);
        const h = healthOf(ctx).get(id);
        if (h) healthOf(ctx).set(id, { ...h, probing: false });
        return;
    }
    if (plain) return;
    const h = healthOf(ctx).get(id) || { streak: 0, until: 0, probing: false };
    if (!error) { healthOf(ctx).set(id, { streak: 0, until: 0, probing: false }); return; }
    const streak = h.streak + 1;
    healthOf(ctx).set(id, { streak, until: streak >= cd.streak && !cd.never.includes(id) ? now + cd.coolMs : h.until, probing: false });
}

/**
 * Learned order, booked in read order once the title has rows: the first item in plan order that gave
 * rows is booked ok; items before it that failed (not by our own cut) or said not here are booked failed.
 * `firstStops`: the first item's own error ends the call and books nothing.
 */
function bookOrder(s, ctx, order, infos, rowsFrom, { firstStops }) {
    if (ctx.trial) return;
    const book = variants();
    const notHere = [];
    for (let i = 0; i < order.length; i++) {
        const v = order[i];
        const info = infos[v];
        if (!info || info.shape) continue;
        if (rowsFrom.has(v)) {
            book.ok(s.rec.id, v, `answered ${s.title.tmdbId}`);
            for (const n of notHere) book.fail(s.rec.id, n, `not here while ${v} answered ${s.title.tmdbId}`);
            return;
        }
        if (info.error) {
            if (i === 0 && firstStops) return;
            if (!info.cut && !ownCut(s, info.error)) book.fail(s.rec.id, v, `error ${String(info.error.message).slice(0, 60)}`);
            continue;
        }
        if (info.ok) { book.fail(s.rec.id, v, 'links gave no row'); continue; }
        notHere.push(v);
    }
}

/**
 * The title gave no row: every failure not cut by us is booked failed, and so is a source whose links
 * gave no row (read order, no winner). A not-here answer says nothing without a winner: not booked.
 */
function bookNoRows(s, ctx, order, infos, rowsFrom, { firstStops }) {
    if (ctx.trial || (firstStops && infos[order[0]] && infos[order[0]].error)) return;
    const budgetEnded = Boolean(s.signal && s.signal.aborted);
    order.forEach((v) => {
        const info = infos[v];
        if (!info) return;
        if (info.ok && !info.cut && !budgetEnded && !rowsFrom.has(v)) { variants().fail(s.rec.id, v, 'links gave no row'); return; }
        if (!info.error || info.cut || ownCut(s, info.error)) return;
        variants().fail(s.rec.id, v, `error ${String(info.error.message).slice(0, 60)}`);
    });
}

module.exports = { gate, bookItem, hostPaused, endHostPause, bookOrder, bookNoRows, ownCut, statusOf };
