'use strict';
// Part A (asks): the checks and the settings of its record keys. No server names here.

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const has = (o, k) => isObj(o) && Object.prototype.hasOwnProperty.call(o, k);
const isMs = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
const VALUE_NAME = /^[a-z][a-zA-Z0-9]{0,19}$/;
const ID_TEXT = /^[A-Za-z0-9_.-]{1,40}$/;
const EXTRA_TEXT = /^[&A-Za-z0-9=_.-]{0,40}$/;
const PATH = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)*$/;
const { isItemPath } = require('./itemPath');
const DAY = 86400000;

const askEachOf = (src) => (isObj(src.sources) && isObj(src.sources.askEach) ? src.sources.askEach : {});
const walkOf = (src) => (isObj(src.hosts) && isObj(src.hosts.walk) ? src.hosts.walk : {});

/** Every key this part reads, by name, from the record as written (absent = undefined). */
function keysOf(src) {
    const a = askEachOf(src); const s = isObj(src.sources) ? src.sources : {}; const w = walkOf(src);
    return { session: src.session, throttle: src.throttle, plain: a.plain, query: a.query, listPath: a.listPath, times: a.times,
        fallbackWithout: a.fallbackWithout, learnOrder: s.learnOrder, coolDown: s.sourceCoolDown, emptyTrust: s.emptyTrust,
        partialText: s.partialText, phased: s.phased, untilDeadline: s.untilDeadline, pairs: isObj(src.hosts) ? src.hosts.pairs : undefined, failStatus: w.failStatus, goneCheck: w.goneCheck, readInTurn: s.readInTurn };
}
const usesAny = (src) => isObj(src) && (Object.values(keysOf(src)).some((v) => v !== undefined) || (isObj(src.sources) && src.sources.mode === 'phased'));

function pattern(c, at, text) {
    if (typeof text !== 'string' || !text || text.length > 300) return c.err(at, 'a pattern of 1 to 300 characters');
    try { new RegExp(text, 'i'); } catch { c.err(at, 'not a valid pattern'); }
}
const only = (c, at, o, allowed) => { for (const k of Object.keys(o)) if (!allowed.includes(k)) c.err(`${at}.${k}`, `unknown key (${allowed.join(', ')})`); };
const urlText = (v) => typeof v === 'string' ? /^\{base\}|^https:\/\//.test(v) : isObj(v) && ['movie', 'tv'].some((k) => typeof v[k] === 'string') && Object.values(v).every((x) => typeof x === 'string' && /^\{base\}|^https:\/\//.test(x));

