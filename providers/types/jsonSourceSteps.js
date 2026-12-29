'use strict';
// Step parts of the shared engine (wave 4 interface, moves/w4-design/INTERFACE.md).
//
// A step part is one file in providers/types/steps/. It names the record keys it
// owns, checks them, gives their settings, and runs at fixed call points of the
// flow (jsonSourceFlow.js). Nothing else lists a part's keys: this registry reads
// them from the part, so a new part needs no edit to any shared file.
//
// A part does nothing for a record that writes none of its keys (its settings are
// null), and with no part loaded every function here returns its input unchanged.
// Parts run on the server only.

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
const V2 = () => require('./jsonSource2');
const V3 = () => require('./jsonSource3Check');

// ---- loading ---------------------------------------------------------------------

/** The keys that already belong to the engine under a root (a part may not own them). */
function baseKeysOf(root) {
    const built = V3().BUILT;
    if (built[root]) return built[root].keys;
    if (root === 'pick') return ['item', 'titleId', 'episodes', ...V3().PICK_V3_KEYS];
    if (root === 'fields') return [...new Set([...Object.values(V2().FIELD_KEYS_V2).flat(), 'thumbs'])];
    if (root === 'subtitles') return V2().SUB_KEYS_V2;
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
        const blocks = V2().CAPABILITY_BLOCKS;
        if (!blocks.includes(root) && !ENGINE2_ROOTS.includes(root)) throw bad(`owns ${p}: not under a capability block or ${ENGINE2_ROOTS.join(', ')}`);
        if (seg.length === 1 && (V3().BUILT[root] || ENGINE2_ROOTS.includes(root))) throw bad(`owns ${p}: the engine runs this block; own keys inside it`);
        if (seg.length === 2 && (key === 'on' || baseKeysOf(root).includes(key))) throw bad(`owns ${p}: the engine owns this key`);
    }
    const runMode = part.runMode === undefined ? {} : part.runMode;
    if (!isObj(runMode) || !Object.values(runMode).every((f) => typeof f === 'function')) throw bad('runMode: { <mode>: function }');
    for (const m of Object.keys(runMode)) if (!VALUE_NAME.test(m) || V3().MODES.includes(m)) throw bad(`runMode ${m}: a new sources.mode value`);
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

// ---- call points -----------------------------------------------------------------

const partsOf = (s) => (s && s.run && isObj(s.run.blocks.parts) ? s.run.blocks.parts : null);
// A record's config identity: the values, as healed now, of the config fields its source reads (named as a
// field or seedField value, a configFields or heal.fields key, or a {config.x} / {heal.x} placeholder), the
// source itself and the heal start host (below). A change
// since the record's last title clears its books, as a host heal does, so a late answer of a title from before
// the change is not kept (sameConfig). A field no request reads (an admin toggle) keeps learnt pauses and lists.
const IDENTITY = new Map();
const READ_FIELDS = new WeakMap();
function readFields(rec) {
    if (READ_FIELDS.has(rec)) return READ_FIELDS.get(rec);
    const names = new Set();
    const walk = (v) => {
        if (Array.isArray(v)) { v.forEach(walk); return; }
        if (typeof v === 'string') { for (const m of v.matchAll(/\{(?:config|heal)\.([A-Za-z0-9_]+)/g)) names.add(m[1]); return; }
        if (!isObj(v)) return;
        for (const [k, x] of Object.entries(v)) {
            if ((k === 'field' || k === 'seedField') && typeof x === 'string') names.add(x);
            if ((k === 'configFields' || k === 'fields') && isObj(x)) Object.keys(x).forEach((n) => names.add(n));
            walk(x);
        }
    };
    walk(rec.source);
    const out = Object.keys(rec.config).filter((k) => names.has(k)).sort();
    READ_FIELDS.set(rec, out);
    return out;
}
// What the requests read beyond config: the record's source (a record edit moves a path) and, with a heal
// start host, the address a title starts from (a host heal that expires goes back to the listed address
// without onHostApplied).
const SOURCE_SUM = new WeakMap();
function sourceSum(rec) {
    if (!SOURCE_SUM.has(rec)) SOURCE_SUM.set(rec, require('crypto').createHash('sha256').update(JSON.stringify(rec.source)).digest('hex'));
    return SOURCE_SUM.get(rec);
}
function startHostOf(s) {
    const b = s.run && s.run.blocks;
    if (!b || !(b.healMove || b.startHost)) return null;
    return require('./jsonSource3').startOf(s.rec, b, s.d);
}
function configCheck(s) {
    const cfg = s && s.rec && s.rec.config;
    const d = s && s.d;
    if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg) || !d || typeof d.healValue !== 'function') return;
    let id;
    try { id = JSON.stringify([readFields(s.rec).map((k) => [k, d.healValue(s.rec.id, k, cfg[k])]), sourceSum(s.rec), startHostOf(s)]); } catch { return; }
    const was = IDENTITY.get(s.rec.id);
    IDENTITY.set(s.rec.id, id);
    if (was !== undefined && was !== id) Books().clearRecord(s.rec.id);
}

