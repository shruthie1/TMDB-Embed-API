'use strict';
// json-source flow: module-level pieces every part of the flow shares (one copy, so the symbols
// and weak maps are the same object in each part), and the profile of each source.engine.

// Title signal -> { fns, on }: the one abort listener all the title's outliving sources share (onTitleEnd).
const TITLE_END = new WeakMap();

const HOOK_CALLS_MAX = 6;
// P0b B2: link.entry, the raw object a master or file link came from, for step parts only (STEPS.on).
// Inside the pick it rides on this symbol key, which the engine's link copies keep and JSON never shows.
// The link a part sees gets a frozen copy as `entry`, not enumerable: a spread, JSON (rows, logs, the
// find cache) and Object.keys leave it out.
const ENTRY = Symbol('link entry');
function frozenCopy(v) {
    let c;
    try { c = structuredClone(v); } catch { c = JSON.parse(JSON.stringify(v)); }
    const freeze = (x) => { if (x && typeof x === 'object' && !Object.isFrozen(x)) { Object.freeze(x); for (const k of Object.keys(x)) freeze(x[k]); } };
    freeze(c);
    return c;
}
// P0b C3: the answer item (the object pick read the links from, after decode.body) for onAnswer, the same way:
// a symbol key inside the find, then `found.item`, a frozen copy made on first read, not enumerable.
const ITEM = Symbol('answer item');
function giveItem(found, from) {
    const raw = from && from[ITEM];
    if (!raw || typeof raw !== 'object') return found;
    let copy = null;
    Object.defineProperty(found, 'item', { get: () => (copy || (copy = frozenCopy(raw))), enumerable: false });
    return found;
}
function giveEntry(link, from) {
    if (from && from[ENTRY] && typeof from[ENTRY] === 'object') Object.defineProperty(link, 'entry', { value: frozenCopy(from[ENTRY]), enumerable: false });
    return link;
}
// P0b D9: the masters a source dropped on a failed read ([{ status, transient }]), keyed by the rows it gave
// or the error it threw; askRound passes them to the step parts (ctx.masterDrops, the late sourceDone).
const MASTER_DROPS = new WeakMap();
// P0b A6: the longest a part mode's source may read past the title budget.
const OUTLIVE_MAX_MS = 60000;

const PROFILES = Object.freeze({
    1: Object.freeze({ version: 1, lengthRule: 'oneLevel', find: 'oneRequest', limits: 'source', secrets: false, blocks: false }),
    2: Object.freeze({ version: 2, lengthRule: 'twoLevel', find: 'requests', limits: 'record', secrets: true, blocks: false }),
    3: Object.freeze({ version: 3, lengthRule: 'twoLevel', find: 'requests', limits: 'record', secrets: true, blocks: true }),
});
/** The settings profile of a source.engine value (3 and above: engine 3, as ENGINE_VERSION is the newest). */
function profileOf(version) {
    const v = Number.isInteger(version) ? version : 1;
    return v >= 3 ? PROFILES[3] : v === 2 ? PROFILES[2] : PROFILES[1];
}

const rowsNotListed = (why) => Object.assign([], { notListed: true, ...(why !== undefined ? { why } : {}) });

// ---- engine 1 steps (profile find 'oneRequest') ------------------------------------------------

// json-source.js DEFAULTS: the engine 1 buildRequest, decode, extract, pick and label.
// Engine 2 and 3 use its extract for a json, pattern or next-rsc answer.
const ONE = () => require('./json-source').DEFAULTS;

module.exports = { TITLE_END, HOOK_CALLS_MAX, ENTRY, frozenCopy, ITEM, giveItem, giveEntry, MASTER_DROPS, OUTLIVE_MAX_MS, PROFILES, profileOf, rowsNotListed, ONE };
