'use strict';
// Memory books of the shared engine steps (docs/provider-engine3-spec.md rule 0.9).
//
// One store per record id, kept in this module, so a direct call and a linked
// page's child call (both through providers/registry.js) share it. A change of the
// record's source JSON starts a new store. A trial call gets a store of its own
// that is never kept, so an admin trial writes no book.
//
// Each step part reads and writes only its own scope: books.of(rec).scope(partName).
// A book has a life (ttlMs) and a size cap (max); the oldest entry leaves first.

const STORES = new Map();
// P0b D5: clears per record id (clearRecord, a host heal): a title compares it with its start (ctx.sameConfig).
const CLEARS = new Map();
let watching = false;
function watchHosts() {
    if (watching) return;
    watching = true;
    require('../../utils/upstreamBase').onHostApplied((name) => clearRecord(name));
}

const BOOK_NAME = /^[a-z][a-zA-Z0-9]{0,29}$/;
const TTL_MAX_MS = 7 * 24 * 3600 * 1000;
const MAX_ENTRIES = 5000;

function newBook({ ttlMs = null, max = 500, now = Date.now } = {}) {
    if (ttlMs !== null && !(Number.isInteger(ttlMs) && ttlMs > 0 && ttlMs <= TTL_MAX_MS)) throw new Error(`book ttlMs: whole milliseconds 1 to ${TTL_MAX_MS}, or null`);
    if (!(Number.isInteger(max) && max > 0 && max <= MAX_ENTRIES)) throw new Error(`book max: 1 to ${MAX_ENTRIES}`);
    const map = new Map();
    const live = (k) => {
        const e = map.get(k);
        if (!e) return null;
        if (e.until !== null && now() >= e.until) { map.delete(k); return null; }
        return e;
    };
    return {
        get(k) { const e = live(k); return e ? e.value : undefined; },
        has(k) { return live(k) !== null; },
        set(k, value) {
            map.delete(k);
            map.set(k, { value, until: ttlMs === null ? null : now() + ttlMs });
            while (map.size > max) map.delete(map.keys().next().value);
            return value;
        },
        delete(k) { return map.delete(k); },
        keys() { return [...map.keys()].filter((k) => live(k) !== null); },
        size() { return this.keys().length; },
        clear() { map.clear(); },
    };
}

function newStore() {
    const scopes = new Map();
    return {
        scope(part) {
            if (typeof part !== 'string' || !BOOK_NAME.test(part)) throw new Error('book scope: a step part name');
            let books = scopes.get(part);
            if (!books) { books = new Map(); scopes.set(part, books); }
            return {
                /** The book `name` of this part; options apply when it is first opened. */
                book(name, opts) {
                    if (typeof name !== 'string' || !BOOK_NAME.test(name)) throw new Error('book name: a letter, then letters or digits');
                    let b = books.get(name);
                    if (!b) { b = newBook(opts); books.set(name, b); }
                    return b;
                },
                clear() { for (const b of books.values()) b.clear(); },
            };
        },
    };
}

/** The store of a record ({ id, source }); { trial: true } gives a store that is not kept. */
function of(rec, { trial = false } = {}) {
    if (trial) return newStore();
    watchHosts();
    const text = JSON.stringify(rec && rec.source);
    let st = STORES.get(rec.id);
    if (!st || st.text !== text) {
        st = { text, store: newStore() };
        STORES.set(rec.id, st);
    }
    return st.store;
}

/** Forgets every book of one record (a host heal or a config identity change). */
function clearRecord(id) { STORES.delete(id); CLEARS.set(id, (CLEARS.get(id) || 0) + 1); }

/** P0b D5: how many times the books of record `id` were cleared. */
function generation(id) { watchHosts(); return CLEARS.get(id) || 0; }

/** P0b D5: true when a newer source of this record id holds the store (the record was edited since). */
function stale(rec) {
    const st = STORES.get(rec.id);
    return Boolean(st) && st.text !== JSON.stringify(rec && rec.source);
}

function _reset() { STORES.clear(); CLEARS.clear(); }

module.exports = { of, clearRecord, generation, stale, _reset, _newBook: newBook };