/** True when this title runs at least one part. */
const on = (s) => Boolean(partsOf(s));

// P0b: one record per title run (s.run is new for each title and shared by its sources).
// gen: the record's clear count at the title start (sameConfig); returned: the urls the title returned.
const TITLES = new WeakMap();
const Books = () => require('./jsonSourceBooks');
function titleOf(s) {
    let t = TITLES.get(s.run);
    if (!t) {
        let gave;
        const returned = new Promise((ok) => { gave = ok; });
        t = { parts: {}, phase: null, trialBooks: null, gen: Books().generation(s.rec.id), returned, gave, drops: [] };
        TITLES.set(s.run, t);
    }
    return t;
}

/**
 * P0b D5: the title's end. `work` is the title's promise; its rows' urls (none when it failed or
 * gave none) resolve ctx.returnedUrls(), which a late source reads after the title returned.
 */
async function returning(s, work) {
    const t = titleOf(s);
    try {
        const rows = await work;
        t.gave(Array.isArray(rows) ? rows.map((r) => r && r.url).filter((u) => typeof u === 'string') : []);
        return rows;
    } catch (e) { t.gave([]); throw e; }
}

/**
 * P0b: the ask phase of one title, shared by every part. It ends once: when every source of the
 * phase is done (sourceDone), when a part ends it (end(why)), or when the sources' mode returns.
 * `parallel` is false for modes that ask one source after another (inTurn, hedge): a part must not
 * wait for the end inside a source there, or the next source never starts.
 */
function newPhase(names, parallel) {
    let endIt;
    const ended = new Promise((ok) => { endIt = ok; });
    const done = new Map();
    let why = null;
    let list = Object.freeze([...names]);
    const phase = {
        // The sources of the phase; a part mode may add one while it runs (runs.add, P0b A5).
        get names() { return list; },
        parallel: Boolean(parallel), ended,
        isEnded: () => why !== null,
        // null until the phase ends, then why it ended.
        why: () => why,
        isDone: (i) => done.has(i),
        // { value, ok, links, error, cut } of source i once it is done, else null.
        info: (i) => (done.has(i) ? done.get(i) : null),
        end(reason) { if (why === null) { why = String(reason || 'ended'); endIt(why); } return why; },
    };
    const addName = (v) => { list = Object.freeze([...list, v]); };
    return { phase: Object.freeze(phase), done, addName };
}

/** P0b: starts the ask phase of this title (sources in plan order). Returns the engine's handle. */
function startPhase(s, names, parallel) {
    const t = titleOf(s);
    const p = newPhase(names, parallel);
    t.phase = p;
    return p;
}

const phaseOf = (s) => (s && s.run ? titleOf(s).phase : null);

/** P0b D9: masters a source read on time dropped on a failed read ([{ status, transient }]), for ctx.masterDrops(). */
function noteDrops(s, drops) {
    if (!on(s) || !Array.isArray(drops)) return;
    titleOf(s).drops.push(...drops.map((d) => Object.freeze({ status: d.status, transient: Boolean(d.transient) })));
}