function checkSession(c, s) {
    const at = 'source.session';
    if (!isObj(s)) return c.err(at, 'an object { request }');
    only(c, at, s, ['request']);
    const r = s.request;
    if (!isObj(r)) return c.err(`${at}.request`, 'an object { url, read, value, ... }');
    const rq = `${at}.request`;
    only(c, rq, r, ['url', 'read', 'headers', 'value', 'okPath', 'okValue', 'failOn', 'onError', 'markerWithoutValue', 'stepMs', 'badAnswer']);
    if (r.badAnswer !== undefined && r.badAnswer !== 'noStatus') c.err(`${rq}.badAnswer`, "only 'noStatus'");
    if (r.badAnswer !== undefined && r.read === 'page') c.err(`${rq}.badAnswer`, "only with read 'json'");
    if (!urlText(r.url)) c.err(`${rq}.url`, 'an address starting {base} or https://, or { movie, tv } of them');
    if (r.read !== undefined && !['json', 'page'].includes(r.read)) c.err(`${rq}.read`, "'json' or 'page'");
    if (r.headers !== undefined && !(isObj(r.headers) && Object.values(r.headers).every((v) => typeof v === 'string') && Object.keys(r.headers).length <= 16)) c.err(`${rq}.headers`, 'up to 16 text headers');
    if (!isObj(r.value) || !Object.keys(r.value).length || Object.keys(r.value).length > 4) c.err(`${rq}.value`, '1 to 4 named values');
    else for (const [n, v] of Object.entries(r.value)) {
        const vat = `${rq}.value.${n}`;
        if (!VALUE_NAME.test(n) || n === 'url') c.err(vat, 'a value name (a letter, then letters or digits; not url)');
        if (typeof v === 'string') { if (!PATH.test(v)) c.err(vat, 'a dotted path'); continue; }
        if (!isObj(v)) { c.err(vat, 'a dotted path or { pattern, decode, max }'); continue; }
        only(c, vat, v, ['pattern', 'decode', 'max']);
        pattern(c, `${vat}.pattern`, v.pattern);
        if (v.decode !== undefined && v.decode !== 'jsonString') c.err(`${vat}.decode`, "only 'jsonString'");
        if (v.max !== undefined && !isMs(v.max, 1, 8192)) c.err(`${vat}.max`, 'a whole number 1 to 8192');
    }
    if (r.okPath !== undefined && !PATH.test(r.okPath)) c.err(`${rq}.okPath`, 'a dotted path');
    if (has(r, 'okValue') && !has(r, 'okPath')) c.err(`${rq}.okValue`, 'only with okPath');
    if (r.failOn !== undefined && !(typeof r.failOn === 'string' && /^>=[1-5]\d\d( ![1-5]\d\d){0,3}$/.test(r.failOn))) c.err(`${rq}.failOn`, "like '>=400 !404'");
    if (r.onError !== undefined && r.onError !== 'continue') c.err(`${rq}.onError`, "only 'continue'");
    if (r.markerWithoutValue !== undefined) {
        const m = r.markerWithoutValue;
        if (!isObj(m)) c.err(`${rq}.markerWithoutValue`, 'an object { pattern, status }');
        else { only(c, `${rq}.markerWithoutValue`, m, ['pattern', 'status']); pattern(c, `${rq}.markerWithoutValue.pattern`, m.pattern); if (!isMs(m.status, 400, 599)) c.err(`${rq}.markerWithoutValue.status`, 'a status 400 to 599'); }
    }
    if (r.stepMs !== undefined && !isMs(r.stepMs, 100, 30000)) c.err(`${rq}.stepMs`, 'ms 100 to 30000');
}

/** True when `field` is a body field of the askEach.fromStep step whose whole text is {v.<as>}. */
function bodyFieldOfAsk(src, a, field) {
    const step = Array.isArray(src.requests) ? src.requests.find((r) => isObj(r) && r.name === a.fromStep) : null;
    const fields = step && isObj(step.body) && isObj(step.body.fields) ? step.body.fields : null;
    return typeof field === 'string' && Boolean(fields) && Object.prototype.hasOwnProperty.call(fields, field) && fields[field] === `{v.${a.as}}`;
}

