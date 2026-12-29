'use strict';
// Step part A (asks): what is asked, in what order and phases, and what is remembered per item.
// Keys: session, throttle, sources.{learnOrder, sourceCoolDown, emptyTrust, partialText, phased},
// sources.askEach.{plain, query, listPath, times, fallbackWithout}, hosts.pairs, hosts.walk.{failStatus, goneCheck}.
// hosts.pairs also brings the answering-host rule (asksHosts.js); listPath.addNamed and phased.lateMs need mode phased.
// Contract: INTERFACE.md (wave 4). No server names here.

const K = require('./asksKeys');
const { runSession } = require('./asksSession');
const P = require('./asksPlan');
const B = require('./asksBook');
const H = require('./asksHosts');
const { phased } = require('./asksPhased');

const J3 = () => require('../jsonSourceBlocks');

const isPlain = (set, v) => Boolean(set.plain && v === set.plain.label);

/** The item list for this call: listed or read, crossed with the second list, gated, plain in place, learned order. */
function planList(s, ctx, plan) {
    const set = ctx.settings;
    const t = ctx.title;
    let ids = plan.list.filter((v) => !isPlain(set, v));
    let fresh = [];
    if (set.listPath) {
        const got = P.listOf(ctx, set.listPath, t.sessionText, plan.answer);
        ids = got.ids;
        t.labels = got.labels;
        fresh = got.fresh || [];
    }
    // Every item this call knows, asked or not (an answer that names one of them adds nothing).
    t.known = new Set(ids);
    t.skipped = { paused: [], cooled: [] };
    const throttled = Boolean(set.coolDown && !ctx.trial && B.hostPaused(ctx, set.coolDown));
    t.throttled = throttled;
    // Under the pause the plain ask and the items this call read (listPath.withKept) go out;
    // the kept items wait for the plain answer (endPause).
    t.held = throttled ? ids.filter((id) => !fresh.includes(id)) : [];
    if (throttled) ids = ids.filter((id) => fresh.includes(id));
    if (set.coolDown && !ctx.trial) {
        ids = ids.filter((id) => {
            const g = B.gate(ctx, set.coolDown, id);
            if (g !== 'ask') t.skipped[g].push(id);
            return g === 'ask';
        });
    }
    let list = P.withPlain(P.crossed(ids, set.times), set.plain);
    if (set.learnOrder) list = P.variants().order(s.rec.id, list);
    return list;
}

async function askPlan(s, ctx, plan) {
    const set = ctx.settings;
    const list = planList(s, ctx, plan);
    const out = { ...plan, list };
    // readInTurn: a source's links are read only once every source before it ended (answers still come at once).
    if (set.readInTurn) out.readInTurn = true;
    if (set.fallbackWithout) out.whenEmpty = P.crossed([set.fallbackWithout.label], set.times);
    if (set.phased) Object.assign(out, { phased: set.phased, plainAt: set.plain ? list.indexOf(set.plain.label) : -1, emptyTrust: set.emptyTrust });
    Object.assign(ctx.title, { order: list, firstStops: Boolean(plan.firstErrorStops), infos: {}, rowsFrom: new Set() });
    return out;
}

async function askValues(s, ctx, value) {
    const set = ctx.settings;
    if (!set.query && !set.plain && !set.times && !(set.fallbackWithout && set.fallbackWithout.field)) return null;
    return P.askValuesOf(set, value);
}

async function session(s, ctx) {
    const set = ctx.settings.session;
    if (!set) return null;
    const r = await runSession(s, ctx, set);
    ctx.title.sessionText = r.text;
    return { values: r.values };
}

async function sourceDone(s, ctx, info) {
    const set = ctx.settings;
    const t = ctx.title;
    if (!t.infos) return;
    if (set.pairs && !info.late) H.noteDone(ctx, info.value);
    if (!info.late) {
        t.infos[info.value] = info;
        if (set.learnOrder && !t.hooked) {
            t.hooked = true;
            // A title with rows is booked in finishRows; one with none once it returned (rows read by then).
            ctx.returnedUrls().then((urls) => {
                if (!urls.length) B.bookNoRows(s, ctx, t.order, t.infos, t.rowsFrom, { firstStops: t.firstStops });
            });
        }
    }
    if (set.coolDown && !ctx.trial && (!info.cut || info.late)) {
        const [id] = P.splitValue(info.value);
        B.bookItem(ctx, set.coolDown, id, { error: info.error, plain: isPlain(set, info.value) });
    }
    if (t.afterSettle) t.afterSettle();
}