function ctxFor(s, p, ctx0) {
    const ctx = ctx0 || {};
    const t = titleOf(s);
    // A trial call gets a store that is not kept; one per title, so its parts see their own writes.
    let books;
    if (ctx.trial) { if (!t.trialBooks) t.trialBooks = Books().of(s.rec, { trial: true }); books = t.trialBooks.scope(p.name); }
    else books = Books().of(s.rec).scope(p.name);
    if (!t.parts[p.name]) t.parts[p.name] = {};
    const ph = t.phase ? t.phase.phase : null;
    // P0b R3: ms left in the title budget (the engine's own deadline: startedAt + budgetMs), never below 0.
    const leftMs = () => Math.max(0, (s.startedAt || Date.now()) + (s.budgetMs || 12000) - Date.now());
    // P0b R8: the row's name and title again, by the parts that name rows (nameRow).
    const renameRow = (row) => nameRow(s, ctx, row);
    // P0b R5: the engine's header fill for this source (title values when there is no source yet).
    const fillHeaders = typeof ctx.fillHeaders === 'function' ? ctx.fillHeaders : () => { throw new Error('fillHeaders: no source here'); };
    // P0b D5: the urls the title returned (a promise), and whether the record's config is still the one the title
    // started with: no host heal or clear since, and (not in a trial) no newer source of the record in use.
    const returnedUrls = () => t.returned;
    const sameConfig = () => Books().generation(s.rec.id) === t.gen && (Boolean(ctx.trial) || !Books().stale(s.rec));
    // P0b D9: the masters this call's sources dropped on a failed read so far (not those of a cut source read late).
    const masterDrops = () => [...t.drops];
    return Object.freeze({ ...ctx, books, settings: partsOf(s)[p.name], title: t.parts[p.name], phase: ph, leftMs, renameRow, fillHeaders, returnedUrls, sameConfig, masterDrops });
}

function* running(s, point) {
    const set = partsOf(s);
    if (!set) return;
    for (const p of current().parts) if (set[p.name] && p.steps[point]) yield p;
}

const wrong = (p, point, want) => new Error(`step part ${p.name}: ${point} must return ${want}`);

/**
 * Once per title before the first step: values for {v.<name>}, or not listed.
 * P0b D3: each part's values join ctx.values at once, so the next part's session reads them.
 */
async function session(s, ctx) {
    const values = {};
    for (const p of running(s, 'session')) {
        const r = await p.steps.session(s, ctxFor(s, p, ctx));
        if (r === null || r === undefined) continue;
        if (!isObj(r)) throw wrong(p, 'session', 'null, { values } or { notListed }');
        if (typeof r.notListed === 'string') return { notListed: r.notListed };
        for (const [k, v] of Object.entries(r.values || {})) {
            if (!VALUE_NAME.test(k) || has(values, k)) throw wrong(p, 'session', 'values with new value names');
            values[k] = v;
            if (isObj(ctx.values)) ctx.values[k] = v;
        }
    }
    return Object.keys(values).length ? { values } : null;
}

/**
 * P0b D4: the titleSearch step. A part finds the title itself with api.ask(step, values) (one record
 * step through the engine's read) and api.titleDetails(). The first part that answers wins:
 * { item, values } (the chosen row; values join the title's), { notListed: why }, or null (the
 * engine's own titleSearch runs).
 */
async function findTitle(s, ctx, api) {
    for (const p of running(s, 'findTitle')) {
        const r = await p.steps.findTitle(s, ctxFor(s, p, ctx), api);
        if (r === null || r === undefined) continue;
        if (isObj(r) && typeof r.notListed === 'string') return { notListed: r.notListed };
        if (!isObj(r) || !isObj(r.item) || (r.values !== undefined && (!isObj(r.values) || !Object.keys(r.values).every((k) => VALUE_NAME.test(k))))) {
            throw wrong(p, 'findTitle', 'null, { notListed } or { item, values }');
        }
        // A part may say its own match proved the title (r.proof), only when its provesTitle holds for the record.
        const proved = typeof r.proof === 'string' && /^[a-z][a-zA-Z]{0,19}$/.test(r.proof) && partProves(p, s.source) ? r.proof : null;
        return { item: r.item, values: r.values || {}, ...(proved ? { proof: proved } : {}) };
    }
    return null;
}