function checkList(c, k, src) {
    const at = 'source.sources.askEach';
    const a = askEachOf(src);
    if (k.plain !== undefined) {
        if (!isObj(k.plain)) c.err(`${at}.plain`, 'an object { at, label }');
        else {
            only(c, `${at}.plain`, k.plain, ['at', 'label']);
            if (!['first', 'last'].includes(k.plain.at)) c.err(`${at}.plain.at`, "'first' or 'last'");
            if (k.plain.label !== undefined && !(typeof k.plain.label === 'string' && ID_TEXT.test(k.plain.label))) c.err(`${at}.plain.label`, 'a short name');
        }
    }
    if (k.query !== undefined) {
        if (!isObj(k.query)) c.err(`${at}.query`, 'an object { each, extra }');
        else {
            only(c, `${at}.query`, k.query, ['each', 'extra']);
            if (typeof k.query.each !== 'string' || !k.query.each.includes(`{v.${a.as}}`) || !/^[?&]/.test(k.query.each) || k.query.each.length > 80) c.err(`${at}.query.each`, `query text starting ? or & that holds {v.${a.as}}`);
            if (k.query.extra !== undefined && !(isObj(k.query.extra) && Object.values(k.query.extra).every((v) => typeof v === 'string' && EXTRA_TEXT.test(v)))) c.err(`${at}.query.extra`, 'item value to short query text');
        }
    }
    if (k.listPath !== undefined) {
        const l = k.listPath; const lp = `${at}.listPath`;
        if (!isObj(l)) c.err(lp, 'an object { from, ... }');
        else {
            only(c, lp, l, ['from', 'pattern', 'path', 'idPath', 'label', 'idPattern', 'fallback', 'cacheMs', 'addNamed', 'withKept']);
            if (!['session', 'step'].includes(l.from)) c.err(`${lp}.from`, "'session' or 'step'");
            if (l.from === 'session') pattern(c, `${lp}.pattern`, l.pattern);
            if (l.path !== undefined && !isItemPath(l.path)) c.err(`${lp}.path`, 'a dotted path (a step may pick an item: list[field={v.<name>}])');
            for (const n of ['idPath', 'label']) if (l[n] !== undefined && !(Array.isArray(l[n]) && l[n].length >= 1 && l[n].length <= 4 && l[n].every((p) => PATH.test(p)))) c.err(`${lp}.${n}`, '1 to 4 dotted paths');
            if (l.idPattern !== undefined) pattern(c, `${lp}.idPattern`, l.idPattern);
            if (l.fallback !== undefined && !(Array.isArray(l.fallback) && l.fallback.length <= 32 && l.fallback.every((x) => typeof x === 'string' && ID_TEXT.test(x)))) c.err(`${lp}.fallback`, 'up to 32 short names');
            if (l.cacheMs !== undefined && !isMs(l.cacheMs, 1000, DAY)) c.err(`${lp}.cacheMs`, 'ms 1000 to one day');
            if (l.addNamed !== undefined && !PATH.test(l.addNamed)) c.err(`${lp}.addNamed`, 'a dotted path');
            if (l.withKept !== undefined && (l.withKept !== true || l.from !== 'session')) c.err(`${lp}.withKept`, "true, only with from 'session'");
        }
        if (a.list !== undefined && l && l.fallback !== undefined) c.err(`${lp}.fallback`, 'not with sources.askEach.list');
    }
    if (k.times !== undefined) {
        const t = k.times;
        if (!isObj(t) || !VALUE_NAME.test(t.as || '') || t.as === a.as || !Array.isArray(t.list) || !t.list.length || t.list.length > 6 || !t.list.every((x) => typeof x === 'string' && ID_TEXT.test(x))) c.err(`${at}.times`, '{ as: a new value name, list: 1 to 6 short names }');
        else only(c, `${at}.times`, t, ['as', 'list']);
    }
    if (k.fallbackWithout !== undefined) {
        const f = k.fallbackWithout;
        if (!isObj(f) || f.when !== 'noRows' || !(typeof f.label === 'string' && ID_TEXT.test(f.label))) c.err(`${at}.fallbackWithout`, "{ when: 'noRows', label }");
        else only(c, `${at}.fallbackWithout`, f, ['field', 'when', 'label']);
        if (isObj(f) && f.field !== undefined && !bodyFieldOfAsk(src, a, f.field)) c.err(`${at}.fallbackWithout.field`, `a body field of the askEach.fromStep step written {v.${a.as || '<as>'}}`);
    }
    if (k.query !== undefined || k.plain !== undefined || k.times !== undefined) {
        if (!a.as) c.err(`${at}.as`, 'needed by the ask keys');
    }
}

