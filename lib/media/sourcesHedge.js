'use strict';
// Several sources for one title, asked by mode (engine3 SPEC 2.11). One copy of
// the hedge that providers/types/jsonSource3.js runSources and
// providers/showsst.js each kept (fault 6, 2026-12-27). No provider names here.
//
// A run is a function that takes an AbortSignal and gives a promise. It must
// not throw synchronously.

/**
 * Hedge plan: the first run starts now; the rest start together, in list order,
 * after `afterMs` or when asked (`at(i)` with i >= 1, or `startRest()`). Each run
 * has its own AbortController. `unref` (default true): the timer does not hold
 * the process open.
 */
function hedge(runs, afterMs, { unref = true } = {}) {
    const started = new Array(runs.length);
    const cancels = runs.map(() => new AbortController());
    const launch = (i) => { if (!started[i]) started[i] = runs[i](cancels[i].signal); return started[i]; };
    const startRest = () => { for (let i = 1; i < runs.length; i++) launch(i); };
    launch(0);
    const timer = setTimeout(startRest, afterMs);
    if (unref && timer.unref) timer.unref();
    return {
        /** Run i's promise; asking for any run after the first starts the rest. */
        at: (i) => { if (i > 0) startRest(); return started[i]; },
        started: (i) => Boolean(started[i]),
        startRest,
        stopTimer: () => clearTimeout(timer),
        /** Aborts every run but `w`. */
        cancelBut: (w) => cancels.forEach((c, i) => { if (i !== w) c.abort(); }),
    };
}

const settle = (p) => p.then((rows) => ({ rows }), (e) => ({ e }));

/**
 * Runs `runs` by mode and gives one result per run: { rows } or { e }, or a hole
 * for a run never read. `isWinner(result)`: this result ends the search.
 * `isStop(result, index)`: this failure stops every other source (a provider
 * throttle, or the first source's error when the record asks for that).
 * - inTurn: one after another; a stop ends the list.
 * - hedge: SPEC 10 R9. The first, then the rest after `afterMs` (or at once when
 *   the first neither wins nor stops); read in order; once a winner or a stop is
 *   taken every other run is aborted, makes no further request and is not read.
 * - otherwise (all): every run together.
 */
async function runSources(mode, afterMs, runs, { isWinner, isStop }) {
    const results = new Array(runs.length);
    if (mode === 'inTurn') {
        for (let i = 0; i < runs.length; i++) {
            results[i] = await settle(runs[i]());
            if (isStop(results[i], i)) break;
        }
    } else if (mode === 'hedge') {
        const h = hedge(runs.map((run) => (signal) => settle(run(signal))), afterMs);
        results[0] = await h.at(0);
        h.stopTimer();
        if (isWinner(results[0]) || isStop(results[0], 0)) h.cancelBut(0);
        else {
            h.startRest();
            for (let i = 1; i < runs.length && h.started(i); i++) {
                results[i] = await h.at(i);
                if (isWinner(results[i]) || isStop(results[i], i)) { h.cancelBut(i); break; }
            }
        }
    } else {
        const all = await Promise.all(runs.map((r) => settle(r())));
        all.forEach((x, i) => { results[i] = x; });
    }
    return results;
}

module.exports = { hedge, runSources };