/** The part's own title match is as strict as an id proof for this record (part fn provesTitle). */
const partProves = (p, source) => Boolean(p.provesTitle && p.steps.findTitle)
    && p.settingsOf(source, { side: 'server' }) != null && p.provesTitle(source) === true;

/** True when a part's findTitle runs for the record and its match proves the title (film and series). */
function provesTitle(source) {
    return current().parts.some((p) => partProves(p, source));
}

/**
 * True when a part this record uses takes an answer with no link at its onAnswer (part fn seesEmptyAnswer), so
 * the part decides what that answer means; else the engine's rule (not listed) stands.
 */
function seesEmptyAnswer(source) {
    return isObj(source) && current().parts.some((p) => p.seesEmptyAnswer && p.steps.onAnswer
        && p.settingsOf(source, { side: 'server' }) != null && p.seesEmptyAnswer(source) === true);
}

/** True when a part this record uses says the server's provider deadline ends a title, not the engine budget (part fn endsAtDeadline). */
function endsAtDeadline(source) {
    return isObj(source) && current().parts.some((p) => p.endsAtDeadline && p.settingsOf(source, { side: 'server' }) != null && p.endsAtDeadline(source) === true);
}

/** True when this title runs a part that has call point `point`. */
const runs = (s, point) => !running(s, point).next().done;

/** P0b D1: the block hooks parts bring, by kind: { <name>: { fn, takes, about } }. */
const partHooks = (kind) => current().hooks[kind] || {};

/** Before the sources run: the plan { mode, afterMs, as, list, firstErrorStops } a part may change. */
async function askPlan(s, ctx, plan) {
    let out = plan;
    for (const p of running(s, 'askPlan')) {
        out = await p.steps.askPlan(s, ctxFor(s, p, ctx), out);
        if (!isObj(out) || !Array.isArray(out.list)) throw wrong(p, 'askPlan', 'a plan with a list');
    }
    return out;
}

/** hosts.walk: the host order for this source (https origins); a part may reorder or shorten it, never add. */
/** An https origin and nothing else (no path, query or credentials). */
function isOrigin(h) {
    if (typeof h !== 'string') return false;
    try { const u = new URL(h); return u.protocol === 'https:' && u.origin === h; } catch { return false; }
}

/**
 * hosts.walk: the hosts in the order to ask. A part may reorder or drop them, and may add https
 * origins it checked itself (P0b A4: mirrors from config).
 */
async function hostOrder(s, ctx, order) {
    let out = order;
    for (const p of running(s, 'hostOrder')) {
        out = await p.steps.hostOrder(s, ctxFor(s, p, ctx), out);
        if (!Array.isArray(out) || !out.every((h) => order.includes(h) || isOrigin(h))) throw wrong(p, 'hostOrder', 'hosts of the walk or https origins');
    }
    return out;
}

/**
 * hosts.walk: before one host is asked. A part gives values ({v.<name>}) as { <value name>: value },
 * or a string (P0b A1): skip this host, the string says why. The first skip wins.
 */
async function onHost(s, ctx, host) {
    const values = {};
    for (const p of running(s, 'onHost')) {
        const r = await p.steps.onHost(s, ctxFor(s, p, ctx), host);
        if (r === null || r === undefined) continue;
        if (typeof r === 'string' && r) return { skip: r.slice(0, 120), values };
        if (!isObj(r) || !Object.keys(r).every((k) => VALUE_NAME.test(k))) throw wrong(p, 'onHost', 'null, { <value name>: value } or a skip reason');
        Object.assign(values, r);
    }
    return { skip: null, values };
}

/**
 * hosts.walk: every host failed; { error, errors: [{ host, error }], notHere } in, the Error to throw
 * out. With notHere above 0 a part may give { notListed: why } (P0b A2): the walk ends not listed.
 */
