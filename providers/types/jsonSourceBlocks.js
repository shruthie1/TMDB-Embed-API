'use strict';
// json-source capability blocks (docs/provider-engine3-spec.md sections 2 and 5): one step
// function per block. The one flow (jsonSourceFlow.js) calls each step when the
// record turns the block on; a block the record does not write is off, and off
// changes nothing. Validation of the blocks lives in jsonSourceBlocksCheck.js.
// Per-title block state lives on s.run: { blocks, state, base, startBase,
// moved, partial, incomplete, lengthOk } (set by the flow's setup).
//
// State kept between titles (cool-down, bad hosts, last good host, proven
// move) is keyed by record id and held here. A change to the record's
// source JSON clears that record's state. Tests call _reset().

// The code is in two parts: jsonSourceBlocksStart.js (state, blocks, title start, find reads)
// and jsonSourceBlocksRead.js (decode, proof, relays, sources, moves). This module gives both.

const start = require('./jsonSourceBlocksStart');
const read = require('./jsonSourceBlocksRead');

module.exports = {
    runState: start.runState, seedOf: start.seedOf, fieldHosts: start.fieldHosts, envHost: start.envHost, startOf: start.startOf,
    watchThrottle: start.watchThrottle, throttleError: start.throttleError, isThrottleAnswer: start.isThrottleAnswer, blocksOf: start.blocksOf,
    coolDownCheck: start.coolDownCheck, coolDownSet: start.coolDownSet, throttleWait: start.throttleWait, imdbFor: start.imdbFor,
    withRetry: start.withRetry, stepRead: start.stepRead, ownOrigins: start.ownOrigins, hostOf: start.hostOf,
    scriptRoot: read.scriptRoot, decodeRoot: read.decodeRoot, decodeLinks: read.decodeLinks, answerOk: read.answerOk, pageProof: read.pageProof,
    listRoot: read.listRoot, withThumbs: read.withThumbs, pageRuntimeOf: read.pageRuntimeOf, titleSearchStep: read.titleSearchStep,
    relaysOf: read.relaysOf, relayRead: read.relayRead, rowFields: read.rowFields, readHeadersOf: read.readHeadersOf,
    wantedRuntime: read.wantedRuntime, inBudget: read.inBudget, lengthOf: read.lengthOf, markShorter: read.markShorter,
    isThrottle: read.isThrottle, isBudget: read.isBudget, runSources: read.runSources, forSource: read.forSource, keepMove: read.keepMove,
    // P0b: a step part mode joins its sources as the engine modes do (rows once per url, partial on a failure).
    joinSources: read.joinSources, markRead: read.markRead,
    _reset: start._reset, _state: start.STATE,
};