function checkRest(c, k) {
    const s = 'source.sources';
    if (k.learnOrder !== undefined) {
        const l = k.learnOrder;
        if (!isObj(l)) c.err(`${s}.learnOrder`, 'an object { reprobeMs, budgetCutWrites }');
        else { only(c, `${s}.learnOrder`, l, ['reprobeMs', 'budgetCutWrites']); if (l.reprobeMs !== undefined && !isMs(l.reprobeMs, 60000, 7 * DAY)) c.err(`${s}.learnOrder.reprobeMs`, 'ms 60000 to 7 days'); if (l.budgetCutWrites !== undefined && l.budgetCutWrites !== false) c.err(`${s}.learnOrder.budgetCutWrites`, 'only false'); }
    }
    if (k.coolDown !== undefined) {
        const d = k.coolDown; const at = `${s}.sourceCoolDown`;
        if (!isObj(d)) c.err(at, 'an object { streak, coolMs, never, pause429Ms, hostPause429Ms }');
        else {
            only(c, at, d, ['streak', 'coolMs', 'never', 'pause429Ms', 'hostPause429Ms']);
            if (!isMs(d.streak, 1, 20)) c.err(`${at}.streak`, 'a whole number 1 to 20');
            if (!isMs(d.coolMs, 1000, DAY)) c.err(`${at}.coolMs`, 'ms 1000 to one day');
            if (d.never !== undefined && !(Array.isArray(d.never) && d.never.every((x) => typeof x === 'string' && ID_TEXT.test(x)))) c.err(`${at}.never`, 'short names');
            for (const n of ['pause429Ms', 'hostPause429Ms']) if (d[n] !== undefined && !isMs(d[n], 1000, 3600000)) c.err(`${at}.${n}`, 'ms 1000 to one hour');
        }
    }
    if (k.phased !== undefined) {
        const p = k.phased; const at = `${s}.phased`;
        if (!isObj(p)) c.err(at, 'an object { stepMs, reserveMs, settleMs, lateMs }');
        else {
            only(c, at, p, ['stepMs', 'reserveMs', 'settleMs', 'lateMs']);
            if (p.lateMs !== undefined && !isMs(p.lateMs, 100, 60000)) c.err(`${at}.lateMs`, 'ms 100 to 60000');
            if (!isMs(p.stepMs, 100, 30000)) c.err(`${at}.stepMs`, 'ms 100 to 30000');
            if (p.reserveMs !== undefined && !isMs(p.reserveMs, 0, 10000)) c.err(`${at}.reserveMs`, 'ms 0 to 10000');
            if (p.settleMs !== undefined && p.settleMs !== null && !isMs(p.settleMs, 0, 30000)) c.err(`${at}.settleMs`, 'null or ms 0 to 30000');
        }
    }
    if (k.emptyTrust !== undefined && k.emptyTrust !== 'plainOrAll') c.err(`${s}.emptyTrust`, "only 'plainOrAll'");
    if (k.untilDeadline !== undefined && k.untilDeadline !== true) c.err(`${s}.untilDeadline`, 'true (the server deadline ends the title, not limits.budgetMs)');
    if (k.partialText !== undefined) {
        const p = k.partialText;
        if (!isObj(p) || !Object.keys(p).length || !Object.entries(p).every(([n, v]) => ['unheard', 'throttled', 'dropped', 'itemAllFailed'].includes(n) && typeof v === 'string' && v.length <= 200)) c.err(`${s}.partialText`, '{ unheard, throttled, dropped, itemAllFailed }: texts up to 200 characters');
    }
    if (k.pairs !== undefined) {
        const p = k.pairs; const at = 'source.hosts.pairs';
        const origin = (v) => { try { const u = new URL(v); return u.protocol === 'https:' && u.pathname === '/' && !u.search && !u.hash && !u.username && `${u.origin}` === v.replace(/\/+$/, ''); } catch { return false; } };
        if (!isObj(p) || !Array.isArray(p.list) || !p.list.length || p.list.length > 4 || !p.list.every((x) => isObj(x) && origin(x.host) && origin(x.front))) c.err(at, '{ list: 1 to 4 { host, front } https origins, frontHeal }');
        else {
            only(c, at, p, ['list', 'frontHeal', 'fromConfig']);
            if (p.frontHeal !== undefined && typeof p.frontHeal !== 'boolean') c.err(`${at}.frontHeal`, 'true or false');
            const fc = p.fromConfig;
            if (fc !== undefined && !(isObj(fc) && Object.keys(fc).every((x) => ['field', 'host', 'front'].includes(x)) && ['field', 'host', 'front'].every((x) => typeof fc[x] === 'string' && /^[A-Za-z][A-Za-z0-9]{0,39}$/.test(fc[x])))) {
                c.err(`${at}.fromConfig`, '{ field, host, front }: a config field of { host, front } entries, by their names');
            }
        }
    }
    if (k.failStatus !== undefined && k.failStatus !== 'rank') c.err('source.hosts.walk.failStatus', "only 'rank'");
    if (k.goneCheck !== undefined && k.goneCheck !== 410) c.err('source.hosts.walk.goneCheck', 'only 410');
    if (k.throttle !== undefined) {
        const t = k.throttle;
        if (!isObj(t) || !isObj(t.challenge)) c.err('source.throttle', 'an object { challenge }');
        else { only(c, 'source.throttle', t, ['challenge']); only(c, 'source.throttle.challenge', t.challenge, ['pattern', 'header']); pattern(c, 'source.throttle.challenge.pattern', t.challenge.pattern); }
    }
}

