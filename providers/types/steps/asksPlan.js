'use strict';
// Part A: what is asked and in what order (askPlan, askValues). No server names here.

const at = (o, path) => path.split('.').reduce((x, k) => (x !== null && typeof x === 'object' ? x[k] : undefined), o);
const firstAt = (o, paths) => { for (const p of paths || []) { const v = at(o, p); if (v !== undefined && v !== null && v !== '') return v; } return undefined; };
const TIMES_SEP = '~';
const { itemAt } = require('./itemPath');

let variantsBook = null;
/** The learned order book (lib/selfheal/variants, shared). Tests set their own. */
const variants = () => variantsBook || require('../../../lib/selfheal/variants').variantBook();
const setVariants = (b) => { variantsBook = b; };

/** Ids from text: the pattern's group is a JSON list of ids or of objects (idPath, else `id`). */
function idsFromText(text, l) {
    const m = new RegExp(l.pattern, 'i').exec(String(text || ''));
    const raw = m && m[1];
    if (!raw || raw.length > 65536) return null;
    let list;
    try { list = JSON.parse(raw); } catch { return null; }
    return idsOf(list, l);
}

/** Ids of a list: plain names, or objects read by idPath (first present path, default `id`). Bad ids are left out. */
function idsOf(list, l) {
    if (!Array.isArray(list)) return null;
    const re = l.idPattern ? new RegExp(l.idPattern, 'i') : /^[A-Za-z0-9_.-]{1,40}$/;
    const ids = list.map((x) => (x !== null && typeof x === 'object' ? firstAt(x, l.idPath || ['id']) : x))
        .filter((x) => typeof x === 'string' || Number.isFinite(x)).map(String).filter((x) => re.test(x));
    return ids.length ? [...new Set(ids)].slice(0, 32) : null;
}

/** Labels by id for a list read from an answer (label paths, first present). */
function labelsOf(list, l) {
    const out = {};
    if (!Array.isArray(list) || !l.label) return out;
    for (const x of list) {
        if (x === null || typeof x !== 'object') continue;
        const id = firstAt(x, l.idPath || ['id']);
        const label = firstAt(x, l.label);
        if (id !== undefined && label !== undefined) out[String(id)] = String(label);
    }
    return out;
}

/**
 * The item list: from the session text or an earlier answer, kept `cacheMs` in the books,
 * else the fallback until a list is read. Returns { ids, labels, read } (read: this call read a list).
 */
function listOf(ctx, l, sessionText, answer) {
    const book = l.cacheMs ? ctx.books.book('list', { ttlMs: l.cacheMs, max: 1 }) : null;
    if (l.from === 'session') {
        // A trial asks the plain ask only: it reads no list and uses no kept one.
        if (ctx.trial) return { ids: [], labels: {}, read: false };
        const ids = sessionText != null ? idsFromText(sessionText, l) : null;
        const kept = book ? book.get('ids') : null;
        if (ids) {
            if (book) book.set('ids', ids);
            // withKept: the kept list (else the fallback) is asked too, then the read ids it does not hold.
            // fresh: the ids this call read (a host pause holds the kept list back, not these).
            if (l.withKept === true) { const first = kept || l.fallback || []; return { ids: [...first, ...ids.filter((x) => !first.includes(x))], labels: {}, read: true, fresh: ids }; }
            return { ids, labels: {}, read: true };
        }
        return { ids: kept || l.fallback || [], labels: {}, read: false };
    }
    const list = l.path ? itemAt(answer, l.path, ctx.values || {}) : answer;
    return { ids: idsOf(list, l) || [], labels: labelsOf(list, l), read: true };
}

/** The item an answer names at `l.addNamed` (JSON text), when it is a good id; else null. */
function namedIn(text, l) {
    let root;
    try { root = JSON.parse(String(text || '')); } catch { return null; }
    const v = at(root, l.addNamed);
    const ids = typeof v === 'string' || Number.isFinite(v) ? idsOf([v], l) : null;
    return ids ? ids[0] : null;
}

/** The plain ask's place: first or last in the list (the learned order may move it). */
const withPlain = (ids, plain) => (!plain ? ids : plain.at === 'first' ? [plain.label, ...ids] : [...ids, plain.label]);

/** Item values with the second list: one value per item and second-list value. */
const crossed = (ids, times) => (times ? ids.flatMap((id) => times.list.map((t) => `${id}${TIMES_SEP}${t}`)) : ids);
const splitValue = (v) => { const i = String(v).lastIndexOf(TIMES_SEP); return i < 0 ? [String(v), null] : [String(v).slice(0, i), String(v).slice(i + 1)]; };

/** The values one ask adds: query text (blank for the plain ask) and the second-list value. */
function askValuesOf(set, value) {
    const out = {};
    const [id, t] = splitValue(value);
    if (set.times) { out[set.as] = id; out[set.times.as] = t || ''; }
    // fallbackWithout.field: the fallback ask sends no item, so the body field written {v.<as>} is left out.
    if (set.fallbackWithout && set.fallbackWithout.field && id === set.fallbackWithout.label) out[set.as] = null;
    if (set.query || set.plain) {
        const plain = set.plain && value === set.plain.label;
        out.query = plain || !set.query ? '' : set.query.each.split(`{v.${set.as}}`).join(encodeURIComponent(id)) + (set.query.extra[id] || '');
    }
    return out;
}

module.exports = { namedIn, listOf, withPlain, crossed, splitValue, askValuesOf, idsOf, idsFromText, labelsOf, variants, setVariants, TIMES_SEP };
