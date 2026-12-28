'use strict';
// Hooks for the json-source engine (docs/provider-engine-spec.md section 5;
// block hooks: docs/provider-engine3-spec.md section 2.8).
// Point hooks (source.hooks) are gone: none ever shipped, so every name in
// source.hooks fails validation ("unknown hook; registered: none") and the flow
// (jsonSourceFlow.js) calls none. The point names stay for that error text.
// Engine 3 block hooks remain: a capability block names one (decode.hook).
// Hooks are repo code registered here by name, never loaded from an admin, the
// database or a URL.

const POINTS = Object.freeze(['buildRequest', 'find', 'decode', 'extract', 'pick', 'label']);
// Points an engine 1 record may name.
const V1_POINTS = Object.freeze(['buildRequest', 'decode', 'extract', 'pick', 'label']);

/** For the admin hook lists: no point hook is registered. */
function describe() { return {}; }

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

// Engine 3 block hooks (docs/provider-engine3-spec.md 2.8): named by a capability block, not a
// hook point, so they stay out of POINTS and source.hooks. decode block hook:
// (root, ctx) -> { value, partial }. Byte transforms are code named by method.
const BLOCK_KINDS = Object.freeze(['decode']);
const BLOCK_HOOKS = { decode: {} };
let blocksLoaded = false;
function loadBlocks() {
    if (blocksLoaded) return;
    blocksLoaded = true;
    BLOCK_HOOKS.decode.sealedPage = { fn: require('./hooks/sealedPage').sealedPage, takes: 'root',
        about: 'player page with plain or sealed (proof of work + keyed) stream list' };
    // Wave 2 W2: a value hook (decode.field): one link value in, its plain text out.
    BLOCK_HOOKS.decode['decrypt.aesGcm'] = { fn: require('./hooks/aesGcm').aesGcm, takes: 'value',
        about: 'one base64url AES-256-GCM value (12 byte IV, body, 16 byte tag), key from decode.secrets[0]' };
    // Wave 3: a body hook (decode.body): the whole answer body in, its JSON value out.
    BLOCK_HOOKS.decode['decrypt.aesCbc'] = { fn: require('./hooks/aesCbc').aesCbc, takes: 'body',
        about: 'whole answer body as one base64 AES-256-CBC value holding JSON, key and iv from decode.secrets[0] and [1]' };
}
function getBlock(kind, name) {
    if (!BLOCK_KINDS.includes(kind)) return null;
    loadBlocks();
    return Object.prototype.hasOwnProperty.call(BLOCK_HOOKS[kind], name) ? BLOCK_HOOKS[kind][name].fn : null;
}
/** 'root' or 'value' (wave 2 W2); null for an unknown hook. Test hooks read the root. */
function blockTakes(kind, name) {
    if (!getBlock(kind, name)) return null;
    return BLOCK_HOOKS[kind][name].takes || 'root';
}
function blockNames(kind) { if (!BLOCK_KINDS.includes(kind)) return []; loadBlocks(); return Object.keys(BLOCK_HOOKS[kind]); }

/** Tests only: register a block hook (kind 'decode'), returns an undo. The name rule applies. */
function _registerForTests(kind, name, fn, about = '') {
    if (!BLOCK_KINDS.includes(kind)) throw new Error(`unknown hook kind ${kind}`);
    const problem = nameProblem(name, recordIds());
    if (problem) throw new Error(`hook name ${name}: ${problem}`);
    loadBlocks();
    BLOCK_HOOKS[kind][name] = { fn, about: String(about || '') };
    return () => { delete BLOCK_HOOKS[kind][name]; };
}

module.exports = { POINTS, V1_POINTS, BLOCK_KINDS, describe, nameProblem, recordIds, _registerForTests, getBlock, blockNames, blockTakes };
