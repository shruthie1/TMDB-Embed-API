'use strict';
// Step parts, part 1: loading the parts from providers/types/steps/, the record views
// (baseView, heldPaths), the checks and the settings. jsonSourceSteps.js gives this and the
// call points (jsonSourceStepsCall.js) as one module.

const fs = require('fs');
const path = require('path');

const STEPS_DIR = path.join(__dirname, 'steps');
// The call points, in the order a title runs them.
// P0b added askValues, sourceDone, onReply, nameRow, findTitle and askSubtitles at the end (the order of the first ten is unchanged).
const POINTS = Object.freeze(['session', 'askPlan', 'hostOrder', 'onHost', 'hostsFailed', 'onAnswer', 'masterRead', 'rowOf', 'checkRow', 'finishRows',
    'askValues', 'sourceDone', 'onReply', 'nameRow', 'findTitle', 'askSubtitles', 'masterText']);
// P0b: block hooks a part may bring (jsonSourceHooks lists them beside the engine's own).
const HOOK_KINDS = Object.freeze(['decode']);
const HOOK_TAKES = Object.freeze(['root', 'value', 'body']);
// P0b: only numbered files are parts (1asks.js); other files beside them are the parts' helpers.
const PART_FILE = /^\d+[a-z][A-Za-z0-9]*\.js$/;
const PART_NAME = /^[a-z][a-zA-Z0-9]{0,19}$/;
const SEGMENT = /^[a-z][a-zA-Z0-9]{0,29}$/;
const VALUE_NAME = /^[a-z][a-zA-Z0-9]{0,19}$/;
// Engine 2 source keys a part may add keys inside (objects, not lists).
const ENGINE2_ROOTS = Object.freeze(['fields', 'pick', 'subtitles']);

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const has = (o, k) => isObj(o) && Object.prototype.hasOwnProperty.call(o, k);
const requestsCheck = () => require('./jsonSourceRequestsCheck');
const blocksCheck = () => require('./jsonSourceBlocksCheck');

// ---- loading ---------------------------------------------------------------------

/** The keys that already belong to the engine under a root (a part may not own them). */
function baseKeysOf(root) {
    const built = blocksCheck().BUILT;
    if (built[root]) return built[root].keys;
    if (root === 'pick') return ['item', 'titleId', 'episodes', ...blocksCheck().PICK_BLOCK_KEYS];
    if (root === 'fields') return [...new Set([...Object.values(requestsCheck().REQUEST_FIELD_KEYS).flat(), 'thumbs'])];
    if (root === 'subtitles') return requestsCheck().REQUEST_SUB_KEYS;
    return [];
}

function checkPart(part, file) {
    const bad = (why) => new Error(`step part ${file}: ${why}`);
    if (!isObj(part)) throw bad('must export an object');
    if (typeof part.name !== 'string' || !PART_NAME.test(part.name)) throw bad('name: a letter, then up to 19 letters or digits');
    if (!Array.isArray(part.owns)) throw bad('owns: a list of record key paths');
    for (const p of part.owns) {
        if (typeof p !== 'string') throw bad('owns: paths are strings');
        const seg = p.split('.');
        if (seg.length > 3 || !seg.every((x) => SEGMENT.test(x))) throw bad(`owns ${p}: 1 to 3 key names`);
        const [root, key] = seg;
        const blocks = requestsCheck().CAPABILITY_BLOCKS;
        if (!blocks.includes(root) && !ENGINE2_ROOTS.includes(root)) throw bad(`owns ${p}: not under a capability block or ${ENGINE2_ROOTS.join(', ')}`);
        if (seg.length === 1 && (blocksCheck().BUILT[root] || ENGINE2_ROOTS.includes(root))) throw bad(`owns ${p}: the engine runs this block; own keys inside it`);
        if (seg.length === 2 && (key === 'on' || baseKeysOf(root).includes(key))) throw bad(`owns ${p}: the engine owns this key`);
    }
    const runMode = part.runMode === undefined ? {} : part.runMode;
    if (!isObj(runMode) || !Object.values(runMode).every((f) => typeof f === 'function')) throw bad('runMode: { <mode>: function }');
    for (const m of Object.keys(runMode)) if (!VALUE_NAME.test(m) || blocksCheck().MODES.includes(m)) throw bad(`runMode ${m}: a new sources.mode value`);
    for (const fn of ['checkKeys', 'settingsOf']) if (typeof part[fn] !== 'function') throw bad(`${fn}: a function`);
    for (const fn of ['valuesBefore', 'takes', 'givesList', 'queryValues', 'keepsKinds', 'provesTitle', 'seesEmptyAnswer', 'endsAtDeadline', 'pageValues']) if (part[fn] !== undefined && typeof part[fn] !== 'function') throw bad(`${fn}: a function or absent`);
    const steps = part.steps === undefined ? {} : part.steps;
    if (!isObj(steps)) throw bad('steps: an object of call points');
    for (const [k, f] of Object.entries(steps)) {
        if (!POINTS.includes(k)) throw bad(`steps.${k}: not a call point (${POINTS.join(', ')})`);
        if (typeof f !== 'function') throw bad(`steps.${k}: a function`);
    }
    // P0b D1: hooks: { decode: { <hook name>: { fn, takes, about } } }. The hook name rule applies.
    const hooks = part.hooks === undefined ? {} : part.hooks;
    if (!isObj(hooks)) throw bad('hooks: { decode: { <name>: { fn, takes, about } } }');
    const ownHooks = {};
    for (const [kind, set] of Object.entries(hooks)) {
        if (!HOOK_KINDS.includes(kind) || !isObj(set)) throw bad(`hooks.${kind}: only ${HOOK_KINDS.join(', ')}, an object of named hooks`);
        ownHooks[kind] = {};
        for (const [name, h] of Object.entries(set)) {
            const H = require('./jsonSourceHooks');
            const problem = H.nameProblem(name, H.recordIds());
            if (problem) throw bad(`hooks.${kind}.${name}: ${problem}`);
            if (!isObj(h) || typeof h.fn !== 'function' || !HOOK_TAKES.includes(h.takes)) throw bad(`hooks.${kind}.${name}: { fn, takes: ${HOOK_TAKES.join(' | ')}, about }`);
            ownHooks[kind][name] = Object.freeze({ fn: h.fn, takes: h.takes, about: String(h.about || '').slice(0, 200) });
        }
    }
    return Object.freeze({ ...part, owns: Object.freeze([...part.owns]), runMode: Object.freeze({ ...runMode }), steps: Object.freeze({ ...steps }), hooks: Object.freeze(ownHooks) });
}