async function hostsFailed(s, ctx, info) {
    let err = info.error;
    for (const p of running(s, 'hostsFailed')) {
        err = await p.steps.hostsFailed(s, ctxFor(s, p, ctx), { ...info, error: err });
        // { notListed, answered: true }: a host answered (2xx) without a usable link, so the answer is empty, not a failure.
        if (isObj(err) && !(err instanceof Error) && (info.notHere > 0 || err.answered === true) && typeof err.notListed === 'string' && err.notListed) return { notListed: err.notListed.slice(0, 120), ...(err.shapeChanged === true ? { shapeChanged: true } : {}) };
        if (!(err instanceof Error)) throw wrong(p, 'hostsFailed', info.notHere > 0 ? 'an Error or { notListed: why }' : 'an Error');
    }
    return err;
}

/** The runner of a part mode for this title: (runs, plan) => rows, or null. */
function modeRunner(s, ctx, mode) {
    const p = modeOwner(mode);
    if (!p || !partsOf(s) || !partsOf(s)[p.name]) return null;
    return (runs, plan) => p.runMode[mode](s, ctxFor(s, p, ctx), runs, plan);
}

/** Each answer that holds links, before the engine's own drops and reads. */
async function onAnswer(s, ctx, found) {
    let out = found;
    for (const p of running(s, 'onAnswer')) {
        out = await p.steps.onAnswer(s, ctxFor(s, p, ctx), out);
        if (!isObj(out) || !Array.isArray(out.links)) throw wrong(p, 'onAnswer', 'the answer with its links');
    }
    return out;
}

/** One master read (engine 3 path): { row, text, url, link } in, the row out. A throw fails that master. */
async function masterRead(s, ctx, m) {
    let row = m.row;
    for (const p of running(s, 'masterRead')) {
        row = await p.steps.masterRead(s, ctxFor(s, p, ctx), { ...m, row });
        if (!isObj(row)) throw wrong(p, 'masterRead', 'a row');
    }
    return row;
}

/** Wave 4: a master's text is in hand, before the language plan wait: { link, text, url, headers }. Nothing back. */
function masterText(s, ctx, m) {
    for (const p of running(s, 'masterText')) p.steps.masterText(s, ctxFor(s, p, ctx), m);
}

/** The rows of one source: rowOf on each row, then checkRow on each row (rows at once). Same array back. */
async function sourceRows(s, ctx, rows) {
    const shaping = [...running(s, 'rowOf')];
    for (let i = 0; i < rows.length; i++) {
        for (const p of shaping) {
            const r = p.steps.rowOf(s, ctxFor(s, p, ctx), rows[i]);
            if (!isObj(r)) throw wrong(p, 'rowOf', 'a row');
            rows[i] = r;
        }
    }
    const checking = [...running(s, 'checkRow')];
    if (checking.length) {
        await Promise.all(rows.map(async (row, i) => {
            let r = row;
            const before = JSON.stringify(row.languages || []);
            for (const p of checking) {
                r = await p.steps.checkRow(s, ctxFor(s, p, ctx), r);
                if (!isObj(r)) throw wrong(p, 'checkRow', 'a row');
            }
            if (JSON.stringify(r.languages || []) !== before) r = nameRow(s, ctx, r);
            rows[i] = r;
        }));
    }
    return rows;
}

/**
 * P0b R8: a row whose languages a checkRow changed is named again by the parts that have nameRow
 * (sync, row in, row out). With no such part the row stays as it is.
 */
function nameRow(s, ctx, row) {
    let out = row;
    for (const p of running(s, 'nameRow')) {
        out = p.steps.nameRow(s, ctxFor(s, p, ctx), out);
        if (!isObj(out)) throw wrong(p, 'nameRow', 'a row');
    }
    return out;
}

/** The title's rows after the engine's partial text: a part may add, mark, or replace the text. */
async function finishRows(s, ctx, rows) {
    let out = rows;
    for (const p of running(s, 'finishRows')) {
        const r = await p.steps.finishRows(s, ctxFor(s, p, ctx), out);
        if (!Array.isArray(r)) throw wrong(p, 'finishRows', 'a list of rows');
        // Marks on the list (upstreamError, titleEmpty, ...) stay unless the part set its own (D8: a list is
        // not an isObj, so its own marks are read with hasOwnProperty).
        for (const k of Object.keys(out)) if (!/^\d+$/.test(k) && !Object.prototype.hasOwnProperty.call(r, k)) r[k] = out[k];
        out = r;
    }
    return out;
}

