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
// too).
//
// Last-known-good outlives a restart and a deploy (review round 2, 2026-12-26):
// - stampOf() hashes only what changes which streams are found or how they
//   play: every field except STAMP_EXCLUDED, so a new field counts by default.
//   A deploy that moves routeCheckedAt, a label or a note keeps good rows.
//   The stamp is versioned; a row with no stamp or an older one is
//   kept (rows already on the VM survive the deploy).
// - changedAt(): when the stamp or the on/off state last changed, kept in
//   SQLite (provider_content_seen), so off, on, restart still refuses rows
//   found before the turn off.

const records = require('./records');
const { contentHash } = require('./adminTest');

const seen = new Map(); // id -> { hash, on, epoch, at }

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

// Fields that do not change which streams are found or how they play. Any
// field not listed here counts. adminFields, adminLocked and demuxGate moved
// from code into the records (2026-12-29): listed so the stamps stay as before.
const STAMP_EXCLUDED = Object.freeze(['label', 'group', 'order', 'favourite', 'state', 'routeCheckedAt', 'proxyReason', 'scored', 'heal',
    'adminFields', 'adminLocked', 'demuxGate']);
// `client` flags that only steer the player (added 2026-12-30): the streams found stay the same.
const STAMP_EXCLUDED_CLIENT = Object.freeze(['retryFirst404', 'rankLast', 'audioHalf']);
// Raise it when a field leaves or enters every record with no change to the
// streams: rows and change times of the older format are kept. v3 (2026-12-29):
// `entry` left the records.
const STAMP_VERSION = 'v3:';
const crypto = require('crypto');
const canonical = (v) => (Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object'
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])])) : v);
/** The stream stamp of one record. `limits` counts only for segmentTimeoutMs (how a segment plays). */
function streamStamp(record) {
    const rest = Object.fromEntries(Object.entries(record).filter(([k]) => !STAMP_EXCLUDED.includes(k)));
    if (rest.client) rest.client = Object.fromEntries(Object.entries(rest.client).filter(([k]) => !STAMP_EXCLUDED_CLIENT.includes(k)));
    if ('limits' in rest) rest.limits = rest.limits && rest.limits.segmentTimeoutMs ? { segmentTimeoutMs: rest.limits.segmentTimeoutMs } : null;
    return STAMP_VERSION + crypto.createHash('sha256').update(JSON.stringify(canonical(rest))).digest('hex').slice(0, 32);
}
/** True for a stamp this code wrote; an older or missing one is never a reason to drop a row. */
const isCurrentStamp = (s) => typeof s === 'string' && s.startsWith(STAMP_VERSION);

/** The provider's stream stamp ('' for no record): kept with stored rows that outlive a restart. */
const stamps = records.live(() => new Map(records.all().map((r) => [r.id, streamStamp(r)])));
function stampOf(id) { return stamps().get(String(id || '').toLowerCase()) || ''; }

// Durable change times. Only a record change event writes them (never a
// first read), so a server that reads before its store loaded cannot record
// a change that did not happen. A provider seen for the first time while on
// is recorded with time 0: rows already stored stay. One seen first while
// off is recorded with the current time: its older rows are not served.
const storeOf = () => require('../../utils/store').getStore();
const lastSeen = new Map(); // id -> { stamp, on, at }
function seenRow(id) {
    if (!lastSeen.has(id)) {
        let row = null;
        try { row = storeOf().providerSeenGet(id); } catch { row = null; }
        lastSeen.set(id, row);
    }
    return lastSeen.get(id);
}
function noteChange() {
    const now = Date.now();
    const live = new Map(records.all().map((r) => [r.id, r]));
    const ids = new Set([...live.keys(), ...lastSeen.keys()]);
    for (const id of ids) {
        const r = live.get(id);
        const cur = { stamp: r ? streamStamp(r) : '', on: Boolean(r && r.state === 'on') };
        const prev = seenRow(id);
        if (prev && prev.stamp === cur.stamp && prev.on === cur.on) continue;
        // First seen: on keeps every stored row (time 0); off refuses them.
        // An older stamp format says nothing about the content: the time stays.
        const formatOnly = prev && r && prev.on === cur.on && !isCurrentStamp(prev.stamp);
        const next = { ...cur, at: formatOnly ? prev.at : prev || !cur.on ? now : 0 };
        lastSeen.set(id, next);
        try { storeOf().providerSeenPut(id, next.stamp, next.on, next.at); } catch (e) { console.warn(`[providers] change time not kept for ${id}: ${e.message}`); }
    }
}
records.onChange(() => noteChange());

/** When the provider's stream stamp or on/off state last changed (0: never seen change). Rows stored before it are not served. */
function changedAt(id) { const r = seenRow(String(id || '').toLowerCase()); return (r && r.at) || 0; }

module.exports = { epochOf, epochs, stampOf, streamStamp, isCurrentStamp, changedAt, STAMP_EXCLUDED };
