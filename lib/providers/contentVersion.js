'use strict';
// A per-provider content version for every cache that holds a provider's rows
// (review 2026-12-26, finding 1): the route caches (hits, empties), the
// streams memo, late answers and last-known-good.
//
// What finds the stream is the record without label, group, order, state and
// favourite (lib/providers/adminTest.js contentHash). An edit of only those
// keeps cached rows. A content change, or a turn off or on, moves the
// provider's epoch on, so rows cached before it are never served again:
// off then on does not bring back rows found before.
//
// epochOf(): process memory, only ever grows (the caches are process memory
// too). Last-known-good outlives a restart: its rows carry stampOf(), the
// content hash, and a row stored before changedAt() is not served.

const records = require('./records');
const { contentHash } = require('./adminTest');

const seen = new Map(); // id -> { hash, on, epoch, at }
const listeners = new Set();

function look(r) { return { hash: contentHash(r), on: r.state === 'on' }; }

function refresh() {
    const moved = [];
    const ids = new Set();
    for (const r of records.all()) {
        ids.add(r.id);
        const now = look(r);
        const prev = seen.get(r.id);
        if (!prev) { seen.set(r.id, { ...now, epoch: 0 }); continue; }
        if (prev.hash !== now.hash || prev.on !== now.on) { seen.set(r.id, { ...now, epoch: prev.epoch + 1, at: Date.now() }); moved.push(r.id); }
    }
    // A deleted custom record: its rows go too.
    for (const [id, prev] of seen) if (!ids.has(id) && prev.on) { seen.set(id, { hash: null, on: false, epoch: prev.epoch + 1, at: Date.now() }); moved.push(id); }
    for (const fn of [...listeners]) { try { if (moved.length) fn(moved); } catch (e) { console.warn(`[providers] content listener failed: ${e.message}`); } }
    return moved;
}

// Every record change is read at once, so a quick off then on still moves the
// epoch twice even when no request ran between them.
let at = -1;
const current = () => { if (at !== records.revision()) { at = records.revision(); refresh(); } };
records.onChange(() => current());

/** The provider's epoch: 0 at start, one more after each content change or turn off/on. */
function epochOf(id) { current(); const s = seen.get(String(id || '').toLowerCase()); return s ? s.epoch : 0; }

/** Every provider's epoch, for a cache that holds rows of many providers. */
function epochs() { current(); return Object.fromEntries([...seen].map(([id, s]) => [id, s.epoch])); }

/** The provider's content hash ('' for no record): kept with stored rows that outlive a restart. */
const stamps = records.live(() => new Map(records.all().map((r) => [r.id, contentHash(r)])));
function stampOf(id) { return stamps().get(String(id || '').toLowerCase()) || ''; }

/** When the epoch last moved in this process (0: not since start). Rows stored before it are not served. */
function changedAt(id) { current(); const s = seen.get(String(id || '').toLowerCase()); return (s && s.at) || 0; }

/** fn(ids) after providers' content or on/off state changed. */
function onContentChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }

module.exports = { epochOf, epochs, stampOf, changedAt, onContentChange };
