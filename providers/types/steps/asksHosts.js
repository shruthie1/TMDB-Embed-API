'use strict';
// Part A: host walk extensions (hosts.pairs fronts, hosts.walk.failStatus and goneCheck) and the
// challenge page (throttle.challenge). Detection only: a challenge is never answered. No server names here.

const strip = (u) => String(u || '').replace(/\/+$/, '');

let getPlayer = null;
/** The healed front for a healed host (utils/upstreamBase), or null. Tests set their own. */
const healedFront = (id, host) => (getPlayer || ((i, h) => require('../../../utils/upstreamBase').getPlayer(i, h)))(id, host);
const setHealedFront = (fn) => { getPlayer = fn; };

/** The front origin used with `host`: a healed host keeps its healed front, else the pair's front. */
function frontOf(s, pairs, host) {
    const h = strip(host);
    if (pairs.frontHeal) {
        let healed = null;
        try { healed = healedFront(s.rec.id, h); } catch { healed = null; }
        if (healed) return strip(healed);
    }
    const pair = pairsOf(s, pairs).find((p) => p.host === h) || pairs.list.find((p) => p.host === h);
    return pair ? pair.front : pairs.list[0].front;
}

const bareOrigin = (v) => { try { const u = new URL(v); return u.protocol === 'https:' && !u.username && !u.password && u.pathname === '/' && !u.search && !u.hash; } catch { return false; } };

/** hosts.pairs.fromConfig: the pairs the config field lists (host and front each a bare https origin), else the record's. */
function pairsOf(s, pairs) {
    const fc = pairs.fromConfig;
    if (!fc) return pairs.list;
    let v = null;
    try { v = s.d && s.d.healValue ? s.d.healValue(s.rec.id, fc.field, null) : null; } catch { v = null; }
    const list = (Array.isArray(v) ? v : []).filter((e) => e && typeof e === 'object' && bareOrigin(e[fc.host]) && bareOrigin(e[fc.front]))
        .map((e) => ({ host: strip(e[fc.host]), front: strip(e[fc.front]) }));
    return list.length ? list : pairs.list;
}

/** hostOrder with fromConfig: a pinned host alone; else the healed host (seeded by the first listed) first, then the list. */
function configOrder(s, pairs, order) {
    if (!pairs.fromConfig) return order;
    let pinned = null;
    try { pinned = s.d && s.d.pinnedBase ? s.d.pinnedBase(s.rec.id) : null; } catch { pinned = null; }
    if (pinned) return order;
    const list = pairsOf(s, pairs).map((p) => p.host);
    const baseOf = (s.d && s.d.baseOf) || ((id, seed) => require('../../../utils/upstreamBase').getBase(id, seed));
    let head = list[0];
    try { head = strip(baseOf(s.rec.id, list[0]) || list[0]); } catch { head = list[0]; }
    return [head, ...list.filter((h) => h !== head)];
}

/** All hosts failed: 403 over 429 over the one status every host gave; else none. */
function rankStatus(errors) {
    const st = errors.map((x) => (x.error && Number.isInteger(x.error.status) ? x.error.status : undefined));
    if (st.includes(403)) return 403;
    if (st.includes(429)) return 429;
    return st.length && st.every((x) => x !== undefined && x === st[0]) ? st[0] : undefined;
}

const ROOT_PROBE_MS = 4000;

/** One root read with the record's own User-Agent (its first request's), through deps.fetch when there is one. */
async function rootStatus(s, url, timeoutMs) {
    const first = Array.isArray(s.source && s.source.requests) ? s.source.requests[0] : null;
    const ua = first && first.headers ? first.headers['User-Agent'] : null;
    const headers = typeof ua === 'string' ? { 'User-Agent': ua } : {};
    // deps.fetch sends only the User-Agent (s.read adds its own Accept headers).
    if (!(s.d && typeof s.d.fetch === 'function')) return (await s.read(url, { timeoutMs, headers })).status;
    const r = await s.d.fetch(url, { method: 'GET', headers, signal: AbortSignal.timeout(timeoutMs) });
    if (r.body && typeof r.body.cancel === 'function') r.body.cancel().catch(() => {});
    return r.status;
}

/**
 * goneCheck 410: every host answered 410 and each host's root `/` answers 410 too: a moved host.
 * Each probe waits at most ROOT_PROBE_MS and never past the call's time left; no answer = not gone.
 */
