'use strict';
// json-source flow, the title run after the ids (titleSteps: steps, proof, subtitles, secret screen,
// read, step parts) and askOnce (one ask of one title for the inline playlist reload).
// A part of the one flow: jsonSourceFlow.js create() installs it on the resolver context `flow`
// (the record, options and every part's functions) and calls across parts through it.

const P = require('./jsonSourceParts');
const B = require('./jsonSourceBlocks');
const D = require('./jsonSourceDelegate');
const STEPS = require('./jsonSourceSteps');
const Search = () => require('./jsonSourceSearch');
const { scrubError } = require('../../lib/providers/secretScrub');
const { MASTER_DROPS, OUTLIVE_MAX_MS, profileOf } = require('./jsonSourceFlowShared');

const { isObj, notListed } = P;

/** Adds this part's functions to the resolver context; gives the ones other parts call. */
module.exports = function install(flow) {
    const { opts, current, deps } = flow;
    const outlived = (...a) => flow.outlived(...a);
    const setup = (...a) => flow.setup(...a);
    const runtimeOn = (...a) => flow.runtimeOn(...a);
    const clean = (...a) => flow.clean(...a);
    const titleIds = (...a) => flow.titleIds(...a);
    const quietNotListed = (...a) => flow.quietNotListed(...a);
    const titleState = (...a) => flow.titleState(...a);
    const stepsOf = (...a) => flow.stepsOf(...a);
    const findSteps = (...a) => flow.findSteps(...a);
    const stepAt = (...a) => flow.stepAt(...a);
    const addressHolds = (...a) => flow.addressHolds(...a);
    const droppedAll = (...a) => flow.droppedAll(...a);
    const subtitlesOnce = (...a) => flow.subtitlesOnce(...a);
    const subtitlesEarly = (...a) => flow.subtitlesEarly(...a);
    const subtitlesFinish = (...a) => flow.subtitlesFinish(...a);
    const settled = (...a) => flow.settled(...a);
    const endTurn = (...a) => flow.endTurn(...a);
    const waitTurn = (...a) => flow.waitTurn(...a);
    const walkHosts = (...a) => flow.walkHosts(...a);
    const subtitleState = (...a) => flow.subtitleState(...a);
    const subtitleRequest = (...a) => flow.subtitleRequest(...a);
    const planOf = (...a) => flow.planOf(...a);
    const readFiles = (...a) => flow.readFiles(...a);
    const readMasters = (...a) => flow.readMasters(...a);
    const secretDropError = (...a) => flow.secretDropError(...a);
    const withoutSecretItems = (...a) => flow.withoutSecretItems(...a);

    /**
     * Engine 2 and 3 after the ids (SPEC section 3): steps, proof, subtitles, the
     * secret screen, the read. sources.askEach runs the steps from fromStep once
     * per value (runSources); else one run.
     */
    async function titleSteps(s0, ids) {
        const b = s0.run.blocks;
        const st = titleState(s0, ids);
        // Wave 4: step parts run only when this record uses one (STEPS.on); else nothing below changes.
        const stepsOn = STEPS.on(s0);
        if (stepsOn) {
            if (!opts.trial) STEPS.configCheck(s0);
            s0.stepCtx = Object.freeze({ ids, trial: Boolean(opts.trial), value: null, as: null, values: st.values, fillHeaders: (h) => P.fillHeaders(s0, st, h, true) });
            const sess = await STEPS.session(s0, s0.stepCtx);
            // hosts.walk with a session page: its values belong to its host (st.sessionHost); another host gets its own.
            if (b.stepKeys && b.stepKeys.walk && s0.rec && s0.rec.source && s0.rec.source.session) { st.sessionHost = s0.run.base; st.sessionsByHost = new Map(); }
            if (sess && sess.notListed) return quietNotListed(s0, sess.notListed);
            if (sess && sess.values) Object.assign(st.values, sess.values);
        }
        let askList = null;
        const steps = stepsOf(s0.source);
        const ask = b.sources && isObj(b.sources.askEach) ? b.sources.askEach : null;
        const split = ask ? Math.max(0, steps.findIndex((x) => x.name === ask.fromStep)) : steps.length;
        const dropped = { rows: 0, subs: 0 };
        const tagValue = (e) => {
            if (e && e.code === 'TEMPLATE_VALUE') return notListed(`no ${String(e.placeholder || 'value').replace(/^v\./, '')}`);
            throw e;
        };

        // Steps before askEach.fromStep run once (all steps without askEach run in the tail).
        let common = { root: null, answerUrl: null };
        if (ask && split > 0) {
            for (let i = 0; i < split; i++) {
                let r;
                try { r = await stepAt(s0, ids, st, steps[i], false); } catch (e) { r = tagValue(e); }
                if (r.notListed) return quietNotListed(s0, r.why || 'not in its answer', r.seen);
                if (r.dropped) return droppedAll(s0, [{ stage: null, reasons: r.dropped }]);
                common = { root: r.root, answerUrl: r.url };
            }
        }

        const screen = (s, f) => {
            const before = { links: f.links.length, subs: f.subtitles.length };
            f.links = f.links.filter((l) => !P.itemHolds(s, l));
            f.subtitles = f.subtitles.filter((x) => !P.itemHolds(s, x));
            return { links: before.links - f.links.length, subs: before.subs - f.subtitles.length };
        };

        // sources.askEach.playbackHeaders (wave 1 K6): a source's own set replaces source.playbackHeaders.
        const pageSetOf = (value) => (ask && ask.playbackHeaders && isObj(ask.playbackHeaders[value]) ? ask.playbackHeaders[value] : s0.source.playbackHeaders);
        // more (part modes only): { at } the place of a source a part added (A5); { outliveMs } its own time limit (A6).
        const tail = async (value, cancel, done = null, more = null) => {
            if (!(more && more.outliveMs)) return sourceTail(s0, value, cancel, done, more);
            const own = outlived(s0, more.outliveMs, more.wasCut || (() => false));
            try { return await sourceTail(own.s, value, cancel, done, more); } finally { own.release(); }
        };
        const sourceTail = async (base, value, cancel, done, more) => {
            const sv = B.forSource(base, cancel);
            const s = sv === s0 ? { ...s0 } : sv;
            s.ev = { moved: null, id: false, lengthOk: false };   // R6-a: this source's proof
            // Its place in the askEach list (lengthProof.wrongFilm reads it).
            s.sourceIndex = more && more.at != null ? more.at : ask ? (askList || ask.list).indexOf(value) : 0;
            let stx = st;
            if (ask) {
                stx = titleState(s, ids);
                Object.assign(stx.values, st.values, { [ask.as]: value });
                // A move reached by the steps before askEach is adopted by each source at its pick (as the app).
                if (st.move) stx.move = st.move;
                if (st.sessionHost) { stx.sessionHost = st.sessionHost; stx.sessionsByHost = st.sessionsByHost; }
                if (st.titleProof) stx.titleProof = st.titleProof;
            }
            const stepKeys = b.stepKeys || null;
            // C5: pageHeaders() is the filled page set this source's reads start from (askEach.playbackHeaders, else playbackHeaders).
            if (stepsOn) s.stepCtx = Object.freeze({ ids, trial: Boolean(opts.trial), value: ask ? value : null, as: ask ? ask.as : null, values: stx.values,
                fillHeaders: (h) => P.fillHeaders(s, stx, h, true), pageHeaders: () => ({ ...P.fillHeaders(s, stx, pageSetOf(value), true) }) });
            // P0b: askValues gives this ask's own values before its first request.
            if (stepsOn && ask) Object.assign(stx.values, await STEPS.askValues(s, s.stepCtx, value));
            const findPlain = async () => {
                try {
                    if (stepKeys && stepKeys.walk) return await walkHosts(s, ids, stx, steps, stepKeys.walk);
                    return await findSteps(s, ids, stx, steps, ask ? { from: split, ...common } : {});
                } catch (e) { return tagValue(e); }
            };
            // Wave 4: onAnswer sees each answer that holds links, before the engine's checks of it.
            const findOnce = async () => {
                const f = await findPlain();
                // P0b: sourceDone once per source, when its find ends and before its onAnswer and reads.
                if (done) await done(f);
                return stepsOn && f && Array.isArray(f.links) && !f.notListed && !f.plainEmpty && !f.dropped ? STEPS.onAnswer(s, s.stepCtx, f) : f;
            };
            // finish.subtitles (wave 2 W8): the subtitle request starts beside the find steps.
            const earlyOn = Boolean(stepKeys && stepKeys.finishSubtitles && s.source.subtitles && s.source.subtitles.request);
            // P0b B3: with a part's askSubtitles it starts after the find, so the part may skip it or name its host.
            const subsAsked = earlyOn && stepsOn && STEPS.runs(s, 'askSubtitles');
            let early = earlyOn && !subsAsked ? subtitlesEarly(s, ids, stx) : null;
            const found = await findOnce();
            // plan.readInTurn: wait for the sources before this one; one of them won = this one stops here.
            if (more && more.turn) await waitTurn(s, value, more.turn, cancel);
            if (found.notListed) return Object.assign(quietNotListed(s, found.why || 'not in its answer', found.seen), found.shapeChanged ? { shapeChanged: found.shapeChanged } : {});
            if (found.plainEmpty) { console.log(`${s.tag} no links in the answer for ${s.desc}`); return []; }
            // pick.dropWhen dropped every link: no rows, no error (wave 1 K11 joins these).
            if (found.dropped) {
                const stage = ask ? stx.values[ask.as] : null;
                console.log(`${s.tag} ${stage ? `${stage} ` : ''}link not playable for ${s.desc} (${Object.keys(found.dropped).join(', ')}) - dropped`);
                return Object.assign([], { droppedBy: [{ stage, reasons: found.dropped }] });
            }
            // Spec 6: no id and no runtime check = no proof; not listed.
            // pageProof.idInAddress (wave 1 K1): the last step's final address holds the id.
            if (!found.proof && b.idInAddress && addressHolds(found.answerUrl, String(ids[(s.source.accepts || {}).id] || ids.tmdb))) found.proof = 'address';
            if (!found.proof) {
                if (runtimeOn(s)) found.proof = 'runtime';
                else return quietNotListed(s, 'no id to prove the title');
            }
            // The shared request belongs to the title, not to the source that starts it: it reads on the title's
            // signal and reader (its budget), so the hedge cancelling this source does not abort a later winner's subtitles.
            let subsLate = false;
            if (subsAsked) { const sx = await subtitleState(s, stx, found); if (sx) { subsLate = sx.subsLate === true; early = subtitlesOnce(s, sx, () => subtitlesEarly({ ...s, signal: s0.signal, read: s0.read }, ids, sx)); } }
            if (!earlyOn) found.subtitles = await subtitleRequest(s, ids, stx, found);
            // P0b: file and listed rows are labelled at once, so a plan still being made is waited for here.
            if (stepsOn && found.kind !== 'master') for (const l of found.links) await planOf(l);
            // Fix brief R1: a link or subtitle that holds a secret is dropped before any read.
            const first = screen(s, found);
            dropped.rows += first.links; dropped.subs += first.subs;
            if (!found.links.length) throw secretDropError(s, dropped);
            // sources.askEach.playbackHeaders (wave 1 K6): this source's own set replaces source.playbackHeaders.
            let headers = P.fillHeaders(s, stx, pageSetOf(value), true);
            // P0b C1: onAnswer may give this source's own header set (found.headers): it replaces the page playback
            // headers for every read of its links (head read, master read, length read, byte check) and its rows.
            if (stepsOn && found.headers !== undefined) headers = STEPS.partHeaders(found.headers);
            const readHeaders = B.readHeadersOf(s, stx, headers);
            let rows;
            if (found.kind === 'master') {
                found.readHeaders = readHeaders;
                const refind = async () => {
                    const f2 = await findOnce();
                    if (f2.notListed) return f2;
                    f2.readHeaders = readHeaders;
                    f2.subtitles = await subtitleRequest(s, ids, stx, f2);
                    const again = screen(s, f2);
                    // The fresh find's drop counts replace this run's first counts.
                    dropped.rows += again.links - first.links;
                    dropped.subs += again.subs - first.subs;
                    if (!f2.links.length) throw secretDropError(s, dropped);
                    return f2;
                };
                // P0b A9: an error while reading the links is a read error (firstErrorStops 'find' moves on).
                rows = await readMasters(s, found, headers, Boolean(b.sources && !ask), refind).catch((e) => { throw B.markRead(e); });
            } else {
                rows = found.listed ? Search().listedRows(s, found, headers) : await readFiles(s, found, headers).catch((e) => { throw B.markRead(e); });
                if (s.run.on && Array.isArray(rows) && !rows.notListed && !rows.titleMiss) rows.forEach((r) => B.rowFields(s, r, null, headers));
            }
            // Wave 4: rowOf then checkRow on this source's rows (same list back).
            if (stepsOn && Array.isArray(rows) && rows.length && !rows.titleMiss && !rows.notListed) await STEPS.sourceRows(s, s.stepCtx, rows);
            if (early && Array.isArray(rows) && rows.length && !rows.titleMiss && !rows.notListed) await subtitlesFinish(s, stepKeys.finishSubtitles, early, rows, subsLate ? 0 : undefined);
            if (!rows.titleMiss && !rows.notListed) {
                rows.proof = found.proof;
                s.ev.id = found.proof === 'id';
                if (s.run.on) rows.evidence = [s.ev];
            }
            return rows;
        };

        const runAsks = async () => {
            let plan = { mode: b.sources.mode, afterMs: b.sources.afterMs, as: ask.as, list: [...ask.list], firstErrorStops: b.sources.firstErrorStops === 'find' ? 'find' : Boolean(b.sources.firstErrorStops) };
            // P0b: askPlan also sees the answer of the steps before askEach.fromStep (null when none).
            if (stepsOn) plan.answer = common.root;
            // Wave 4: askPlan may change the plan; a part's own mode runs the sources itself.
            if (stepsOn) plan = await STEPS.askPlan(s0, s0.stepCtx, plan);
            askList = plan.list;
            if (!stepsOn) {
                const runs = plan.list.map((v) => (cancel) => tail(v, cancel));
                return B.runSources(s0, plan.mode, plan.afterMs, runs, { firstErrorStops: plan.firstErrorStops });
            }
            // P0b: a list given at run time may be empty: nothing to ask.
            if (!plan.list.length) return Object.assign([], { notListed: true, why: 'no source to ask' });
            // plan.whenEmpty: values asked (all at once) only when the first round gives no row.
            const later = Array.isArray(plan.whenEmpty) ? plan.whenEmpty.filter((v) => !plan.list.includes(v)) : [];
            askList = [...plan.list, ...later];
            const first = await askRound(plan, plan.list, plan.mode).then((rows) => ({ rows }), (e) => ({ e }));
            if (!later.length || (first.rows && first.rows.length) || (first.e && B.isThrottle(first.e))) {
                if (first.e) throw first.e;
                return first.rows;
            }
            const partialBefore = s0.run.partial;
            const second = await askRound(plan, later, 'all').then((rows) => ({ rows }), (e) => ({ e }));
            if (second.rows && second.rows.length) {
                // The first round failed somewhere: the answer is partial (as a failed source in one round).
                if (first.e || partialBefore) s0.run.partial = true;
                return second.rows;
            }
            if (first.e) throw first.e;
            if (second.e) throw second.e;
            return first.rows;
        };

        // A6: { outlive: ms } of a part mode's run, checked; `at`: the place of a source a part added (A5).
        const runMore = (o, own, at, wasCut) => {
            if (o === undefined || o === null) return at == null ? null : { at };
            const ms = o && o.outlive;
            if (!own || !isObj(o) || Object.keys(o).some((k) => k !== 'outlive') || !Number.isInteger(ms) || ms < 1 || ms > OUTLIVE_MAX_MS) {
                throw new Error(`${s0.label}: step part: a run takes null or { outlive: whole ms 1 to ${OUTLIVE_MAX_MS} } (part modes only)`);
            }
            return { at, outliveMs: ms, wasCut };
        };

        // P0b: one round of asks with step parts on: the ask phase, sourceDone per source, the mode.
        const askRound = async (plan, list, mode) => {
            const own = STEPS.modeRunner(s0, s0.stepCtx, mode);
            const parallel = own ? plan.parallel !== false : !['inTurn', 'hedge'].includes(mode);
            const ph = STEPS.startPhase(s0, list, parallel);
            const ctxOf = (v) => Object.freeze({ ids, trial: Boolean(opts.trial), value: v, as: ask.as, values: st.values, fillHeaders: (h) => P.fillHeaders(s0, st, h, true),
                pageHeaders: () => ({ ...P.fillHeaders(s0, st, pageSetOf(v), true) }) });
            const infoOf = (i, f) => {
                const ok = Boolean(f && !f.error && Array.isArray(f.links) && f.links.length && !f.notListed && !f.plainEmpty && !f.dropped);
                // heard: the source answered (2xx, no error, not cut), with or without a usable link.
                const heard = Boolean(f && !f.error && !f.cut);
                return { value: list[i], ok, heard, links: ok ? f.links : [], error: f && f.error ? f.error : null, ...(f && f.shapeChanged ? { shape: true } : {}) };
            };
            // The find of source i ended (or the phase cut it).
            const lateFind = new Map();
            const doneOf = (i) => async (f) => {
                if (ph.done.has(i)) {
                    // R7: a cut source's own find end is kept for its one late call (endOf).
                    if (ph.done.get(i).cut && !(f && f.cut) && !lateFind.has(i)) lateFind.set(i, infoOf(i, f));
                    return;
                }
                const info = { ...infoOf(i, f), ...(f && f.cut ? { cut: true } : {}) };
                ph.done.set(i, info);
                await STEPS.sourceDone(s0, ctxOf(list[i]), info);
                if (ph.done.size === list.length) ph.phase.end('all done');
            };
            // Source i ended (rows or a throw). R7 + D5: a source the phase cut gets one more sourceDone, marked
            // late, with what its find gave and the rows it built (onAnswer, reads, rowOf, checkRow ran with the
            // same ctx.title), whether the title has returned or not.
            const lateSeen = new Set();
            const endOf = async (i, rows, e) => {
                if (!ph.done.has(i)) return doneOf(i)(e ? { error: e } : { links: [] });
                if (!ph.done.get(i).cut || lateSeen.has(i)) return undefined;
                lateSeen.add(i);
                // No find end kept: nothing says the source answered (not heard).
                const found = lateFind.get(i) || { ...infoOf(i, { error: e || null }), heard: false };
                // Nothing waits for a cut source any more: a part's throw here is logged, never lost silently.
                return STEPS.sourceDone(s0, ctxOf(list[i]), { ...found, error: found.error || e || null, rows: !e && Array.isArray(rows) ? [...rows] : [], drops: [...(lateDrops.get(i) || [])], late: true })
                    .catch((x) => console.log(`${s0.tag} late source ${list[i]}: step part sourceDone failed: ${clean(s0, String(x && x.message)).slice(0, 120)}`));
            };
            // A source still open when the phase ends is done as cut (it may answer later: a late answer).
            ph.phase.ended.then(() => {
                list.forEach((v, i) => {
                    if (!ph.done.has(i)) doneOf(i)({ cut: true, error: Object.assign(new Error(`${s0.label} source ${v} cut by the phase end`), { name: 'AbortError' }) }).catch(() => {});
                });
            });
            // throttleScope 'item' (a part asks for it): a throttle answer fails that source only; else one throttle for the provider.
            const scoped = (e) => (plan.throttleScope === 'item' && B.isThrottle(e)
                ? Object.assign(new Error(e.message), { status: e.status, retryAfter: e.retryAfter, itemThrottle: true }) : e);
            // A part mode may give a run { outlive: ms } (A6): the source then reads on its own limit, not the
            // title's; what it finds after the title returned comes back through the late sourceDone.
            const cutAt = (i) => () => Boolean(ph.done.has(i) && ph.done.get(i).cut);
            // P0b D9: master drops of a source read on time count for the call (ctx.masterDrops); a cut source's
            // go on its late sourceDone.
            const lateDrops = new Map();
            const noteDrops = (i, x) => {
                const d = x && typeof x === 'object' ? MASTER_DROPS.get(x) : null;
                if (!d) return;
                if (cutAt(i)()) lateDrops.set(i, d); else STEPS.noteDrops(s0, d);
            };
            // plan.readInTurn (hedge): source i reads its links once sources 0 to i-1 ended.
            const turns = plan.readInTurn && mode === 'hedge' ? list.map(() => settled()) : null;
            const moreOf = (o, i, at) => {
                const m = runMore(o, own, at, cutAt(i));
                return turns && i > 0 ? { ...(m || {}), turn: Promise.all(turns.slice(0, i).map((t) => t.p)) } : m;
            };
            const runOf = (v, i, at = null) => (cancel, o) => tail(v, cancel, doneOf(i), moreOf(o, i, at)).then((rows) => { endTurn(turns, i, rows); return rows; }, (e) => { endTurn(turns, i, null); throw e; }).then(async (rows) => {
                noteDrops(i, rows);
                await endOf(i, rows, null);
                return rows;
            }, async (e) => {
                noteDrops(i, e);
                await endOf(i, null, e);
                throw scoped(e);
            });
            list = [...list];
            const runs = list.map((v, i) => runOf(v, i));
            // A5: a part mode may add a source while the phase runs (an answer named one not in the list).
            let open = true;
            if (own) {
                runs.add = (v) => {
                    if (typeof v !== 'string' || !v || v.length > 200) throw new Error(`${s0.label}: step part: runs.add takes a value`);
                    if (list.includes(v)) return null;
                    if (!open) throw new Error(`${s0.label}: step part: runs.add after the mode returned`);
                    list.push(v);
                    ph.addName(v);
                    const run = runOf(v, list.length - 1, (askList || ask.list).length + list.length - 1);
                    runs.push(run);
                    return run;
                };
            }
            try {
                return own ? await own(runs, { ...plan, list, mode }) : await B.runSources(s0, mode, plan.afterMs, runs, { firstErrorStops: plan.firstErrorStops });
            } finally { open = false; ph.phase.end('sources done'); }
        };
        const rows = ask ? await runAsks() : await tail(null);
        if (Array.isArray(rows) && rows.notListed && !rows.length && rows.why === 'no source to ask') return quietNotListed(s0, rows.why);
        if (Array.isArray(rows) && !rows.length && rows.droppedBy) return droppedAll(s0, rows.droppedBy);
        // With blocks on, a not-listed or wrong-film answer leaves as it is (engine 3); with none on,
        // it passes the secret screen as in engine 2.
        if (s0.run.on && (rows.notListed || rows.titleMiss)) return rows;
        B.keepMove(s0, rows);
        const out = withoutSecretItems(s0, rows, dropped);
        if (Array.isArray(out) && out.length && s0.run.partial) {
            out.upstreamError = s0.run.incomplete ? `${s0.label}: lookup incomplete` : `${s0.label}: some sources were unavailable`;
        }
        // Wave 4: finishRows sees the title's rows after the engine's partial text.
        return stepsOn && Array.isArray(out) ? STEPS.finishRows(s0, s0.stepCtx, out) : out;
    }

    /**
     * P0b B5 reload: one ask of one title. The steps for one askEach value (or the record's one ask when it
     * has no askEach), on the record's host walk, with the record's limits: no other source, no plan, no read,
     * no row, no sourceDone, no cool-down check. Step parts see session, askValues, hostOrder, onHost,
     * onReply and hostsFailed as in a title; the phase holds this one value. Gives { item, links, answerUrl }
     * (item: the answer item, frozen, only with step parts on; else null) or { notListed, why }. Throws as
     * a find does (a throttle, every host failed).
     */
    async function askOnce(tmdbId, mediaType = 'movie', season = null, episode = null, value = null) {
        const rec = current();
        if (D.on(rec.source) || profileOf(rec.source.engine).find !== 'requests') throw new Error(`${rec.label || rec.id}: one ask needs a record with request steps`);
        try { return await askOnceRun(String(tmdbId), mediaType === 'movie' ? 'movie' : 'tv', season, episode, value); } catch (e) {
            throw scrubError(e, P.secretValuesOf(current(), deps()), { record: current() });
        }
    }
    async function askOnceRun(tmdbId, type, season, episode, value) {
        const accepts = current().source.accepts || {};
        if (!accepts[type] || (type === 'tv' && !(season && episode))) return notListed(`no ${type} ask`);
        const s = setup(type, season, episode, tmdbId);
        const start = await titleIds(s);
        if (start.rows) return notListed(start.rows.why || 'no title ids');
        const { ids } = start;
        const st = titleState(s, ids);
        const b = s.run.blocks || {};
        const ask = b.sources && isObj(b.sources.askEach) ? b.sources.askEach : null;
        if (ask ? (typeof value !== 'string' || !value) : value != null) return notListed('not an ask of this record');
        const stepsOn = STEPS.on(s);
        const ctxOf = (state, v) => Object.freeze({ ids, trial: Boolean(opts.trial), value: v, as: ask && v != null ? ask.as : null, values: state.values,
            fillHeaders: (h) => P.fillHeaders(s, state, h, true) });
        if (stepsOn) {
            s.stepCtx = ctxOf(st, null);
            const sess = await STEPS.session(s, s.stepCtx);
            if (sess && sess.notListed) return notListed(sess.notListed);
            if (sess && sess.values) Object.assign(st.values, sess.values);
        }
        const steps = stepsOf(s.source);
        const split = ask ? Math.max(0, steps.findIndex((x) => x.name === ask.fromStep)) : 0;
        let common = {};
        let stx = st;
        let ph = null;
        try {
            for (let i = 0; i < split; i++) {
                const r = await stepAt(s, ids, st, steps[i], false);
                if (r.notListed) return r;
                if (r.dropped) return notListed(`${steps[i].name} dropped`);
                common = { root: r.root, answerUrl: r.url };
            }
            if (ask) {
                stx = titleState(s, ids);
                Object.assign(stx.values, st.values, { [ask.as]: value });
                if (st.move) stx.move = st.move;
                if (st.sessionHost) { stx.sessionHost = st.sessionHost; stx.sessionsByHost = st.sessionsByHost; }
                if (stepsOn) {
                    ph = STEPS.startPhase(s, [value], false);
                    s.stepCtx = ctxOf(stx, value);
                    Object.assign(stx.values, await STEPS.askValues(s, s.stepCtx, value));
                }
            }
            const stepKeys = b.stepKeys || null;
            const f = stepKeys && stepKeys.walk ? await walkHosts(s, ids, stx, steps, stepKeys.walk) : await findSteps(s, ids, stx, steps, ask ? { from: split, ...common } : {});
            if (f.notListed) return notListed(f.why || 'not in its answer');
            if (f.dropped || f.plainEmpty || !Array.isArray(f.links)) return notListed('no usable answer');
            return { item: f.item || null, links: f.links, answerUrl: f.answerUrl || null };
        } catch (e) {
            if (e && e.code === 'TEMPLATE_VALUE') return notListed(`no ${String(e.placeholder || 'value').replace(/^v\./, '')}`);
            throw e;
        } finally { if (ph) ph.phase.end('one ask'); }
    }

    return { titleSteps, askOnce };
};
