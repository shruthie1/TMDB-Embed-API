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
// The code is in two parts: jsonSourceStepsLoad.js (loading, views, checks, settings) and
// jsonSourceStepsCall.js (the call points). This module gives both.

const load = require('./jsonSourceStepsLoad');
const call = require('./jsonSourceStepsCall');

const {
    POINTS, STEPS_DIR, PART_FILE, loadFrom, _use, baseView, heldPaths, checkAll, settingsOf, valuesBefore, pageValues, givesList, queryValues,
    keptKinds, modeOwner, ownerOf,
} = load;
const {
    on, configCheck, session, askPlan, modeRunner, hostOrder, onHost, hostsFailed, onAnswer, masterText, masterRead, sourceRows, finishRows,
    askValues, sourceDone, onReply, nameRow, findTitle, askSubtitles, partHeaders, findsTitle, provesTitle, seesEmptyAnswer, endsAtDeadline,
    runs, returning, partHooks, startPhase, phaseOf, noteDrops,
} = call;

module.exports = {
    POINTS, STEPS_DIR, PART_FILE, loadFrom, _use,
    baseView, heldPaths, checkAll, settingsOf, valuesBefore, pageValues, givesList, queryValues, keptKinds, modeOwner, ownerOf,
    on, configCheck, session, askPlan, modeRunner, hostOrder, onHost, hostsFailed, onAnswer, masterText, masterRead, sourceRows, finishRows,
    askValues, sourceDone, onReply, nameRow, findTitle, askSubtitles, partHeaders, findsTitle, provesTitle, seesEmptyAnswer, endsAtDeadline, runs, returning, partHooks, startPhase, phaseOf, noteDrops,
    parts: () => load.current().parts,
};
