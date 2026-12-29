'use strict';
// Part A: sources.mode 'phased'. Every ask starts at once (the session has answered). The phase ends
// when every ask answered, `stepMs` after it started, at the budget less min(reserveMs, budget/2), or
// (settleMs set) once the plain ask answered and settleMs passed since the call started. Asks are not
// aborted at the end: a cut ask runs on and its outcome is booked late. No server names here.

const J3 = () => require('../jsonSourceBlocks');

/** Starts the phase timers; returns the function that clears them. */
function phaseTimers(s, ctx, ph, plainAt) {
    const timers = [];
    const later = (ms, fn) => timers.push(setTimeout(fn, Math.max(0, ms)));
    if (ph.stepMs) later(ph.stepMs, () => ctx.phase.end('step cap'));
    const budget = s.budgetMs || 15000;
    later(ctx.leftMs() - Math.min(ph.reserveMs || 0, budget / 2), () => ctx.phase.end('budget cap'));
    if (ph.settleMs != null && plainAt >= 0) {
        const settle = () => { if (ctx.phase.isDone(plainAt)) ctx.phase.end('settled'); };
        later(ph.settleMs - (Date.now() - (s.startedAt || Date.now())), () => {
            settle();
            // The plain ask may answer after the settle time: the phase then ends at its answer.
            ctx.title.afterSettle = settle;
        });
    }
    return () => timers.forEach(clearTimeout);
}

/** No row: empty is trusted only when the plain ask or every asked item answered; else the first error. */
function emptyOrThrow(results, plainAt) {
    const errors = results.filter((x) => x && x.e).map((x) => x.e);
    const answered = (x) => Boolean(x && !x.e);
    const trusted = (plainAt >= 0 && answered(results[plainAt])) || results.every(answered);
    if (!trusted) throw errors[0] || new Error('no source answered');
    return Object.assign([], errors.length ? { titleEmpty: true, partialEmpty: true } : {});
}

/**
 * The mode runner: (s, ctx, runs, plan) => rows. plan.phased = { stepMs, reserveMs, settleMs, lateMs };
 * plan.plainAt = index of the plain ask or -1; plan.emptyTrust = 'plainOrAll' or null.
 * lateMs: each ask reads on its own limit, so one cut by the phase end answers late (booked late).
 * ctx.title.addRun(value) adds one more ask while the phase runs (an answer named it).
 */
async function phased(s, ctx, runs, plan) {
    const ph = plan.phased || {};
    const more = ph.lateMs ? { outlive: ph.lateMs } : null;
    const results = [];
    const promises = [];
    let open = 0;
    const start = (run, i) => {
        open += 1;
        promises[i] = run(null, more).then((rows) => { results[i] = { rows }; }, (e) => { results[i] = { e }; })
            .finally(() => { open -= 1; if (open === 0) ctx.phase.end('all answered'); });
    };
    runs.forEach((run, i) => start(run, i));
    if (!runs.length) ctx.phase.end('all answered');
    ctx.title.addRun = (v) => {
        if (ctx.phase.isEnded()) return null;
        const run = runs.add(v);
        if (run) start(run, runs.length - 1);
        return run;
    };
    const clear = phaseTimers(s, ctx, ph, plan.plainAt);
    await ctx.phase.ended;
    ctx.title.addRun = null;
    clear();
    // A source done before the end is read to its end; a cut source is unheard.
    await Promise.all(promises.filter((p, i) => ctx.phase.info(i) && !ctx.phase.info(i).cut));
    const out = runs.map((r, i) => (ctx.phase.info(i) && ctx.phase.info(i).cut
        ? { e: Object.assign(new Error(`${s.label} source ${ctx.phase.names[i]} not heard by the phase end`), { name: 'AbortError', unheard: true }) } : results[i]));
    const hasRows = out.some((x) => x && x.rows && x.rows.length && !x.rows.notListed && !x.rows.titleMiss);
    if (!hasRows && plan.emptyTrust === 'plainOrAll') return emptyOrThrow(out, plan.plainAt);
    return J3().joinSources(s, out);
}

module.exports = { phased, emptyOrThrow };