function rowOf(s, ctx, row) {
    if (ctx.title.rowsFrom && ctx.value !== null) ctx.title.rowsFrom.add(ctx.value);
    return row;
}

/** The partial text from the record's templates: {id}, {label}, {list}, {why}. */
const fillText = (s, tpl, list, sep = ',', why = '') => tpl.split('{id}').join(s.rec.id).split('{label}').join(s.label)
    .split('{list}').join(list.join(sep)).split('{why}').join(why);

/** Items every ask of which failed (each second-list value), by label, and the last failure's text. */
function itemsAllFailed(set, t) {
    const byId = new Map();
    for (const [v, info] of Object.entries(t.infos)) {
        const [id] = P.splitValue(v);
        if (isPlain(set, v) || (set.fallbackWithout && id === set.fallbackWithout.label)) continue;
        if (!byId.has(id)) byId.set(id, []);
        byId.get(id).push(info);
    }
    const failed = [];
    let why = '';
    for (const [id, infos] of byId) {
        for (const i of infos) if (i.error) why = String(i.error.message || i.error).slice(0, 160);
        if (infos.every((i) => i.error)) failed.push((t.labels && t.labels[id]) || id);
    }
    return { failed, why };
}

// Every item not heard this call: cut, or failed in any way (timeout, 429, 5xx, reset), and those paused.
function unheardOf(t) {
    const cut = Object.values(t.infos || {}).filter((i) => i.cut || i.error).map((i) => i.value);
    return [...cut, ...t.skipped.paused];
}

async function finishRows(s, ctx, rows) {
    const set = ctx.settings;
    const t = ctx.title;
    if (!t.infos) return rows;
    if (set.learnOrder && rows.length) B.bookOrder(s, ctx, t.order, t.infos, t.rowsFrom, { firstStops: t.firstStops });
    const p = set.partialText;
    if (p && p.itemAllFailed && rows.length) {
        // Partial only when an item failed on every ask; other failures leave the answer whole.
        const { failed, why } = itemsAllFailed(set, t);
        rows.upstreamError = failed.length ? fillText(s, p.itemAllFailed, failed, '/', why) : undefined;
    } else if (p) {
        const unheard = unheardOf(t);
        if (t.throttled && p.throttled && rows.length) rows.upstreamError = fillText(s, p.throttled, []);
        else if (unheard.length && p.unheard && (rows.upstreamError || rows.partialEmpty || t.skipped.paused.length)) rows.upstreamError = fillText(s, p.unheard, unheard);
        else if (rows.partialEmpty && !rows.upstreamError) rows.upstreamError = `${s.label}: some sources were unavailable`;
    } else if (rows.partialEmpty && !rows.upstreamError) rows.upstreamError = `${s.label}: some sources were unavailable`;
    markSkipped(rows, t);
    return rows;
}

/**
 * P0B D9: asks this call left out under a provider back-off (throttled) or for their own 429 pause (paused),
 * marked on the list for the later parts (a late heal never heals such an answer). Not enumerable: no row,
 * log line or cache entry holds it.
 */
function markSkipped(rows, t) {
    const paused = [...t.skipped.paused];
    if (!t.throttled && !paused.length) return;
    Object.defineProperty(rows, 'skippedAsks', { value: Object.freeze({ throttled: Boolean(t.throttled), paused: Object.freeze(paused) }), enumerable: false, configurable: true });
}

async function hostOrder(s, ctx, order) {
    const pairs = ctx.settings.pairs;
    const own = pairs ? H.configOrder(s, pairs, order) : order;
    return pairs && ctx.value !== null ? H.laterOrder(ctx, own) : own;
}

