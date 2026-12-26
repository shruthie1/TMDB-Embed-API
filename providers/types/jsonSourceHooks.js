'use strict';
// Named hooks for the json-source engine (providers/types/json-source.js,
// docs/provider-architecture.md section 3). A record may name a hook per hook
// point, e.g. "hooks": { "decode": "<name>" }. Hooks are repo code registered
// here by name and shared by name, never by provider. Nothing is loaded at run
// time from an admin, the database or a URL; an unknown name fails validation.
//
// Hook points and what each gets and returns (data in, data out):
//   buildRequest(ctx)          -> { url, headers }    ctx: { title, ids, source, now }
//   decode(text, ctx)          -> text                the answer body before extraction
//   extract(text, ctx)         -> object | null       the JSON root; null = not listed
//   pick(root, ctx)            -> { links, subtitles } | { notListed, why }
//   label(link, ctx)           -> { audioName, language, original }   one file's audio
// The engine still owns fetching, address checks, limits, throttling, title and
// runtime checks, language rules, drops, errors and the row shape: it checks a
// hook's answer and treats a bad one as a broken answer.

const POINTS = Object.freeze(['buildRequest', 'decode', 'extract', 'pick', 'label']);

// No hook ships yet: Atlantic and Silverline use the defaults.
const REGISTRY = { buildRequest: {}, decode: {}, extract: {}, pick: {}, label: {} };

function get(point, name) {
    if (!POINTS.includes(point)) return null;
    return Object.prototype.hasOwnProperty.call(REGISTRY[point], name) ? REGISTRY[point][name] : null;
}
function names(point) { return POINTS.includes(point) ? Object.keys(REGISTRY[point]) : []; }

/** Tests only: register a hook, returns an undo. */
function _registerForTests(point, name, fn) {
    if (!POINTS.includes(point)) throw new Error(`unknown hook point ${point}`);
    REGISTRY[point][name] = fn;
    return () => { delete REGISTRY[point][name]; };
}

module.exports = { POINTS, get, names, _registerForTests };
