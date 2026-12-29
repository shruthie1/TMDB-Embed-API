'use strict';

// How audio tags are finished on this host. One place, read by the engine
// (providers/types), the mp4 probe and jsonSourceTagPlan.lostOnHost, so the
// host rule and the tag work never disagree.
//
//   childProcesses false  -> mp4 tags come from the JS reader (lib/media/mp4Tracks),
//                            never ffprobe.
//   backgroundTimers or persistentMemory false
//                         -> tag reads that run after the answer on the VM
//                            (lib/media/languagesLater) are waited for inside
//                            the call instead, within the title's time left.
//                            A background read there may never run, and its
//                            result would land in another instance's memory.
//
// Until a host sets its own profile with useCapabilities (only the web's own
// host does, lib/web/ownHost.js), tag work runs as at 7647b6b: ffprobe, and no
// wait inside the call. That holds on the root (rollback) Vercel project too,
// where VERCEL=1 makes lib/runtime/environment.js serverless (review N10).

const AS_BEFORE = Object.freeze({ childProcesses: true, backgroundTimers: true, persistentMemory: true });

let profile = null;

/** The capabilities tag work follows on this host. */
function capabilities() {
    return profile || AS_BEFORE;
}

/** Set (or with null, clear) the host's profile. Returns the previous one. */
function useCapabilities(caps) {
    const before = profile;
    profile = caps ? { ...caps } : null;
    return before;
}

const canSpawn = (caps = capabilities()) => Boolean(caps.childProcesses);
const finishInCall = (caps = capabilities()) => !(caps.backgroundTimers && caps.persistentMemory);

// Time kept back from the title's own limits for the work after the tag wait.
const MARGIN_MS = 500;
const IN_CALL_CAP_MS = 15000;

/**
 * How long a title may still wait for its tags inside the call: the least of
 * the in-call cap, the title budget left and the registry deadline left
 * (providers/registry.js PROVIDER_DEADLINE_MS), less a margin. 0 = no time.
 */
function waitLeftMs(s, now = Date.now()) {
    const started = s && Number.isFinite(s.startedAt) ? s.startedAt : now;
    const used = now - started;
    const budget = s && Number.isFinite(s.budgetMs) ? s.budgetMs - used : Infinity;
    const deadline = (Number(process.env.PROVIDER_DEADLINE_MS) || 20000) - used;
    return Math.max(0, Math.min(IN_CALL_CAP_MS, budget, deadline) - MARGIN_MS);
}

/**
 * Wait for `work` (a promise) at most `ms`. Resolves { done, value }. The work
 * is never cancelled: a late finish changes nothing in this answer.
 */
async function within(work, ms) {
    let timer;
    const cut = new Promise((r) => { timer = setTimeout(() => r({ done: false }), Math.max(0, ms)); });
    try {
        return await Promise.race([Promise.resolve(work).then((value) => ({ done: true, value }), () => ({ done: true, value: null })), cut]);
    } finally {
        clearTimeout(timer);
    }
}

/**
 * The engine's tag work that runs after the answer on the VM (`work`: the
 * promise deps.later or deps.probeLater gave back), waited for inside the call
 * when the title's deps say this host finishes tags in the call
 * (deps.tagsInCall). On the VM, or with deps that do not say so, nothing
 * waits: the VM path is unchanged. A read still running when the time is up
 * leaves its rows as they are: unlabelled, which is unknown, never a guess.
 */
async function awaitInCall(s, work) {
    if (!work || !s || !s.d || typeof s.d.tagsInCall !== 'function' || !s.d.tagsInCall()) return null;
    const ms = waitLeftMs(s);
    const t0 = Date.now();
    const r = await within(work, ms);
    const tag = `${s.tag || ''} ${s.desc || ''}`.trim();
    if (!r.done) console.log(`${tag}: file tags still reading after ${ms}ms in the call; those rows stay unlabelled (unknown)`);
    else console.log(`${tag}: file tags read in the call in ${Date.now() - t0}ms`);
    return r;
}

/**
 * Mark mp4 rows whose tags the VM would have read with ffprobe but this host
 * could not read in the call: row.__tagsUnread = reason. The web host strips the
 * marker and takes that server's rows from the VM. Only on a host that finishes
 * tags in the call; never on the VM path. `entries`: [{ row, url }]. `r`: what
 * awaitInCall gave (a read still running at the time limit marks unlabelled rows).
 */
function markUnread(s, entries, r) {
    if (!s || !s.d || typeof s.d.tagsInCall !== 'function' || !s.d.tagsInCall()) return 0;
    let n = 0;
    for (const { row, url } of entries || []) {
        if (!row) continue;
        const why = (typeof s.d.tagsUnread === 'function' && s.d.tagsUnread(url || row.url))
            || (r && r.done === false && !(Array.isArray(row.languages) && row.languages.length) ? 'tags still reading at the time limit' : null);
        if (why) { row.__tagsUnread = why; n += 1; }
    }
    if (n) console.log(`${s.tag || ''} ${s.desc || ''}: ${n} row(s) need ffprobe tags (fallback host)`.trim());
    return n;
}

module.exports = { capabilities, useCapabilities, canSpawn, finishInCall, waitLeftMs, within, awaitInCall, markUnread, MARGIN_MS, IN_CALL_CAP_MS };