function checkKeys(src, c) {
    if (!usesAny(src)) return;
    const k = keysOf(src);
    if (k.session !== undefined) checkSession(c, k.session);
    checkList(c, k, src);
    checkRest(c, k);
    const mode = isObj(src.sources) ? src.sources.mode : undefined;
    if (mode === 'phased' && !isObj(k.phased)) c.err('source.sources.phased', "needed by mode 'phased'");
    if (k.phased !== undefined && mode !== 'phased') c.err('source.sources.phased', "only with mode 'phased'");
    if (k.emptyTrust !== undefined && mode !== 'phased') c.err('source.sources.emptyTrust', "only with mode 'phased'");
    if (k.readInTurn !== undefined && !(k.readInTurn === true && mode === 'hedge')) c.err('source.sources.readInTurn', "true, only with mode 'hedge'");
    if (isObj(k.listPath) && k.listPath.addNamed !== undefined && mode !== 'phased') c.err('source.sources.askEach.listPath.addNamed', "only with mode 'phased'");
    const needsAsk = ['plain', 'query', 'listPath', 'times', 'fallbackWithout', 'learnOrder', 'coolDown', 'emptyTrust', 'partialText'].filter((n) => k[n] !== undefined);
    if (needsAsk.length && !(isObj(src.sources) && isObj(src.sources.askEach))) c.err('source.sources.askEach', 'needed');
    if ((k.pairs !== undefined || k.failStatus !== undefined || k.goneCheck !== undefined) && !Array.isArray(walkOf(src).list)) c.err('source.hosts.walk.list', 'needed by the host walk keys');
}

/** The frozen settings of this part for one record, or null when it writes none of its keys. */
function settingsOf(src) {
    if (!usesAny(src)) return null;
    const k = keysOf(src); const a = askEachOf(src);
    const r = k.session && k.session.request;
    const failOn = r && typeof r.failOn === 'string' ? { min: Number(r.failOn.slice(2, 5)), except: (r.failOn.match(/!(\d{3})/g) || []).map((x) => Number(x.slice(1))) } : { min: 400, except: [] };
    return {
        as: a.as || null,
        session: r ? { url: r.url, read: r.read || 'json', headers: r.headers || {}, value: r.value, okPath: r.okPath || null, okValue: has(r, 'okValue') ? r.okValue : undefined,
            failOn, onError: r.onError || null, marker: r.markerWithoutValue || null, stepMs: r.stepMs || null, badAnswer: r.badAnswer || null } : null,
        plain: k.plain ? { at: k.plain.at, label: k.plain.label || 'plain' } : null,
        query: k.query ? { each: k.query.each, extra: k.query.extra || {} } : null,
        listPath: k.listPath || null,
        times: k.times || null,
        fallbackWithout: k.fallbackWithout || null,
        learnOrder: k.learnOrder ? { reprobeMs: k.learnOrder.reprobeMs || null } : null,
        coolDown: k.coolDown ? { never: [], ...k.coolDown } : null,
        emptyTrust: k.emptyTrust || null,
        partialText: k.partialText || null,
        untilDeadline: k.untilDeadline === true,
        phased: k.phased ? { stepMs: k.phased.stepMs, reserveMs: k.phased.reserveMs || 0, settleMs: k.phased.settleMs === undefined ? null : k.phased.settleMs, lateMs: k.phased.lateMs || null } : null,
        pairs: k.pairs ? { list: k.pairs.list.map((p) => ({ host: p.host.replace(/\/+$/, ''), front: p.front.replace(/\/+$/, '') })), frontHeal: Boolean(k.pairs.frontHeal), fromConfig: k.pairs.fromConfig || null } : null,
        failStatus: k.failStatus || null,
        goneCheck: k.goneCheck || null,
        challenge: k.throttle ? k.throttle.challenge : null,
        readInTurn: k.readInTurn === true,
    };
}

/** Value names this part gives before step 0: session values, the session address, query text, the second list. */
function valuesBefore(src) {
    if (!usesAny(src)) return [];
    const k = keysOf(src);
    const r = isObj(k.session) && isObj(k.session.request) ? k.session.request : null;
    return [...(r && isObj(r.value) ? [...Object.keys(r.value), 'url'] : []), ...(k.query || k.plain ? ['query'] : []),
        ...(isObj(k.times) && typeof k.times.as === 'string' ? [k.times.as] : []), ...(k.pairs ? ['front'] : [])];
}

module.exports = { checkKeys, settingsOf, valuesBefore, keysOf, usesAny, isObj, askEachOf };