/** P0b: values for one ask (askEach value), merged into that source's value table before its first request. */
async function askValues(s, ctx, value) {
    const values = {};
    for (const p of running(s, 'askValues')) {
        const r = await p.steps.askValues(s, ctxFor(s, p, ctx), value);
        if (r === null || r === undefined) continue;
        if (!isObj(r) || !Object.keys(r).every((k) => VALUE_NAME.test(k))) throw wrong(p, 'askValues', 'null or { <value name>: value }');
        Object.assign(values, r);
    }
    return values;
}

/**
 * P0b: one source's find ended (answer, empty, not listed, dropped, error, cancel, cut by the
 * phase end). Called once per source, before its onAnswer and reads. Return ignored.
 */
async function sourceDone(s, ctx, info) {
    for (const p of running(s, 'sourceDone')) await p.steps.sourceDone(s, ctxFor(s, p, ctx), info);
}

/**
 * P0b: a step's raw reply ({ step, status, text, url }) before the engine reads it. A part may
 * label it blocked ({ blocked: why }): the engine then fails the step as blocked and never retries
 * or answers it. The first part that says blocked wins.
 */
async function onReply(s, ctx, reply) {
    for (const p of running(s, 'onReply')) {
        const r = await p.steps.onReply(s, ctxFor(s, p, ctx), reply);
        if (r === null || r === undefined) continue;
        if (!isObj(r) || typeof r.blocked !== 'string' || !r.blocked) throw wrong(p, 'onReply', 'null or { blocked: why }');
        return { blocked: r.blocked.slice(0, 120) };
    }
    return null;
}

/**
 * P0b B3: before the subtitle request (source.subtitles.request) of one answer, after its find and onAnswer.
 * null = ask as the engine does; false = do not ask it for this answer; { base: <https origin> } = ask it
 * with {base} set to that host. The first answer that is not null wins.
 */
async function askSubtitles(s, ctx, found) {
    for (const p of running(s, 'askSubtitles')) {
        const r = await p.steps.askSubtitles(s, ctxFor(s, p, ctx), found);
        if (r === null || r === undefined) continue;
        if (r === false) return false;
        if (isObj(r) && Object.keys(r).length === 1 && isOrigin(r.base)) return { base: r.base };
        throw wrong(p, 'askSubtitles', 'null, false or { base: <https origin> }');
    }
    return null;
}

/**
 * P0b C1: a header set an onAnswer gave as found.headers, checked: a plain object of 1 to 16 header names
 * (letters, digits, dashes) with text values (no line breaks, at most 2000 characters). A copy is returned.
 */
const HEADER_NAME = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
function partHeaders(h) {
    const ok = isObj(h) && Object.keys(h).length >= 1 && Object.keys(h).length <= 16
        && Object.entries(h).every(([k, v]) => HEADER_NAME.test(k) && typeof v === 'string' && v.length <= 2000 && !/[\r\n]/.test(v));
    if (!ok) throw new Error('step part: onAnswer found.headers must be { <header name>: text }, 1 to 16 names');
    return { ...h };
}

/** P0b D6: true when a part's findTitle runs for this record (its settings are not null). */
function findsTitle(source) {
    return current().parts.some((p) => p.steps.findTitle && p.settingsOf(source, { side: 'server' }) != null);
}

module.exports = {
    POINTS, STEPS_DIR, PART_FILE, loadFrom, _use,
    baseView, heldPaths, checkAll, settingsOf, valuesBefore, pageValues, givesList, queryValues, keptKinds, modeOwner, ownerOf,
    on, configCheck, session, askPlan, modeRunner, hostOrder, onHost, hostsFailed, onAnswer, masterText, masterRead, sourceRows, finishRows,
    askValues, sourceDone, onReply, nameRow, findTitle, askSubtitles, partHeaders, findsTitle, provesTitle, seesEmptyAnswer, endsAtDeadline, runs, returning, partHooks, startPhase, phaseOf, noteDrops,
    parts: () => current().parts,
};
