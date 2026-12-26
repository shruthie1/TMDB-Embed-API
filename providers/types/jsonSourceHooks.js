'use strict';
// Named hooks for the json-source engine (providers/types/json-source.js,
// docs/provider-architecture.md section 3). A record may name a hook per hook
// point, e.g. "hooks": { "decode": "<name>" }. Hooks are repo code registered
// here by name and shared by name, never by provider. Nothing is loaded at run
// time from an admin, the database or a URL; an unknown name fails validation.
//
// Hook points and what each gets and returns (data in, data out):
//   buildRequest(ctx)          -> { method, url, headers, body }   ctx.step: the step (engine 2)
//   find(ctx)                  -> root object for pick | null       engine 2 only: replaces the requests
//   decode(text, ctx)          -> text                the answer body before extraction
//   extract(text, ctx)         -> object | null       the JSON root; null = not listed
//   pick(root, ctx)            -> { kind, links, subtitles } | { notListed, why }
//   label                      engine 1: (link, ctx) -> { audioName, language, original }
//                              engine 2: (links, ctx) -> array, same length, of that shape
// ctx (engine 2): { source, title, ids, values, now, label, request, secret, runPattern }.
// ctx.request({ method, url, headers, body }) -> { status, text, url }: the engine
// applies https, the address guard, the step timeout, the budget and the 1 MB
// cap; at most 6 calls per title. Hooks never open connections.
// The engine still owns fetching, address checks, limits, throttling, title and
// runtime checks, language rules, drops, errors and the row shape: it checks a
// hook's answer and treats a bad one as a broken answer.

const POINTS = Object.freeze(['buildRequest', 'find', 'decode', 'extract', 'pick', 'label']);
// Points an engine 1 record may name.
const V1_POINTS = Object.freeze(['buildRequest', 'decode', 'extract', 'pick', 'label']);

// No hook ships yet: Atlantic and Silverline use the defaults.
// Each entry: { fn, about }.
const REGISTRY = { buildRequest: {}, find: {}, decode: {}, extract: {}, pick: {}, label: {} };

function get(point, name) {
    if (!POINTS.includes(point)) return null;
    return Object.prototype.hasOwnProperty.call(REGISTRY[point], name) ? REGISTRY[point][name].fn : null;
}
function names(point) { return POINTS.includes(point) ? Object.keys(REGISTRY[point]) : []; }

/** For the admin hook lists: { <point>: [{ name, about }] }. */
function describe() {
    const out = {};
    for (const p of POINTS) out[p] = Object.entries(REGISTRY[p]).map(([name, e]) => ({ name, about: e.about }));
    return out;
}

// Hook name rule (docs/provider-engine-spec.md, hooks): a name says what the
// hook does (decrypt.aesCbc, sealedPage, computeProof), never which site uses
// it. Refused: a name holding a record id, a name shaped like a host, and any
// name outside 1 to 40 of A-Z a-z 0-9 . - starting with a letter. Same rule in
// the app (SourceSpec.hookNameProblem); shared cases in
// test/fixtures/engine-shared/hooknames.json.
const HOOK_NAME = /^[A-Za-z][A-Za-z0-9.-]{0,39}$/;
const HOST_END = /\.(com|net|org|io|to|xyz|cc|me|tv|in|co|app|site|live|living|pro|top|ws|biz|info|online|stream|cloud|lol|example)$/i;
/** null when `name` is a valid hook name, else the reason. `ids`: record ids (shipped and retired). */
function nameProblem(name, ids) {
    if (typeof name !== 'string' || !HOOK_NAME.test(name)) return 'a name is 1 to 40 of A-Z a-z 0-9 . - and starts with a letter';
    if (HOST_END.test(name)) return 'a name says what the hook does, not a host';
    const flat = name.toLowerCase().replace(/[.-]/g, '');
    const id = (ids || []).map((x) => String(x).toLowerCase()).find((x) => x.length >= 4 && flat.includes(x));
    return id ? `a name says what the hook does, not which server uses it (holds "${id}")` : null;
}
/** Record ids a hook name may not hold: every shipped and retired record. */
function recordIds() {
    const doc = require('../../lib/providers/records.json');
    return [...(doc.providers || []), ...(doc.retired || [])].map((r) => r.id);
}

/** Tests only: register a hook, returns an undo. The name rule applies. */
function _registerForTests(point, name, fn, about = '') {
    if (!POINTS.includes(point)) throw new Error(`unknown hook point ${point}`);
    const problem = nameProblem(name, recordIds());
    if (problem) throw new Error(`hook name ${name}: ${problem}`);
    REGISTRY[point][name] = { fn, about: String(about || '') };
    return () => { delete REGISTRY[point][name]; };
}

module.exports = { POINTS, V1_POINTS, get, names, describe, nameProblem, recordIds, _registerForTests };