async function onHost(s, ctx, host) {
    const pairs = ctx.settings.pairs;
    if (!pairs) return null;
    const skip = ctx.value !== null ? await H.laterSkip(ctx, host) : null;
    return skip || { front: H.frontOf(s, pairs, host) };
}

async function hostsFailed(s, ctx, info) {
    if (ctx.settings.pairs && !info.notHere && H.answeredEmpty(ctx, info)) return { notListed: 'the answer has no usable link', answered: true, shapeChanged: true };
    return H.walkFailed(s, ctx.settings, info, ctx.leftMs());
}

/**
 * The plain ask answered (2xx) while the plain ask's 429 pause ran (phased): the limit is over, so the pause
 * ends and the items held back by it are asked in this call, each through its own gate.
 */
function endPause(s, ctx, reply) {
    const set = ctx.settings;
    const t = ctx.title;
    if (!t.throttled || !t.addRun || ctx.trial || !isPlain(set, ctx.value) || reply.status < 200 || reply.status > 299) return;
    if (set.challenge && H.challenged(set.challenge, reply)) return;
    if (J3().isThrottleAnswer(s, reply)) return;
    B.endHostPause(ctx, set.coolDown);
    t.throttled = false;
    const held = t.held || [];
    t.held = [];
    for (const id of held) {
        const g = B.gate(ctx, set.coolDown, id);
        if (g !== 'ask') { t.skipped[g].push(id); continue; }
        for (const v of P.crossed([id], set.times)) t.addRun(v);
    }
}

/** listPath.addNamed (phased): an answer that names an item this call does not know asks it once. */
function addNamed(ctx, reply) {
    const set = ctx.settings;
    const t = ctx.title;
    const l = set.listPath;
    if (!l || !l.addNamed || !t.addRun || ctx.trial || t.throttled || ctx.value === null || reply.status < 200 || reply.status > 299) return;
    const id = P.namedIn(reply.text, l);
    if (!id || t.known.has(id)) return;
    t.known.add(id);
    const g = set.coolDown ? B.gate(ctx, set.coolDown, id) : 'ask';
    if (g !== 'ask') { t.skipped[g].push(id); return; }
    for (const v of P.crossed([id], set.times)) t.addRun(v);
}

function jsonText(text) {
    try { JSON.parse(String(text)); return true; } catch { return false; }
}

async function onReply(s, ctx, reply) {
    const set = ctx.settings;
    const why = set.challenge ? H.challenged(set.challenge, reply) : null;
    if (why) return { blocked: why };
    // A reply that is not JSON (empty, cut, a page) did not answer: the walk goes on to the next host.
    if (set.pairs && jsonText(reply.text)) H.noteAnswer(ctx, J3().hostOf(s), reply.status);
    endPause(s, ctx, reply);
    addNamed(ctx, reply);
    return null;
}

module.exports = {
    name: 'asks',
    owns: ['session', 'throttle', 'sources.learnOrder', 'sources.sourceCoolDown', 'sources.emptyTrust', 'sources.partialText', 'sources.phased', 'sources.untilDeadline', 'sources.readInTurn',
        'sources.askEach.plain', 'sources.askEach.query', 'sources.askEach.listPath', 'sources.askEach.times', 'sources.askEach.fallbackWithout',
        'hosts.pairs', 'hosts.walk.failStatus', 'hosts.walk.goneCheck'],
    checkKeys: (src, c) => K.checkKeys(src, c),
    settingsOf: (src) => K.settingsOf(src),
    valuesBefore: (src) => K.valuesBefore(src),
    endsAtDeadline: (src) => Boolean(src && src.sources && src.sources.untilDeadline === true),
    givesList: (src) => K.usesAny(src) && K.isObj(K.askEachOf(src).listPath),
    pageValues: (src) => (K.usesAny(src) && K.keysOf(src).pairs ? ['front'] : []),
    queryValues: (src) => (K.usesAny(src) && (K.askEachOf(src).query || K.askEachOf(src).plain) ? ['query'] : []),
    runMode: { phased },
    steps: { session, askPlan, askValues, sourceDone, rowOf, finishRows, hostOrder, onHost, hostsFailed, onReply },
};