/** Loads every part file of `dir` (sorted by file name). Throws on a bad part or a key owned twice. */
function loadFrom(dir) {
    let names = [];
    try { names = fs.readdirSync(dir).filter((n) => PART_FILE.test(n)).sort(); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    return assemble(names.map((n) => checkPart(require(path.join(dir, n)), n)));
}

function assemble(parts) {
    const owner = new Map();
    const modes = {};
    const hooks = {};
    const names = new Set();
    for (const p of parts) {
        if (names.has(p.name)) throw new Error(`step part ${p.name}: name used twice`);
        names.add(p.name);
        for (const k of p.owns) {
            for (const [other, who] of owner) {
                if (other === k || other.startsWith(`${k}.`) || k.startsWith(`${other}.`)) throw new Error(`step part ${p.name}: ${k} is owned by ${who}`);
            }
            owner.set(k, p.name);
        }
        for (const m of Object.keys(p.runMode)) {
            if (modes[m]) throw new Error(`step part ${p.name}: mode ${m} is run by ${modes[m].name}`);
            modes[m] = p;
        }
        for (const [kind, set] of Object.entries(p.hooks)) {
            hooks[kind] = hooks[kind] || {};
            for (const name of Object.keys(set)) {
                if (hooks[kind][name] || require('./jsonSourceHooks').engineBlockNames(kind).includes(name)) throw new Error(`step part ${p.name}: hook ${kind} ${name} is registered twice`);
                hooks[kind][name] = set[name];
            }
        }
    }
    return Object.freeze({ parts: Object.freeze(parts), owner, modes, hooks });
}

let loaded = null;
const current = () => { if (!loaded) loaded = loadFrom(STEPS_DIR); return loaded; };

/** Tests: run with these parts in place of the folder's; returns the undo. */
function _use(parts) {
    const before = loaded;
    loaded = assemble(parts.map((p, i) => checkPart(p, `test part ${i}`)));
    return () => { loaded = before; };
}

// ---- record views ----------------------------------------------------------------

const getPath = (o, seg) => seg.reduce((x, k) => (has(x, k) ? x[k] : undefined), o);

/** The paths parts hold in this record: owned keys it writes, then keys a part takes over. */
function heldPaths(source) {
    const out = [];
    if (!isObj(source)) return out;
    for (const k of current().owner.keys()) if (getPath(source, k.split('.')) !== undefined) out.push(k);
    for (const p of current().parts) {
        if (!p.takes) continue;
        for (const k of p.takes(source) || []) if (typeof k === 'string' && getPath(source, k.split('.')) !== undefined) out.push(k);
    }
    return out;
}

/** The source without the keys parts hold: what the engine's own checks and settings see. */
function baseView(source) {
    const held = heldPaths(source);
    if (!held.length) return source;
    const out = { ...source };
    for (const k of held) {
        const seg = k.split('.');
        let at = out;
        for (let i = 0; i < seg.length - 1; i++) {
            if (!isObj(at[seg[i]])) { at = null; break; }
            at[seg[i]] = { ...at[seg[i]] };
            at = at[seg[i]];
        }
        if (at) delete at[seg[seg.length - 1]];
    }
    // P0b: a key whose every field a part holds (decode.body { dataField }) is on for the engine: `true`.
    for (const k of held) {
        const seg = k.split('.');
        if (seg.length !== 3) continue;
        const parent = getPath(out, seg.slice(0, 2));
        if (isObj(parent) && !Object.keys(parent).length && !held.includes(seg.slice(0, 2).join('.'))) out[seg[0]][seg[1]] = true;
    }
    // A block left with no key but `on` (or none) is gone.
    for (const k of Object.keys(out)) if (isObj(out[k]) && isObj(source[k]) && Object.keys(source[k]).length && !Object.keys(out[k]).some((x) => x !== 'on')) delete out[k];
    return out;
}

// ---- checks and settings ---------------------------------------------------------

/** Every part checks its keys; rules between parts (one taker per key, server side). */
function checkAll(source, c, { partial = false } = {}) {
    if (!isObj(source) || !current().parts.length) return;
    const takers = new Map();
    for (const p of current().parts) {
        for (const k of (p.takes ? p.takes(source) || [] : [])) {
            if (takers.has(k)) c.err(`source.${k}`, `taken by two steps (${takers.get(k)}, ${p.name})`);
            else takers.set(k, p.name);
        }
        p.checkKeys(source, c, { partial });
    }
    for (const k of heldPaths(source)) {
        const root = k.split('.')[0];
        if (isObj(source[root]) && source[root].on === 'device') c.err(`source.${root}.on`, 'shared engine steps run on the server only');
    }
    const seen = new Set();
    for (const n of valuesBefore(source)) {
        if (seen.has(n)) c.err('source', `value name used twice: ${n}`);
        seen.add(n);
    }
}

/** { <part>: settings } for the parts this record uses, or null. Server side only. */
function settingsOf(source, { side = 'server' } = {}) {
    if (side !== 'server' || !isObj(source) || !current().parts.length) return null;
    const out = {};
    for (const p of current().parts) {
        const v = p.settingsOf(source, { side });
        if (v !== null && v !== undefined) out[p.name] = v;
    }
    return Object.keys(out).length ? out : null;
}

/** Value names parts give before the first step ({v.<name>} in any template). */
function valuesBefore(source) {
    if (!isObj(source)) return [];
    return current().parts.flatMap((p) => (p.valuesBefore ? (p.valuesBefore(source) || []).filter((n) => typeof n === 'string' && VALUE_NAME.test(n)) : []));
}

/**
 * Value names a part marks as page values: record-listed text, never a secret, that may fill playback headers
 * ({v.<name>} in a row or read header). Only names the part also gives before step 0 count.
 */
function pageValues(source) {
    if (!isObj(source)) return [];
    const given = new Set(valuesBefore(source));
    return current().parts.flatMap((p) => (p.pageValues ? (p.pageValues(source) || []).filter((n) => given.has(n)) : []));
}

/** P0b: true when a part gives the askEach list at run time (askPlan), so the record may leave sources.askEach.list out. */
function givesList(source) {
    if (!isObj(source)) return false;
    return current().parts.some((p) => p.givesList && p.givesList(source) === true);
}

/**
 * P0b B7: entry kinds (lower-case words) a part turns into rows itself in a master record with fields.kind:
 * such entries pass the engine's kind filter and their link carries `kind`. Only parts this record uses.
 */
const KIND_WORD = /^[a-z][a-z0-9]{0,15}$/;
function keptKinds(source) {
    if (!isObj(source)) return [];
    const out = new Set();
    for (const p of current().parts) {
        if (!p.keepsKinds || p.settingsOf(source, { side: 'server' }) == null) continue;
        const list = p.keepsKinds(source);
        if (list == null) continue;
        if (!Array.isArray(list) || !list.every((k) => typeof k === 'string' && KIND_WORD.test(k))) throw wrong(p, 'keepsKinds', 'null or [lower-case word]');
        for (const k of list) out.add(k);
    }
    return [...out];
}

/** P0b: value names a part gives as query text, written {v.<name>?} in a request address (blank = nothing, filled raw). */
function queryValues(source) {
    if (!isObj(source)) return [];
    return current().parts.flatMap((p) => (p.queryValues ? (p.queryValues(source) || []).filter((n) => typeof n === 'string' && VALUE_NAME.test(n)) : []));
}

/** The part that owns a key path (itself or a key above it), or null. Tests skip such paths in "not built" lists. */
function ownerOf(keyPath) {
    for (const [k, who] of current().owner) if (keyPath === k || keyPath.startsWith(`${k}.`)) return who;
    return null;
}

/** The part that runs sources.mode `m`, or null. */
const modeOwner = (m) => current().modes[m] || null;

const wrong = (p, point, want) => new Error(`step part ${p.name}: ${point} must return ${want}`);

module.exports = { POINTS, STEPS_DIR, PART_FILE, HOOK_KINDS, HOOK_TAKES, VALUE_NAME, isObj, has, wrong, loadFrom, _use, current, baseView, heldPaths, checkAll, settingsOf, valuesBefore, pageValues, givesList, queryValues, keptKinds, modeOwner, ownerOf };
