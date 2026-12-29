'use strict';

// Can this record's audio tags and rows all be finished inside one call, on a
// host with the given capabilities (lib/runtime/environment.js)? Used by the
// web host to decide which servers it finds itself. Returns the reason a tag
// or row would be lost there, or null when nothing is lost.
//
// Contract (owned by the tag work; lib/web/ownStreams.js only calls it):
//   lostOnHost(record, capabilities) -> string | null
//
// What the engine does on such a host (lib/media/tagHost):
//   - file tags (finish.fileLanguages, probe mp4 or ts, any `when`; and
//     originalAudio rows) are read inside the call when the host has no
//     background work, within the title's time left. mp4 tags come from the JS
//     box reader when there is no child process (lib/media/mp4Tracks, same
//     answer as ffprobe on every fixture). A file it cannot read stays
//     unlabelled (unknown), never guessed. So these lose nothing.
//   - late.lastGood serves kept rows only when the upstream answers an error
//     status. With no kept rows the run throws, and the web host takes that
//     server's rows from the VM, which keeps its own last good rows. Covered by
//     the fallback, so nothing is lost.
//   - late.lateRows (rows a cut source builds after a normal answer): on a
//     host with no memory between calls they are finished inside the call
//     (providers/types/steps/lateSteps.js finishInCall, tagHost.finishInCall),
//     within the title's time left. A source still running then leaves the
//     answer partial, so the VM fallback fills in. Nothing is lost silently.
//   - any other late setting is lost without persistent memory.

// late keys that act only when the upstream fails (the web host's VM fallback covers them).
const ON_FAILURE_ONLY = new Set(['lastGood']);
// late keys finished inside the call on a host with no memory between calls.
const IN_CALL = new Set(['lateRows']);

function lateLost(late, capabilities) {
    if (!late || typeof late !== 'object') return null;
    if (late.on === 'device') return null; // the server never runs it
    const inCall = require('../../lib/media/tagHost').finishInCall(capabilities);
    const keys = Object.keys(late).filter((k) => k !== 'on' && !ON_FAILURE_ONLY.has(k) && !(inCall && IN_CALL.has(k)));
    return keys.length ? `rows finish after the answer (late.${keys.join(', late.')})` : null;
}

function lostOnHost(record, capabilities = {}) {
    const source = (record && record.source) || {};
    if (!capabilities.persistentMemory) {
        const late = lateLost(source.late, capabilities);
        if (late) return late;
    }
    return null;
}

module.exports = { lostOnHost };