async function rootsGone(s, hosts, leftMs) {
    const timeoutMs = Math.max(1, Math.min(ROOT_PROBE_MS, leftMs));
    const gone = await Promise.all(hosts.map(async (h) => {
        try { return (await rootStatus(s, `${strip(h)}/`, timeoutMs)) === 410; } catch { return false; }
    }));
    return gone.length > 0 && gone.every(Boolean);
}

// ---- the answering-host rule (hosts.pairs with askEach) -----------------------------------------
// The first source of the round walks every host. A 2xx answer ends a source's walk (a not-here
// answer is the shared backend's answer; the next host repeats it). A later source asks the host
// that answered the first source when it is known; else its first host, and on a failure the
// first source's answering host once the first source ended.

function walkState(ctx) {
    const t = ctx.title;
    if (!t.walk) {
        let end = null;
        const firstEnded = new Promise((ok) => { end = ok; });
        t.walk = { answered: {}, tried: {}, firstEnded, endFirst: end };
    }
    return t.walk;
}
const firstOf = (ctx) => (ctx.phase && ctx.phase.names.length ? ctx.phase.names[0] : null);

/** hostOrder: a later source goes straight to the first source's answering host when it is known. */
function laterOrder(ctx, order) {
    const w = walkState(ctx);
    const first = firstOf(ctx);
    return ctx.value !== first && w.answered[first] ? [w.answered[first]] : order;
}

/** onHost: a skip reason, or null to ask this host. */
async function laterSkip(ctx, host) {
    const w = walkState(ctx);
    const first = firstOf(ctx);
    if (w.answered[ctx.value]) return 'answered on another host';
    const n = (w.tried[ctx.value] = (w.tried[ctx.value] || 0) + 1);
    if (ctx.value === first || n === 1) return null;
    await w.firstEnded;
    return w.answered[first] === host ? null : 'not the host that answered the first source';
}

/** onReply: a 2xx reply that is not blocked marks the host that answered this source. */
function noteAnswer(ctx, host, status) {
    if (status >= 200 && status < 300 && ctx.value !== null) walkState(ctx).answered[ctx.value] = host;
}

/** sourceDone: the first source ended (any outcome): later sources waiting on it go on. */
function noteDone(ctx, value) {
    if (value === firstOf(ctx)) walkState(ctx).endFirst();
}

/**
 * The answering-host rule: the host that answered this source (2xx, not blocked) gave no usable link and did not
 * fail: the answer is empty for this source (a changed shape), never a host failure, so the next sources go on.
 */
function answeredEmpty(ctx, info) {
    const host = ctx.value !== null ? walkState(ctx).answered[ctx.value] : null;
    return Boolean(host) && !info.errors.some((x) => strip(x.host) === strip(host));
}

async function walkFailed(s, set, info, leftMs) {
    const e = info.error;
    // The answering-host rule: a host answered not here, the rest failed: the answer is not here.
    if (set.pairs && info.notHere) return { notListed: 'a host answered: not here' };
    if (set.failStatus === 'rank') {
        const status = rankStatus(info.errors);
        if (status !== undefined) e.status = status;
        else delete e.status;
    }
    // goneCheck: hostFailure is always stated (false unless every host and its root are gone).
    if (set.goneCheck === 410) e.hostFailure = e.status === 410 && !info.notHere ? await rootsGone(s, info.errors.map((x) => x.host), leftMs) : false;
    return e;
}

/** A reply that is not JSON and matches the challenge pattern is blocked (never parsed). */
function challenged(set, reply) {
    const text = String(reply.text || '');
    try { JSON.parse(text); return null; } catch { /* not JSON */ }
    // The reason names the record's challenge header when it has one, so the heal reads it as blocked, not moved.
    const why = set.header || 'challenge page';
    if (set.header && typeof reply.header === 'function' && reply.header(set.header)) return why;
    return new RegExp(set.pattern, 'i').test(text.slice(0, 16384)) ? why : null;
}

module.exports = { answeredEmpty, configOrder, frontOf, rankStatus, rootsGone, walkFailed, challenged, setHealedFront, laterOrder, laterSkip, noteAnswer, noteDone, ROOT_PROBE_MS };
