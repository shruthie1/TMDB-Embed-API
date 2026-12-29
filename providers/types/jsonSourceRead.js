'use strict';
// json-source flow, host walk and reads: hosts in turn, subtitle requests, file and master reads,
// row languages and the secret screen.
// A part of the one flow: jsonSourceFlow.js create() installs it on the resolver context `flow`
// (the record, options and every part's functions) and calls across parts through it.

const P = require('./jsonSourceParts');
const B = require('./jsonSourceBlocks');
const tagged = require('../../lib/media/masterRow');
const { knownLanguage } = require('../../utils/streamSchema');
const K = require('./jsonSourceKeys');
const STEPS = require('./jsonSourceSteps');
const hls = require('../../lib/media/hlsManifest');
const { createDropAccount, attach, record: recordDrops } = require('../../lib/selfheal/dropAccount');
const { MASTER_DROPS, rowsNotListed } = require('./jsonSourceFlowShared');

const { isObj, notListed, at, pathFor } = P;

/** Adds this part's functions to the resolver context; gives the ones other parts call. */
module.exports = function install(flow) {
    const { opts } = flow;
    const wrongFilm = (...a) => flow.wrongFilm(...a);
    const runtimeOn = (...a) => flow.runtimeOn(...a);
    const clean = (...a) => flow.clean(...a);
    const headRead = (...a) => flow.headRead(...a);
    const fileLength = (...a) => flow.fileLength(...a);
    const probeCold = (...a) => flow.probeCold(...a);
    const masterLength = (...a) => flow.masterLength(...a);
    const runStep = (...a) => flow.runStep(...a);
    const findSteps = (...a) => flow.findSteps(...a);
    const urlBaseOf = (...a) => flow.urlBaseOf(...a);

    /**
     * hosts.walk (wave 2 W12): the find steps on each host in turn. A failure or a not-here answer
     * moves on; the first host with links wins and stays the base. End: every host not here = not
     * listed; a not-here mixed with a failure = the joined error marked titleEmpty.
     */
    /** A promise that ends once (p, end): the turn of the next source in readInTurn. */
    function settled() {
        let end = null;
        const p = new Promise((ok) => { end = ok; });
        return { p, end };
    }

    /** readInTurn: source i ended without rows, so the next may read. A source with rows keeps its turn: the hedge cancels the rest. */
    function endTurn(turns, i, rows) {
        const won = Array.isArray(rows) && rows.length > 0 && !rows.notListed && !rows.titleMiss;
        if (turns && turns[i] && !won) turns[i].end();
    }

    /** readInTurn: wait until the sources before this one ended without rows; a cancel meanwhile stops it. */
    async function waitTurn(s, value, turn, cancel) {
        const signals = [cancel, s.signal].filter(Boolean);
        const stop = () => Object.assign(new Error(`${s.label} source ${value} not read: a source before it answered`), { name: 'AbortError' });
        if (signals.some((x) => x.aborted)) throw stop();
        let off = () => {};
        const aborted = new Promise((ok, fail) => {
            const on = () => fail(stop());
            for (const x of signals) x.addEventListener('abort', on, { once: true });
            off = () => { for (const x of signals) x.removeEventListener('abort', on); };
        });
        try { await Promise.race([turn, aborted]); } finally { off(); }
    }

    /**
     * hosts.walk order: the start host over the config field's seed (heal.startHost, B.startOf), then the
     * field's other hosts before the list, and an envFirst address before all. A verify pin alone, as before.
     */
    function walkOrderOf(s, list) {
        const startHost = s.run.blocks.startHost;
        const start = B.startOf(s.rec, s.run.blocks, s.d);
        const pin = s.d.pinnedBase ? s.d.pinnedBase(s.rec.id) : null;
        const env = pin ? null : B.envHost(startHost);
        return K.walkOrder(pin, env || start, [start, ...B.fieldHosts(s.rec, s.d, startHost), ...list]);
    }

    /** The session page on [host] for this title, once (st.sessionsByHost): its values. */
    function sessionOn(s, st, host) {
        if (!st.sessionsByHost.has(host)) {
            const values = {};
            const ctx = Object.freeze({ ...s.stepCtx, values });
            st.sessionsByHost.set(host, STEPS.session(s, ctx).then((r) => ({ ...values, ...((r && r.values) || {}) })));
        }
        return st.sessionsByHost.get(host);
    }

    async function walkHosts(s, ids, st, steps, list) {
        const order0 = walkOrderOf(s, list);
        // The host the title's session page ran on goes first: its values ({v.<name>}) belong to it.
        let order = st.sessionHost && order0.includes(st.sessionHost) ? [st.sessionHost, ...order0.filter((h) => h !== st.sessionHost)] : order0;
        // Wave 4: hostOrder may reorder the hosts, onHost gives values for one host, hostsFailed picks the error.
        const stepsOn = STEPS.on(s);
        if (stepsOn) order = await STEPS.hostOrder(s, s.stepCtx, order);
        const fails = []; const errors = []; let notHere = 0; let skipped = null;
        for (const host of order) {
            if (s.signal && s.signal.aborted) break;
            if (stepsOn) {
                // P0b A1: a part may skip a host; it is not asked and counts as neither a failure nor not here.
                const v = await STEPS.onHost(s, s.stepCtx, host);
                if (v.skip) { skipped = v.skip; continue; }
                Object.assign(st.values, v.values);
            }
            // P0b A3: the source's own host, so walks that run at once never share one.
            s.run.base = host; s.hostBase = host;
            // Another host than the session page's: its own page gives its values (once per title and host), as the
            // device runs the whole title again on the next host (PhasedRun hosts).
            if (st.sessionsByHost && host !== st.sessionHost) {
                // The last host's page values never go to this one, also when its own page gives none.
                const own = s.rec.source.session.request;
                for (const name of Object.keys((own && own.value) || {})) delete st.values[name];
                try { Object.assign(st.values, await sessionOn(s, st, host)); } catch (e) {
                    if (B.isThrottle(e) || (s.signal && s.signal.aborted)) throw e;
                    fails.push(`${host}: ${clean(s, String(e && e.message)).slice(0, 80)}`);
                    errors.push({ host, error: e });
                    continue;
                }
            }
            let f;
            try { f = await findSteps(s, ids, st, steps, {}); } catch (e) {
                if (B.isThrottle(e) || (e && e.code === 'TEMPLATE_VALUE')) throw e;
                fails.push(`${host}: ${clean(s, String(e && e.message)).slice(0, 80)}`);
                errors.push({ host, error: e });
                // The session's host is up (a 4xx): its values ({v.<name>}) belong to it, so no other host is asked with them.
                if (host === st.sessionHost && e && e.status > 0 && e.status < 500) break;
                continue;
            }
            // The session's host answered: its answer stands, as on one host (no other host gets its values).
            if (host === st.sessionHost && f.notListed) return f;
            if (f.notListed && f.notHere) { notHere++; continue; }
            if (f.notListed) { fails.push(`${host}: ${f.why || 'not listed'}`); continue; }
            return f;
        }
        if (!fails.length) return notListed(notHere || !skipped ? 'the answer says not here' : `every host skipped: ${skipped}`);
        const e = new Error(`${s.label}: every host failed for ${s.title.tmdbId}: ${fails.join('; ')}`.slice(0, 300));
        if (notHere) e.titleEmpty = true;
        if (!stepsOn) throw e;
        // P0b A2: with a host that said not here, a part may end the walk as not listed.
        const out = await STEPS.hostsFailed(s, s.stepCtx, { error: e, errors, notHere });
        if (out instanceof Error) throw out;
        // shapeChanged: the answer had no usable link; the title fails with this error when no source gives a row.
        return { ...notListed(out.notListed), notHere: true, ...(out.shapeChanged ? { shapeChanged: e } : {}) };
    }

    /**
     * P0b B3: the value table the subtitle request of this answer fills from (a part's askSubtitles: {base}
     * is the host it names), or null when a part says not to ask it. Without the point: st, as before.
     */
    async function subtitleState(s, st, found) {
        if (!STEPS.on(s) || !STEPS.runs(s, 'askSubtitles')) return st;
        const r = await STEPS.askSubtitles(s, s.stepCtx, found);
        if (r === false) { console.log(`${s.tag} ${s.desc} subtitles: not asked (step part)`); return null; }
        if (!r) return st;
        const out = r.base ? { ...st, lookup: (name) => (name === 'base' ? r.base : st.lookup(name)) } : { ...st };
        // late: the rows do not wait for this request; finish.subtitles joins it late (subtitlesFinish).
        if (r.late) out.subsLate = true;
        return out;
    }

    /** Spec 2.5: the subtitle request. Never fails the title. */
    async function subtitleRequest(s, ids, st, found) {
        const spec = s.source.subtitles;
        if (!spec || !spec.request) return found.subtitles;
        const sx = await subtitleState(s, st, found);
        // late: without finish.subtitles nothing joins a late list, and the rows must not wait for it.
        if (!sx || sx.subsLate) return found.subtitles;
        try {
            // find.retry never repeats the subtitle request (engine3 SPEC 10 R10).
            const r = await runStep(s, ids, sx, { name: 'subtitles', ...spec.request }, { last: true, retry: false });
            if (r.notListed) throw new Error(r.why || 'not listed');
            const list = at(r.root, pathFor(spec.list, s.title.type));
            return P.subtitlesOf2(list, spec, urlBaseOf(spec.urlBase, sx, r.url), found.subtitles);
        } catch (e) {
            console.log(`${s.tag} subtitles failed: ${clean(s, String(e && e.message)).slice(0, 80)}`);
            return found.subtitles;
        }
    }

    /** P0b B1: link.rowWait (a promise of a row or null), taken once. A rejection fails that master as a failed read. */
    async function rowWaitOf(link) {
        const r = await link.rowWait;
        delete link.rowWait;
        if (r === null || r === undefined) return null;
        if (!isObj(r) || typeof r.url !== 'string') throw new Error('step part: link.rowWait must give a row or null');
        return r;
    }

    /** P0b: link.planWait (a promise of { language, drop, reason } or null) becomes link.plan. */
    async function planOf(link) {
        if (!link || !link.planWait) return;
        const p = await link.planWait;
        delete link.planWait;
        if (p !== null && p !== undefined) {
            if (!isObj(p)) throw new Error('step part: link.planWait must give a plan or null');
            link.plan = p;
        }
    }

    /** Spec 5: the whole-list label. The record's originalAudio always wins. */
    function labels(s, links) {
        const originals = (s.source.originalAudio || []).map((v) => String(v).trim().toLowerCase());
        const isOriginal = (l) => originals.length > 0 && [l.mode, l.language].some((v) => originals.includes(String(v || '').trim().toLowerCase()));
        const fixed = s.source.fields && s.source.fields.languageValue ? knownLanguage(s.source.fields.languageValue) : null;
        return links.map((l) => {
            // Wave 4: a step part's language plan (link.plan) decides the label.
            if (l.plan) {
                const planned = l.plan.drop ? null : knownLanguage(l.plan.language);
                return { original: false, audioName: String(planned || l.language || 'Unknown').trim().slice(0, 40) || 'Unknown', language: planned };
            }
            const stated = String(l.language || '').trim();
            const name = stated || fixed || 'Unknown';
            const original = isOriginal(l);
            return { original, audioName: original ? 'Original' : name.slice(0, 40), language: original ? null : knownLanguage(name) };
        });
    }

    async function readFiles(s, found, headers) {
        const said = labels(s, found.links);
        const originalTags = (link, x) => (x.original ? P.shapeTags(s.d.cachedTags(link.url)) : null);
        const rows = found.links.map((l, i) => P.fileRow(s.rec, l, said[i], found.subtitles, originalTags(l, said[i]), headers));
        if (!rows.length) return rowsNotListed();
        const { best, bytes } = await headRead(s, rows, headers);
        if (runtimeOn(s)) {
            const { verdict, seconds, want } = await fileLength(s, bytes);
            // A move is kept only with a full length (engine3 SPEC 10 R6).
            if (s.run.on && verdict === 'ok') { s.run.lengthOk = true; if (s.ev) s.ev.lengthOk = true; }
            if (verdict === 'mismatch') {
                console.log(`${s.tag} wrong film ${s.title.tmdbId}: file ${Math.round(seconds / 60)}m vs TMDB ${want}m; rows dropped`);
                return wrongFilm(s, rows.length);
            }
            if (verdict === 'shorter') B.markShorter(s, best, seconds, want);
        }
        await probeCold(s, rows, found, said);
        return rows;
    }

    /** Spec 4 step 10: an untagged master takes the link's stated language. Nothing is removed. */
    // The audio name is the master's label (fields.label) when it has one, else the language (spec 4 step 10).
    function stateLanguage(row, lang, label) {
        if (!lang || row.languages.length) return row;
        const name = String(label || '').trim().slice(0, 40) || null;
        // Several untagged renditions (review I3): the row keeps the stated
        // language for the ranking (CLAUDE.md rule 1), but no track is guessed
        // to be that one: the audio entries stay as the master has them.
        if (row.audio.length > 1) { /* tracks unchanged */ }
        else if (row.audio.length === 1) row.audio[0] = { ...row.audio[0], language: lang, name: name || row.audio[0].name || lang };
        else row.audio = [{ tagged: false, language: lang, languageCode: null, name: name || lang, uri: null, channels: null, codec: null, default: true }];
        row.languages = [lang];
        row.languageSource = 'record';
        row.title = row.title.replace(/ · Unknown$/, ` · ${lang}`);
        return row;
    }

    /** One master read into a row (hosts.relays, media.readHeaders and the 2.14 fields when on): { row, text, url } or throws. */
    async function masterRow(s, found, link, headers) {
        const stepKeys = s.run.blocks.stepKeys || null;
        let r; let url = link.url;
        let rowHeaders = headers;
        // media.timeoutMs (wave 2 C7): the master read's own time limit.
        const mt = { playlist: true, ...(stepKeys && stepKeys.mediaTimeoutMs ? { timeoutMs: stepKeys.mediaTimeoutMs } : {}) };
        const baseOrigin = (() => { try { return new URL(B.hostOf(s)).origin; } catch { return null; } })();
        // hosts.relays.onlyListedOrigins (wave 2 W26): a master off the page host and the relays is read directly.
        const listed = () => { try { const o = new URL(link.url).origin; return o === baseOrigin || (found.relays || []).includes(o); } catch { return false; } };
        if (found.relays && !link.also && !(stepKeys && stepKeys.onlyListedOrigins && !listed())) {
            const h = found.readHeaders || headers;
            const per = stepKeys && stepKeys.perHostHeaders;
            ({ r, url } = await B.relayRead(s, link.url, found.relays, per ? (host) => K.headersFor(h, baseOrigin, host) : h, mt));
            if (per) rowHeaders = K.headersFor(headers, baseOrigin, new URL(url).origin);
        } else {
            // media.retry (wave 2 W5): a listed status is read again after delayMs, up to times.
            const readOnce = async (u) => {
                let res = await s.read(u, { headers: found.readHeaders || headers, ...mt });
                for (let n = 0; stepKeys && stepKeys.retry && stepKeys.retry.on.includes(res.status) && n < stepKeys.retry.times; n++) {
                    console.log(`${s.tag} master ${res.status}, read again`);
                    await new Promise((ok) => setTimeout(ok, stepKeys.retry.delayMs));
                    res = await s.read(u, { headers: found.readHeaders || headers, ...mt });
                }
                { const t = B.throttleError(s, 'master', res); if (t) throw t; }
                if (res.status !== 200) throw Object.assign(new Error(`${s.label} master HTTP ${res.status}`), { status: res.status });
                return res;
            };
            // fields.alsoLink fallback: the second address with the same headers, after a failed read
            // or a 200 whose body is no master (no variants), as the old servers and the app do.
            const noVariants = (res) => !hls.parseLevels(String(res.text == null ? '' : res.text), link.url).length
                && !(stepKeys && stepKeys.mediaPlaylistRow && hls.isMedia(String(res.text == null ? '' : res.text)));
            let first = null;
            try { r = await readOnce(link.url); } catch (e) { first = e; }
            if (link.fallback && (first || noVariants(r))) {
                if (!first) console.log(`${s.tag} master has no variants, second address`);
                r = await readOnce(link.fallback); url = link.fallback;
            } else if (first) throw first;
            // The row keeps the address the record gave, not a redirect's (as 3d3058a and the old servers).
        }
        const display = link.label ? `${s.label} ${String(link.label).slice(0, 30)}` : s.label;
        const subSpec = s.source.subtitles || {};
        let row = tagged.rowFromMaster(r.text, url, { provider: s.rec.id, display, headers: rowHeaders,
            subtitles: link.also ? [...found.subtitles, ...(link.subtitles || []).filter((x) => !found.subtitles.some((y) => y.url === x.url))] : found.subtitles,
            ...(stepKeys ? { qualityRule: stepKeys.qualityRule, mediaPlaylistRow: stepKeys.mediaPlaylistRow, trackName: stepKeys.trackName,
                masterSubtitles: stepKeys.fromMaster ? { idPrefix: subSpec.idPrefix } : null } : {}) });
        if (!row) throw Object.assign(new Error(`${s.label} master has no variants`), { notPlayable: true });
        const fixed = s.source.fields && s.source.fields.languageValue ? knownLanguage(s.source.fields.languageValue) : null;
        // Wave 4: the master text is in hand; a step part may start its reads of it before the plan wait.
        if (STEPS.on(s)) STEPS.masterText(s, s.stepCtx, { link, text: r.text, url, headers: rowHeaders });
        // P0b: a plan still being made (link.planWait) is waited for after the read, never before it.
        if (link.planWait) await planOf(link);
        // Wave 4: a step part's language plan (link.plan) replaces the stated language.
        const lang = link.plan ? (link.plan.drop ? null : knownLanguage(link.plan.language))
            : (link.language && (stepKeys && stepKeys.statedText ? link.language : knownLanguage(link.language))) || fixed;
        // languages.stated (wave 2 W4): 'hint' needs a rendition to name it; 'oneRendition' only for one untagged rendition.
        if (stepKeys && stepKeys.stated === 'hint') row = K.statedHint(row, link.language);
        else if (stepKeys && stepKeys.stated === 'oneRendition') row = K.statedOneRendition(row, lang, (m) => console.log(`${s.tag} ${m}`));
        else row = stateLanguage(row, lang, link.label);
        // fields.codec (wave 2 W16): only when the master states no CODECS.
        if (stepKeys && (stepKeys.codec || link.also) && !row.videoCodec) row.videoCodec = K.codecOf(link.url, link.codec);
        if (s.run.on) B.rowFields(s, row, link, headers);
        return { row, text: r.text, url, link };
    }

    /**
     * Reads masters (SPEC 3 steps 9 and 10). Every master at once and a failed one
     * is dropped. With the sources block (no askEach) each master is a source:
     * mode all or inTurn, partial when one fails and another gives rows.
     */
    async function readMasters(s, found, headers, asSources, refind) {
        const b = s.run.blocks;
        // lengthProof.seriesRuntime 'page' (K18): a series is checked against the page runtime alone.
        const series = Boolean(s.run.on && b && b.seriesRuntime === 'page' && s.title.type !== 'movie' && !(s.rec.checks && s.rec.checks.runtime === false));
        const runtime = runtimeOn(s) || series;
        // lengthProof.waitInBudget (K17): the length proof finishes inside the title budget or gives no row.
        const waitIn = Boolean(s.run.on && b && b.waitInBudget);
        const cut = () => { if (waitIn && s.signal && s.signal.aborted) throw s.signal.reason; };
        let wantAt = null;
        const want = () => (wantAt = wantAt || (series ? Promise.resolve(found.pageRuntime || null) : B.wantedRuntime(s, found)));
        const stepKeys = b.stepKeys || null;
        // Wave 1 review fault 3: the TMDB runtime is asked now but never waited for before the
        // masters (old engine 1 and catalogue-hls read the master first). A slow runtime costs no row.
        // With waitInBudget it is waited for first, never past the budget (the old server code).
        // lengthProof.fromAnswerOnly (wave 2 W19): the runtime is read only when a finished media playlist needs it.
        if (runtime && s.run.on && !(stepKeys && stepKeys.fromAnswerOnly)) {
            if (waitIn) await B.inBudget(s, want());
            else want().catch(() => {});
        }
        const per = runtime && b.perSource;
        const answerLength = async (m) => {
            const seconds = hls.parseDuration(m.text);
            if (s.title.type !== 'movie' || !(seconds > 0) || !/^#EXT-X-ENDLIST\s*$/m.test(m.text)) return null;
            const minutes = await want();
            if (require('../../lib/selfheal/canary').runtimeVerdict(seconds, minutes) !== 'mismatch') return 'ok';
            console.log(`${s.tag} runtime mismatch ${s.title.tmdbId}: ${Math.round(seconds / 60)}m vs ${minutes}m - row dropped`);
            return 'mismatch';
        };
        // verify.firstSegment (wave 2 W6): the byte check runs beside the master read.
        const fs = stepKeys && stepKeys.firstSegment;
        const sv = fs ? require('../../lib/media/segmentVerify') : null;
        const verifyOf = (url) => Promise.resolve().then(() => s.d.verifyBytes({ url, headers, container: 'hls', provider: s.rec.id })).catch(() => null);
        const settle = async (p) => { let v = await p; if (v && v.later) v = await v.later.catch(() => v); return v; };
        const verify = async (m, started) => {
            let v = await settle(started || verifyOf(m.url));
            if (fs.secondLook && v && sv.inconclusive(v)) {
                const left = (Number(process.env.PROVIDER_DEADLINE_MS) || 20000) - (Date.now() - s.startedAt);
                const room = sv.ATTEMPT_MS + ((stepKeys.finishSubtitles && stepKeys.finishSubtitles.waitMs) || 0) + 1000;
                if (left < room) console.log(`${s.tag} byte check ${v.reason}, no second look (${left} ms left)`);
                else {
                    const first = v.reason;
                    s.d.forgetBytes(m.url);
                    v = await settle(verifyOf(m.url));
                    console.log(`${s.tag} byte check ${first}, second look: ${v ? (v.ok ? 'ok' : v.reason) : 'no verdict'}`);
                }
            }
            const kind = K.segmentKind(v, sv.provenDead);
            const act = kind ? fs[kind] : null;
            if (act === 'drop') { console.log(`${s.tag} placeholder bytes (${v.reason}), dropped`); m.placeholder = true; }
            else if (act === 'mark') { m.row.byteCheck = { ok: false, reason: v.reason }; console.log(`${s.tag} ${v.reason}, kept and sinks`); }
        };
        const mode = asSources ? b.sources.mode : 'all';
        const hosts = s.run.on ? [] : (s.rec.hostRoutes || []).map((h) => h.host).filter(Boolean);
        const one = async (link) => {
            if (hosts.length && !hosts.includes(new URL(link.url).hostname)) console.log(`${s.tag} master on a new host ${new URL(link.url).hostname} for ${s.desc}`);
            // P0b B1: a row a step part built from evidence it already holds (link.rowWait): no master read,
            // byte check, masterRead or length read for it. Null: the normal read.
            if (link.rowWait && STEPS.on(s)) {
                const own = await rowWaitOf(link);
                if (own) return { row: own, text: null, url: link.url, link, own: true };
            }
            const started = fs && !found.relays && !link.also ? verifyOf(link.url) : null;
            const m = await masterRow(s, found, link, headers);
            // Wave 4: masterRead, with the master text in hand (a throw fails this master).
            if (STEPS.on(s)) m.row = await STEPS.masterRead(s, s.stepCtx, m);
            if (per && asSources) { m.verdict = stepKeys && stepKeys.fromAnswerOnly ? await answerLength(m) : await B.lengthOf(s, m, await want(), found.readHeaders || headers); cut(); }
            if (fs && m.verdict !== 'mismatch') await verify(m, started);
            return m;
        };
        const readAll = async () => {
            const out = [];
            if (mode === 'inTurn') {
                for (const link of found.links) {
                    const x = await one(link).then((m) => ({ m }), (e) => ({ e }));
                    out.push(x);
                    if (x.e && B.isThrottle(x.e)) break;
                }
            } else {
                out.push(...await Promise.all(found.links.map((l) => one(l).then((m) => ({ m }), (e) => ({ e })))));
            }
            return out;
        };
        let results = await readAll();
        // An expired master status reads the finder once more for a fresh link.
        if (refind && results.some((x) => x.e && s.statuses.expired.includes(x.e.status))) {
            console.log(`${s.tag} master expired for ${s.desc}: finder read again for a fresh link`);
            found = await refind();
            if (found.notListed) return rowsNotListed();
            results = await readAll();
        }
        if (per && !asSources) {
            for (const x of results) {
                if (!x.m || x.m.own) continue;
                x.m.verdict = await B.lengthOf(s, x.m, await want(), found.readHeaders || headers);
                if (waitIn && s.signal && s.signal.aborted) { x.e = s.signal.reason; delete x.m; }
            }
        }
        const failures = results.filter((x) => x.e).map((x) => x.e);
        // P0b D9: each master this source dropped on a failed read, with its status, for the step parts.
        const drops = STEPS.on(s) ? failures.map((e) => ({ status: e && Number.isInteger(e.status) ? e.status : null, transient: K.isTransient(e) })) : null;
        const withDrops = (x) => { if (drops && x && typeof x === 'object') MASTER_DROPS.set(x, drops); return x; };
        // The log names a failed master by its link index (engine 2) or its failure index (blocks on).
        if (found.links.length > 1) {
            const named = s.run.on ? failures.map((e, i) => [i, e]) : results.map((x, i) => [i, x.e]).filter(([, e]) => e);
            for (const [i, e] of named) console.log(`${s.tag} master ${i} failed: ${clean(s, String(e.message)).slice(0, 80)}`);
        }
        const read = results.filter((x) => x.m).map((x) => x.m);
        const good = read.filter((m) => !m.placeholder);
        // verify.firstSegment drop: every row dropped is no rows with the drop account, never not listed.
        if (read.length && !good.length) {
            console.log(`${s.tag} ${s.desc}: every master is placeholder bytes - dropped`);
            return Object.assign([], { droppedBy: [{ stage: null, reasons: { placeholder: read.length } }] });
        }
        // Wave 1 K7: no row and a master ended on a host 429: the last host 429 wins.
        // sources.failedError 'generic' (wave 1 gate 2, the old server code): else a provider throttle,
        // else the title's own stop, else "<label> has no verified playable source" with no status.
        if (!good.length && s.run.on && b.failedGeneric) {
            const stop = failures.filter((e) => e && e.hostThrottle).pop() || failures.find((e) => B.isThrottle(e));
            if (stop) throw withDrops(stop);
            if (s.signal && s.signal.aborted) throw s.signal.reason;
            throw withDrops(new Error(`${s.label} has no verified playable source`));
        }
        if (!good.length) throw withDrops(failures.filter((e) => e && e.hostThrottle).pop() || failures.find((e) => !(e && e.hostSkip)) || failures[0]);
        let kept = good;
        if (per) {
            kept = good.filter((m) => m.verdict !== 'mismatch');
            // fromAnswerOnly: every link a length mismatch is not listed (the old rule for this check).
            if (!kept.length && stepKeys && stepKeys.fromAnswerOnly && !failures.length && good.length === found.links.length) return rowsNotListed('every master is another length');
            if (!kept.length) {
                // lengthProof.wrongFilm 'notListed' (review 2 F4, the old server code): no row, a wrong film and a
                // failed master is an error, never "not listed": the host 429 when a master ended on one,
                // the title's own stop when it fired, else "no verified playable source".
                if (failures.length && s.run.on && b.wrongFilmNotListed) {
                    const host = failures.filter((e) => e && e.hostThrottle).pop();
                    if (host) throw host;
                    if (s.signal && s.signal.aborted) throw s.signal.reason;
                    throw new Error(`${s.label} has no verified playable source`);
                }
                return wrongFilm(s, good.length, { failed: failures.length > 0 });
            }
        } else if (runtime && good.some((m) => !m.own)) {
            // P0b B1: a step part's own row has no master text to measure.
            const read2 = good.filter((m) => !m.own);
            const rows = read2.map((m) => m.row);
            const iTel = rows.findIndex((r) => r.languages.includes('Telugu'));
            const t = read2[iTel >= 0 ? iTel : 0];
            const wanted = await want();
            const rc = await masterLength(s, t.text, t.url, wanted, found.readHeaders || headers);
            cut();
            if (rc.verdict === 'mismatch') {
                console.log(`${s.tag} wrong film ${s.title.tmdbId}: ${Math.round(rc.seconds / 60)}m vs TMDB ${wanted}m; rows dropped`);
                return wrongFilm(s, good.length);
            }
            if (rc.verdict === 'ok') { s.run.lengthOk = true; if (s.ev) s.ev.lengthOk = true; }
            if (rc.verdict === 'shorter') B.markShorter(s, t.row, rc.seconds, wanted);
            if (rc.seconds && !s.run.on) console.log(`${s.tag} ${s.desc} runtime ${Math.round(rc.seconds / 60)}m vs TMDB ${wanted || '-'}m (${rc.oneLevel})`);
        }
        const rows = kept.map((m) => m.row);
        // finish.fileLanguages (wave 2 W7): a row with no levels and no languages reads its file's own tags.
        if (stepKeys && stepKeys.fileLanguages) await fileLanguages(s, stepKeys.fileLanguages, kept.some((m) => m.own) ? kept.filter((m) => !m.own) : kept);
        // sources.partialOn 'transient' (wave 2 W21): only a 5xx, timeout or network error makes the answer partial.
        const counted = stepKeys && stepKeys.partialOn === 'transient' ? failures.filter(K.isTransient) : failures;
        // An asked item's master dropped this way makes the answer partial too, when the record says partialOn.
        if ((asSources || (stepKeys && stepKeys.partialOn === 'transient')) && counted.length) {
            s.run.partial = true;
            if (counted.some((e) => B.isBudget(s, e)) && !counted.some((e) => !B.isBudget(s, e))) s.run.incomplete = true;
        }
        console.log(`${s.tag} ${s.desc}: ${rows.length} master(s) ` + rows.map((r) => `${r.quality}:${r.languages.join('/') || 'und'}`).join(','));
        return withDrops(rows);
    }

    async function fileLanguages(s, spec, kept) {
        const tag = (row, f) => { if (f && Array.isArray(f.languages) && f.languages.length) { Object.assign(row, { languages: f.languages, languageSource: 'ts-pmt' }); return true; } return false; };
        const cold = [];
        for (const m of kept) {
            const row = m.row;
            if (row.levels.length || row.languages.length) continue;
            if (spec.when === 'now') { tag(row, await Promise.resolve().then(() => s.d.tsProbe(m.text, m.url, row.headers)).catch(() => null)); continue; }
            const f = s.d.tsCached(m.text, m.url);
            if (f === undefined) cold.push(m); else tag(row, f);
        }
        if (!cold.length) return;
        console.log(`${s.tag} ${s.desc}: ${cold.length} file tag probe(s) in background`);
        // On a host that finishes tags in the call (lib/media/tagHost), the probes are waited for here.
        await require('../../lib/media/tagHost').awaitInCall(s, s.d.later(s.rec.id, s.title.tmdbId, async () => {
            const changed = [];
            await Promise.all(cold.map(async (m) => {
                if (tag(m.row, await Promise.resolve().then(() => s.d.tsProbe(m.text, m.url, m.row.headers)).catch(() => null))) changed.push(m.row);
            }));
            return changed;
        }));
    }

    function secretDropError(s, dropped) {
        return Object.assign(new Error(secretDropText(s, dropped)), { code: 'ESECRETROW' });
    }
    function secretDropText(s, { rows, subs }) {
        const parts = [...(rows ? [`${rows} row(s)`] : []), ...(subs ? [`${subs} subtitle(s)`] : [])];
        return `${s.label}: ${parts.join(' and ')} dropped: each held a secret, and a link with a secret is never published`;
    }

    /**
     * Fix brief R1, last step: no row, subtitle, header or label leaves with one of the record's
     * secrets. Each such item is dropped (never scrubbed: a scrubbed link cannot play), counted in
     * the drop account, and named in the error: the title's error when no row is left, else the
     * partial error (rows.upstreamError).
     */
    function withoutSecretItems(s, rows, dropped) {
        if (!Array.isArray(rows) || !P.ownSecrets(s).length) return rows;
        for (let i = rows.length - 1; i >= 0; i--) {
            const row = rows[i];
            if (row && Array.isArray(row.subtitles)) {
                const keep = row.subtitles.filter((x) => !P.itemHolds(s, x));
                dropped.subs += row.subtitles.length - keep.length;
                if (keep.length !== row.subtitles.length) rows[i] = { ...row, subtitles: keep };
            }
            if (P.itemHolds(s, rows[i])) { rows.splice(i, 1); dropped.rows++; }
        }
        if (!dropped.rows && !dropped.subs) return rows;
        const text = secretDropText(s, dropped);
        console.log(`${s.tag} ${s.desc}: ${text}`);
        if (!rows.length && !rows.titleMiss && !rows.notListed) throw secretDropError(s, dropped);
        const acct = createDropAccount(s.rec.id, { tmdbId: s.title.tmdbId });
        acct.found(rows.length + dropped.rows);
        if (dropped.rows) acct.drop('secret', null, dropped.rows);
        if (dropped.subs) acct.drop('secret-subtitle', null, dropped.subs);
        const summary = acct.summary(rows);
        attach(rows, opts.trial ? summary : recordDrops(summary));
        if (rows.length) rows.upstreamError = text;
        return rows;
    }

    return { settled, endTurn, waitTurn, walkHosts, walkOrderOf, subtitleState, subtitleRequest, planOf, readFiles, readMasters, secretDropError, withoutSecretItems };
};
