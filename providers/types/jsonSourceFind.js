'use strict';
// json-source flow, find (profile find 'requests'): title state, request steps, choose and take,
// titleSearch, the pick, drop rules and early subtitles.
// A part of the one flow: jsonSourceFlow.js create() installs it on the resolver context `flow`
// (the record, options and every part's functions) and calls across parts through it.

const template = require('./template');
const P = require('./jsonSourceParts');
const B = require('./jsonSourceBlocks');
const K = require('./jsonSourceKeys');
const STEPS = require('./jsonSourceSteps');
const Search = () => require('./jsonSourceSearch');
const { createDropAccount, attach, record: recordDrops } = require('../../lib/selfheal/dropAccount');
const { HOOK_CALLS_MAX, ENTRY, ITEM, giveItem, giveEntry, ONE } = require('./jsonSourceFlowShared');

const { isObj, blank, notListed, at, pathFor, httpsUrl, httpsLink, str, sameText, shapeError } = P;

/** Adds this part's functions to the resolver context; gives the ones other parts call. */
module.exports = function install(flow) {
    const { opts } = flow;
    const clean = (...a) => flow.clean(...a);

    // ---- engine 2 and 3 (profile find 'requests') ----

    /** Per-title state: values taken, the decode hook's request count, secrets. */
    function titleState(s, ids) {
        const values = {};
        const secrets = s.source.secrets || {};
        let secretUses = 0;
        const secretOf = (name) => {
            if (!Object.prototype.hasOwnProperty.call(secrets, name)) throw new Error(`${s.label} secret ${name} is not named in source.secrets`);
            const v = P.secretValue(s.rec, secrets[name], s.d);
            if (blank(v)) throw Object.assign(new Error(`${s.label} missing secret ${name}`), { code: 'MISSING_SECRET' });
            // Fix brief R3: a short value would make the scrub damage normal text. Named by its variable only.
            if (String(v).length < require('../../lib/providers/secretScrub').MIN_LENGTH) {
                const ref = require('./jsonSourceRequestsCheck').secretRefOf(secrets[name]);
                throw Object.assign(new Error(`${s.label} secret ${name}: env PROVIDER_SECRET_${ref} is under ${require('../../lib/providers/secretScrub').MIN_LENGTH} characters; refused`), { code: 'SHORT_SECRET' });
            }
            s.secretValues.add(String(v));
            secretUses++;
            return String(v);
        };
        // A private config field (source.privateFields): the server's own value, guarded and scrubbed as a secret.
        const privateOf = (name) => {
            const PC = require('../../lib/providers/privateConfig');
            const v = PC.namesOf(s.rec).includes(name) ? PC.valueOf(s.rec.id, name) : null;
            if (blank(v)) throw Object.assign(new Error(`${s.label} private field ${name} has no value on this server`), { code: 'MISSING_PRIVATE' });
            s.secretValues.add(String(v));
            secretUses++;
            return String(v);
        };
        const lookup = (name) => {
            if (name.startsWith('v.')) return values[name.slice(2)];
            if (name.startsWith('secret.')) return secretOf(name.slice(7));
            if (name.startsWith('heal.')) return Search().healedField(s, name.slice(5));
            if (name.startsWith('config.')) return Search().configValue(s, name.slice(7));
            if (name.startsWith('private.')) return privateOf(name.slice(8));
            switch (name) {
                case 'base': return B.hostOf(s);
                case 'tmdb': return ids.tmdb;
                case 'imdb': return ids.imdb;
                case 'season': return s.title.season == null ? null : String(s.title.season);
                case 'episode': return s.title.episode == null ? null : String(s.title.episode);
                case 'timestamp': return String(Math.floor(s.now / 1000));
                case 'title': return ids.title;
                case 'year': return ids.year;
                default: return null;
            }
        };
        let hookCalls = 0;
        let lastUrl = null;
        // ctx.request of the decode block hook.
        const ctxRequest = async (req) => {
            if (++hookCalls > HOOK_CALLS_MAX) throw new Error(`${s.label} hook made more than ${HOOK_CALLS_MAX} requests`);
            if (!isObj(req) || typeof req.url !== 'string') throw shapeError(s.label);
            const method = req.method || 'GET';
            if (!['GET', 'POST'].includes(method)) throw shapeError(s.label);
            const headers = P.checkedHeaders(s, req.headers || {});
            if (req.body !== undefined && typeof req.body !== 'string') throw shapeError(s.label);
            // Fix brief R2: a hook request that carries a secret goes only to an origin the record lists.
            if (P.carriesSecret(s, { url: req.url, headers, body: req.body })) P.secretHostOk(s, { name: 'hook request' }, req.url);
            const res = await s.read(req.url, { method, headers, body: req.body });
            { const t = B.throttleError(s, 'hook request', res); if (t) throw t; }
            lastUrl = res.url || req.url;
            return { status: res.status, text: String(res.text == null ? '' : res.text), url: lastUrl };
        };
        return { values, lookup, secretOf, ctxRequest, lastUrl: () => lastUrl, secretUses: () => secretUses };
    }

    // P0b: {v.<name>?} in a request address is query text a step part gave (queryValues): blank = nothing,
    // else put in as it is, and only when it is query text (no host, path or fragment can come from it).
    const QUERY_TEXT = /^(?:[?&][A-Za-z0-9._~%-]+(?:=[A-Za-z0-9._~%+-]*)?)*$/;
    function queryText(s, urlT, st) {
        if (!urlT.includes('?}')) return urlT;
        return urlT.replace(/\{v\.([^{}?]*)\?\}/g, (_m, name) => {
            const v = st.values[name];
            if (v === undefined || v === null || v === '') return '';
            if (!STEPS.queryValues(s.source).includes(name) || typeof v !== 'string' || v.length > 200 || !QUERY_TEXT.test(v)) {
                throw Object.assign(new Error(`${s.label} {v.${name}?} is not query text`), { code: 'TEMPLATE_VALUE', placeholder: `v.${name}` });
            }
            return v;
        });
    }

    /** One request step (or the subtitle request): { root, url } or { notListed, why }. Throws on a broken answer. */
    async function runStep(s, ids, st, step, { last = false, choose = null, retry = true, rootOnly = false } = {}) {
        const type = s.title.type;
        const urlT = pathFor(step.url, type);
        if (!urlT) return notListed(`${step.name} has no ${type} address`);
        const method = step.method || 'GET';
        const usesBefore = st.secretUses();
        const headers = P.fillHeaders(s, st, step.headers);
        let body;
        if (step.body) {
            // With a part on, a field written as one {v.<name>} whose value a part set to null is left out.
            const entries = Object.entries(step.body.fields).filter(([, v]) => !(STEPS.on(s) && leftOut(v, st)))
                .map(([k, v]) => [k, typeof v === 'string' ? template.fillV2(v, st.lookup, 'raw') : v]);
            if (step.body.type === 'json') { body = JSON.stringify(Object.fromEntries(entries)); headers['Content-Type'] = 'application/json'; }
            else { body = new URLSearchParams(entries.map(([k, v]) => [k, String(v)])).toString(); headers['Content-Type'] = 'application/x-www-form-urlencoded'; }
        }
        const req = { method, url: template.fillV2(STEPS.on(s) ? queryText(s, urlT, st) : urlT, st.lookup, 'url'), headers, body };
        // Fix brief C2: a step that filled a secret (url, header or body) goes only to a host
        // the record lists; a host taken from an answer ({v.*}) never gets one.
        if (st.secretUses() > usesBefore || P.carriesSecret(s, req)) P.secretHostOk(s, step, req.url);
        // A reply a step part's findTitle already read for this very request in this title (handed once).
        const handed = !rootOnly ? takeHanded(st, step, req) : null;
        // find.retry and hosts.followMove (blocks); off, one plain read.
        const res = handed || (s.run.blocks.searchKeys && retry
            ? await Search().stepAnswer(s, st, step, req, () => B.stepRead(s, st, step, req, { retry }))
            : await B.stepRead(s, st, step, req, { retry }));
        // A throttle answer first (old quotaError ran before any status rule).
        { const t = B.throttleError(s, step.name, res); if (t) throw t; }
        // P0b: onReply sees the raw reply first; a part may label it blocked (never answered or passed).
        if (STEPS.on(s) && !handed) {
            const r = await STEPS.onReply(s, s.stepCtx, { step: step.name, status: res.status, text: String(res.text == null ? '' : res.text), url: res.url || req.url,
                header: (n) => (typeof res.header === 'function' ? res.header(n) : null) });
            if (r) throw Object.assign(new Error(`${s.label} ${step.name} HTTP ${res.status} challenge page (${r.blocked})`), { status: res.status, blocked: true });
        }
        // `seen`: what the answer was, kept beside the shared `why` (the APK gives the same why) for the log and the answer.
        if (s.statuses.notListed.includes(res.status)) return { ...notListed(step.name === 'request' ? null : `${step.name} HTTP ${res.status}`), seen: `${step.name} HTTP ${res.status}` };
        if (res.status !== 200) throw Object.assign(new Error(`${s.label} ${step.name} HTTP ${res.status}`), { status: res.status });
        const text = String(res.text == null ? '' : res.text);
        const script = s.run.on && step.extract && step.extract.from === 'script';
        // extract.from 'text' or { movie, tv } (wave 1 K3): the trimmed body is the root's `text`.
        const kindOf = step.extract && isObj(step.extract.from) ? step.extract.from[type] : step.extract && step.extract.from;
        const extract = step.extract && isObj(step.extract.from) ? { ...step.extract, from: kindOf } : step.extract;
        const ctx = { source: { ...s.source, extract: extract || { from: 'json' } }, title: s.title, label: s.label, runPattern: s.runPattern };
        // extract.unreadable 'notListed' (wave 1 review fault 4): a JSON answer that does not parse
        // to an object is "not listed" at this step, not a changed answer.
        // 'dropped' (wave 2 F3): a parse drop instead (reason shape, no breaker miss, not cached), as old code that
        // read the body with .json().catch(() => null).
        const unreadable = s.run.on && step.extract && ['notListed', 'dropped'].includes(step.extract.unreadable) && kindOf !== 'text' && !script
            ? step.extract.unreadable : null;
        let root;
        try { root = script ? B.scriptRoot(s, text, step.extract) : kindOf === 'text' ? { text: text.trim() } : await ONE().extract(text, ctx); }
        catch (e) {
            if (unreadable && /answer shape changed$/.test(String(e && e.message))) {
                if (unreadable === 'dropped') return { dropped: { shape: 1 } };
                return notListed(`${step.name} answer unreadable`);
            }
            throw e;
        }
        if (root == null) return { ...notListed(last ? null : `${step.name} has no data`), seen: emptySeen(step, kindOf, type, res.status, text) };
        if (typeof root !== 'object') throw shapeError(s.label);
        // P0b D4: a step part's ask (findTitle api.ask) takes the answer as it is: no choose, no take.
        if (rootOnly) { keepHanded(st, step, req, res); return { root, url: res.url || req.url }; }
        let from = root;
        if (choose) {
            // find.titleSearch: the same-title match picks the item in place of choose.
            const c = choose(root);
            if (c.empty || c.notListed) return c;
            from = c.item;
        } else if (Search().picksEpisode(s, step)) {
            // ids.absoluteEpisode (wave 3): the episode item of this step's list.
            const c = await Search().pickEpisode(s, ids, st, root);
            if (c.notListed) return c;
            from = c.item;
        } else if (step.choose) {
            const list = at(root, step.choose.list);
            if (!Array.isArray(list)) throw shapeError(s.label);
            const want = step.choose.where.map((w) => ({ path: w.path, value: template.fillV2(w.equals, st.lookup, 'raw') }));
            from = list.find((it) => want.every((w) => sameText(str(at(it, w.path)), w.value)));
            if (from === undefined) return notListed(`no match in ${step.name}`);
        }
        for (const [n, p] of Object.entries(step.take || {})) {
            const v = str(at(from, p));
            if (v == null) return notListed(`${step.name} has no ${n}`);
            st.values[n] = v;
        }
        return { root, url: res.url || req.url };
    }

    /** An answer that held no data, named: its step, status, size and the start key it lacked. */
    function emptySeen(step, kindOf, type, status, text) {
        const key = kindOf === 'next-rsc' && step.extract ? pathFor(step.extract.startKey, type) : null;
        return `${step.name} HTTP ${status}, ${text.length} bytes, ${key ? `no "${key}"` : 'no data'}`;
    }

    const ONE_VALUE = /^\{v\.([a-z][a-zA-Z0-9]{0,19})\}$/;
    const leftOut = (v, st) => { const m = typeof v === 'string' && ONE_VALUE.exec(v); return Boolean(m) && st.values[m[1]] === null; };

    // The handed replies of one title: keyed by step and request, kept in the title state only (never across calls).
    const handedKey = (step, req) => JSON.stringify([step.name, req.method, req.url, req.body || null]);
    function keepHanded(st, step, req, res) { if (st.handed) st.handed.set(handedKey(step, req), res); }
    function takeHanded(st, step, req) {
        if (!st.handed) return null;
        const k = handedKey(step, req);
        const res = st.handed.get(k) || null;
        st.handed.delete(k);
        return res;
    }

    const stepsOf = (source) => (Array.isArray(source.requests) ? source.requests
        : [{ name: 'request', method: 'GET', url: source.requestUrls, headers: source.requestHeaders, extract: source.extract }]);
    const chooseProves = (source) => require('./jsonSourceRequestsCheck').chooseProves(source);

    /** Runs steps [from, to), the decode block, then pick: { kind, links, subtitles, proof, ... } or { notListed }. */
    async function findSteps(s, ids, st, steps, { from = 0, root: root0 = null, answerUrl: url0 = null } = {}) {
        let root = root0; let answerUrl = url0;
        for (let i = from; i < steps.length; i++) {
            const r = await stepAt(s, ids, st, steps[i], i === steps.length - 1);
            if (r.notListed) return r;
            if (r.dropped) return { dropped: r.dropped };
            root = r.root; answerUrl = r.url;
        }
        root = await B.decodeRoot(s, ids, st, root);
        // media.noRead (wave 3): the listed links are the rows; no pick, no read.
        if (s.run.blocks.searchKeys && s.run.blocks.searchKeys.noRead) return Search().listedFound(s, st, root, answerUrl);
        const found = await pick(s, ids, st, root, answerUrl);
        // pick.notHereWhen (wave 2 W13): the not-here mark goes up to hosts.walk.
        if (!found || found.notListed) return found && found.notHere ? { ...notListed(found.why), notHere: true } : notListed(found && found.why);
        if (found.dropped) return { dropped: found.dropped };
        if (!['files', 'master'].includes(found.kind) || !Array.isArray(found.links)) throw shapeError(s.label);
        // Spec 2.6: links present but none usable is a changed answer, not "not listed".
        const usable = found.links.filter((l) => l && httpsLink(l.url));
        if (!found.links.length && !(found[ITEM] && STEPS.on(s) && STEPS.seesEmptyAnswer(s.source))) return notListed();
        if (found.links.length && !usable.length) throw shapeError(s.label);
        let proof = found.proof || null;
        if (!proof && chooseProves(s.source)) proof = 'id';
        // A step part's own title match that proves the title (STEPS.provesTitle) counts as the proof.
        if (!proof && st.titleProof) proof = st.titleProof;
        // hosts.followMove: the move is adopted once pick passed on the candidate's page.
        if (st.move && !s.run.moved) { s.run.moved = st.move; s.run.base = st.move.to; if (s.hostBase !== undefined) s.hostBase = st.move.to; }
        // R6-a: the move this source's own rows came through.
        if (st.move && s.ev) s.ev.moved = st.move.to;
        return giveItem({ kind: found.kind, links: usable, subtitles: Array.isArray(found.subtitles) ? found.subtitles : [], proof, answerUrl,
            relays: B.relaysOf(s, root), pageRuntime: st.pageItem !== undefined ? B.pageRuntimeOf(s, st.pageItem) : null }, found);
    }
    const stepAt = (s, ids, st, step, last) => (s.run.blocks.titleSearch && step.name === s.run.blocks.titleSearch.step
        ? (STEPS.on(s) && STEPS.runs(s, 'findTitle') ? partTitleSearch(s, ids, st, step, last) : B.titleSearchStep(s, ids, st, step, last, runStep))
        : runStep(s, ids, st, step, { last }));

    /**
     * P0b D4: findTitle at the titleSearch step. api.ask(step, values) runs one record step with these
     * extra values through the engine's own read (template, headers, find.retry, decode.body, find.cacheMs,
     * onReply) and gives its root, or null when the answer is "not listed"; HTTP errors throw as the
     * engine's own. api.titleDetails() is TMDB's whole details answer. The chosen item feeds the step's
     * take as a search row does; null from every part runs the engine's own titleSearch.
     */
    async function partTitleSearch(s, ids, st, step, last) {
        const steps = stepsOf(s.source);
        let answerUrl = null;
        const api = Object.freeze({
            ask: async (name, values = {}) => {
                // Each answer is handed to the same request of this title's later step (once, never across calls).
                if (!st.handed) st.handed = new Map();
                const named = steps.find((x) => x.name === name);
                if (!named) throw new Error(`${s.label} findTitle: no step ${String(name).slice(0, 40)}`);
                if (!isObj(values) || !Object.keys(values).every((k) => /^[a-z][a-zA-Z0-9]{0,19}$/.test(k))) throw new Error(`${s.label} findTitle: values are { <value name>: value }`);
                const merged = { ...st.values, ...values };
                const sx = { ...st, values: merged, lookup: (n) => (n.startsWith('v.') ? merged[n.slice(2)] : st.lookup(n)) };
                const r = await runStep(s, ids, sx, named, { rootOnly: true });
                if (r.notListed || r.dropped) return null;
                answerUrl = r.url;
                return r.root;
            },
            titleDetails: () => s.d.titleDetails(s.title.type, s.title.tmdbId),
        });
        const r = await STEPS.findTitle(s, s.stepCtx, api);
        if (!r) return B.titleSearchStep(s, ids, st, step, last, runStep);
        if (r.notListed) return notListed(r.notListed);
        Object.assign(st.values, r.values);
        st.searchItem = r.item;
        if (r.proof) st.titleProof = r.proof;
        for (const [n, p] of Object.entries(step.take || {})) {
            const v = str(at(r.item, p));
            if (v == null) return notListed(`${step.name} has no ${n}`);
            st.values[n] = v;
        }
        return { root: r.item, url: answerUrl };
    }

    function fillPath(p, ids, s) {
        if (!p || !p.includes('{')) return p;
        const vals = { tmdb: ids.tmdb, imdb: ids.imdb, season: s.title.season == null ? null : String(s.title.season), episode: s.title.episode == null ? null : String(s.title.episode) };
        return template.fillV2(p, (n) => vals[n], 'path');
    }

    function urlBaseOf(spec, st, answerUrl) {
        if (spec === undefined) return null;
        if (spec === 'answer') return answerUrl && httpsUrl(answerUrl) ? answerUrl : null;
        let u;
        try { u = template.fillV2(spec, st.lookup, 'url'); } catch { return null; }
        return httpsUrl(u) ? u : null;
    }

    /** The engine 2 pick, with the engine 3 pick steps (answerOk, pageProof, thumbs, decode list root) when on. */
    async function pick(s, ids, st, root, answerUrl) {
        const { source, title } = s;
        const type = title.type;
        const p = source.pick || {};
        const fields = source.fields || {};
        // {season} and {episode} in fields paths (wave 1 K4).
        const F = (k) => { const f = pathFor(fields[k], type); return f && f.includes('{') ? fillPath(f, ids, s) : f; };
        B.answerOk(s, root);
        const stepKeys = s.run.blocks.stepKeys || null;
        // pick.notHereWhen, pick.answerHasOne (wave 2 W13).
        if (stepKeys && stepKeys.notHereWhen && K.saysNotHere(root, stepKeys.notHereWhen, at)) return { ...notListed('the answer says not here'), notHere: true };
        if (stepKeys && stepKeys.answerHasOne && !K.hasOne(root, stepKeys.answerHasOne, at)) throw shapeError(s.label);
        let item;
        try { item = at(root, fillPath(pathFor(p.item, type) || '', ids, s)); } catch { return notListed('a path value holds a dot'); }
        // pageProof.idOnPage / episodeOnPage, read on the picked item.
        const page = B.pageProof(s, ids, st, item, answerUrl);
        if (page.notListed) return page;
        const idPath = pathFor(p.titleId, type);
        const want = String(ids[(source.accepts || {}).id] || ids.tmdb);
        let proof = null;
        const compareId = (o) => {
            const id = idPath ? str(at(o, idPath)) : null;
            if (id == null) return null;
            return id === want ? 'id' : `page is for ${id}`;
        };
        if (type === 'tv' && p.episodes) {
            // Spec 2.3: {season} {episode} {tmdb} {imdb} are filled in these paths as in pick.item (review N1).
            let e;
            try { e = Object.fromEntries(Object.entries(p.episodes).map(([k, v]) => [k, fillPath(v, ids, s)])); } catch (err) {
                if (err && err.code === 'PATH_VALUE') return notListed('a path value holds a dot');
                throw err;
            }
            const seasons = at(item, e.seasons);
            if (!item || !Array.isArray(seasons)) return notListed();
            const r = compareId(item);
            if (r && r !== 'id') return notListed(r);
            proof = r;
            const se = seasons.find((x) => P.sameNumber(at(x, e.seasonNumber), title.season));
            const list = se ? at(se, e.list) : null;
            item = Array.isArray(list) ? list.find((x) => P.sameNumber(at(x, e.episodeNumber), title.episode)) : null;
            if (!item || (e.ready && at(item, e.ready) === false)) return notListed();
        } else if (idPath) {
            if (item && typeof item === 'object') {
                const r = compareId(item);
                if (r && r !== 'id') return notListed(r);
                proof = r;
            }
        }
        if (page.proof && !proof) proof = page.proof;
        if (!item || typeof item !== 'object') return notListed();
        const base = urlBaseOf(fields.urlBase, st, answerUrl);
        const subSpec = source.subtitles || {};
        const subtitles = P.subtitlesOf2(at(item, pathFor(subSpec.list, type)), subSpec, urlBaseOf(subSpec.urlBase, st, answerUrl));
        const entryOn = STEPS.on(s);
        const linkOf = (o, parent) => {
            const own = (k) => {
                // fields.url as a list (wave 2 W25): the first non-blank value wins.
                if (k === 'url' && stepKeys && stepKeys.urlPaths) { for (const p of stepKeys.urlPaths) { const v = at(o, p); if (!blank(v)) return v; } return undefined; }
                return F(k) ? at(o, F(k)) : undefined;
            };
            const up = (k) => (parent && fields.parent && pathFor(fields.parent[k], type) ? at(parent, pathFor(fields.parent[k], type)) : undefined);
            const pickV = (k) => { const v = own(k); return blank(v) && parent ? up(k) : v; };
            const l = { raw: own('url'), url: P.resolveLink(own('url'), base), quality: pickV('quality'), language: pickV('language'), codec: pickV('codec'), mode: pickV('mode'),
                kind: fields.kind ? own('kind') : null, label: F('label') ? own('label') : undefined };
            // P0b B2: the entry rides on a symbol key through the engine's copies of the link (parts only).
            if (entryOn) l[ENTRY] = o;
            return l;
        };
        if (source.output === 'master') {
            let links;
            if (fields.list !== undefined) {
                const list = at(B.listRoot(s, root, item, F('list')), F('list'));
                if (list != null && !Array.isArray(list)) throw shapeError(s.label);
                links = (list || []).filter((t) => t && typeof t === 'object').map((t) => B.withThumbs(s, linkOf(t, null), t));
            } else if (stepKeys && stepKeys.entries) {
                // fields.entries (wave 2 W1): each object under a key is a link; the key is a field.
                const ents = K.entriesOf(stepKeys.entries.at ? at(item, stepKeys.entries.at) : item, stepKeys.entries.keyAs);
                // noneIs 'dropped' (wave 2 C5, F3): a root that is no keyed object (an array) is a parse drop too.
                if (!ents && stepKeys.entries.noneIs === 'dropped') return { kind: 'master', links: [], dropped: { shape: 1 }, subtitles, proof };
                if (!ents) throw shapeError(s.label);
                // fields.entries.noneIs 'dropped' (wave 2 C5): an answer with no entry is a parse drop
                // (reason shape, no breaker miss, not cached), not "not listed".
                if (!ents.length && stepKeys.entries.noneIs === 'dropped') return { kind: 'master', links: [], dropped: { shape: 1 }, subtitles, proof };
                links = ents.map((t) => B.withThumbs(s, linkOf(t, null), t));
            } else {
                links = [linkOf(item, null)];
            }
            links = await B.decodeLinks(s, ids, st, links, base);
            const drops = await dropWhen(s, st, links);
            links = drops.links;
            // fields.kind for masters (wave 2 W25): a blank kind counts as wanted.
            // P0b B7: a kind a step part makes rows of itself (keepsKinds) also passes, and its link keeps the kind.
            const partKinds = stepKeys && stepKeys.kind && STEPS.on(s) ? STEPS.keptKinds(s.source) : [];
            const partKind = (l) => !blank(l.kind) && partKinds.includes(String(l.kind).toLowerCase());
            if (stepKeys && stepKeys.kind) links = links.filter((l) => blank(l.kind) || String(l.kind).toLowerCase() === stepKeys.kind.want || partKind(l));
            // languages.statedText, aliases, oneClaimWins (wave 2 W15, W14).
            // statedRaw: the answer's own word, kept for the row text (fields.rowText words.stated) when the rule reads it as no language.
            if (stepKeys && stepKeys.statedText) links = links.map((l) => ({ ...l, statedRaw: l.language == null ? null : l.language, language: K.statedName(l.language, stepKeys) }));
            if (stepKeys && stepKeys.oneClaimWins) links = K.oneClaimWins(links, stepKeys.oneClaimWins, (m) => console.log(`${s.tag} ${m}`));
            // fields.alsoLink (wave 2 W24): one more master after the list, never relayed.
            let also = null;
            if (stepKeys && stepKeys.alsoLink) {
                const a = stepKeys.alsoLink;
                const urls = [a.url, a.fallback].filter(Boolean).map((p) => at(item, p)).filter((v) => typeof v === 'string' && /^https:\/\//i.test(v.trim())).map((v) => v.trim());
                if (urls.length) {
                    also = { url: urls[0], fallback: urls[1] || null, language: null, label: a.label || null, codec: a.codec ? str(at(item, a.codec)) : null, also: true,
                        subtitles: a.subtitles ? P.subtitlesOf2(at(item, a.subtitles), { ...subSpec, idPrefix: `${subSpec.idPrefix || 'sub'}-also` }, base) : [] };
                }
            }
            const present = links.filter((l) => !blank(l.raw));
            if (!present.length && !also && drops.count) return { kind: 'master', links: [], dropped: drops.reasons, subtitles, proof };
            // Spec 4: at most MASTERS_MAX (fields.mastersMax, wave 2 W20); Telugu first, then one per language, as for files.
            const ok = P.keepFiles(present.filter((l) => l.url).filter((l, i, a) => a.findIndex((x) => x.url === l.url) === i),
                (stepKeys && stepKeys.mastersMax) || P.MASTERS_MAX, (m) => console.log(`${s.tag} ${m}`), 'masters');
            // A part that sees empty answers (seesEmptyAnswer) decides what an answer with no link means.
            if (!present.length && !also) return entryOn && STEPS.seesEmptyAnswer(source) ? { kind: 'master', links: [], subtitles, proof, [ITEM]: item } : notListed();
            if (!ok.length && !also) throw shapeError(s.label);
            const out = ok.map((l) => giveEntry({ url: l.url, language: str(l.language), label: str(l.label), ...(l.thumbs ? { thumbs: l.thumbs } : {}),
                ...(typeof l.statedRaw === 'string' ? { statedRaw: l.statedRaw } : {}),
                ...(stepKeys && l.codec != null ? { codec: str(l.codec) } : {}), ...(partKinds.length && partKind(l) ? { kind: String(l.kind).toLowerCase() } : {}) }, l));
            if (also && !out.some((l) => l.url === also.url)) out.push(also);
            return { kind: 'master', links: out, subtitles, proof, ...(entryOn ? { [ITEM]: item } : {}) };
        }
        const list = at(item, F('list'));
        if (list != null && !Array.isArray(list)) throw shapeError(s.label);
        const entries = [];
        for (const t of list || []) {
            if (!t || typeof t !== 'object') continue;
            if (fields.each !== undefined) {
                const inner = at(t, pathFor(fields.each, type));
                if (inner == null) continue;
                if (!Array.isArray(inner)) throw shapeError(s.label);
                for (const x of inner) if (x && typeof x === 'object') entries.push(linkOf(x, t));
            } else entries.push(linkOf(t, null));
        }
        // Same rule as engine 1 (86b1840): items there but none usable (no https
        // link of the wanted kind) is a changed answer; none at all is not listed.
        const kindWanted = String(source.fileKind || 'mp4').toLowerCase();
        const fd = await dropWhen(s, st, entries);
        if (!fd.links.length && fd.count) return { kind: 'files', links: [], dropped: fd.reasons, subtitles, proof };
        const anyItem = fd.links.length > 0;
        const links = fd.links.filter((t) => t.url && String(t.kind || kindWanted).toLowerCase() === kindWanted)
            .filter((t, i, a) => a.findIndex((x) => x.url === t.url) === i)
            .map((t) => giveEntry({ url: t.url, quality: P.QUALITY_WORD.test(String(str(t.quality) || '')) ? `${String(t.quality)}p` : t.quality,
                language: t.language, codec: t.codec, mode: t.mode, kind: t.kind }, t));
        if (!links.length) { if (anyItem) throw shapeError(s.label); return notListed(); }
        return { kind: 'files', links: P.keepFiles(links, P.FILES_MAX, (m) => console.log(`${s.tag} ${m}`)), subtitles, proof, ...(entryOn ? { [ITEM]: item } : {}) };
    }

    /** True when `id` is one whole path segment (percent-decoded) or one whole query value of `url`. */
    function addressHolds(url, id) {
        let u;
        try { u = new URL(url); } catch { return false; }
        const seg = (x) => { try { return decodeURIComponent(x); } catch { return x; } };
        return u.pathname.split('/').some((x) => seg(x) === id) || [...u.searchParams.values()].some((v) => v === id);
    }

    /** Every link was dropped (pick.dropWhen): [] with one drop account for the title. */
    function droppedAll(s, droppedBy) {
        const acct = createDropAccount(s.rec.id, { tmdbId: s.title.tmdbId });
        for (const { stage, reasons } of droppedBy) {
            const n = Object.values(reasons).reduce((a, b) => a + b, 0);
            acct.found(n, stage || undefined);
            for (const [why, k] of Object.entries(reasons)) acct.drop(why, stage || undefined, k);
        }
        const summary = acct.summary([]);
        return attach([], opts.trial ? summary : recordDrops(summary));
    }

    /**
     * pick.dropWhen (wave 1 K5): each picked link, in entry order; the first entry
     * that applies decides. skip: the link is absent. drop: removed and counted
     * by reason. path and query apply only to a value that is a URL.
     */
    async function dropWhen(s, st, links) {
        const list = s.run.blocks.dropWhen;
        const reasons = {};
        let count = 0;
        if (!list) return { links, reasons, count };
        const ask = s.run.blocks.sources && s.run.blocks.sources.askEach;
        const word = ask ? st.values[ask.as] : undefined;
        const kept = [];
        for (const l of links) {
            const raw = typeof l.raw === 'string' ? l.raw : null;
            let then = null;
            for (const e of raw == null ? [] : list) {
                if (e.onlyFor && !e.onlyFor.includes(word)) continue;
                let part = raw;
                if (e.in !== 'link') {
                    let u;
                    try { u = new URL(raw); } catch { continue; }
                    part = e.in === 'path' ? u.pathname : u.search;
                }
                const hit = await s.testPattern(e.match, part);
                if (hit === (e.when !== 'notMatches')) { then = e; break; }
            }
            if (!then) { kept.push(l); continue; }
            if (then.then === 'drop') { reasons[then.reason] = (reasons[then.reason] || 0) + 1; count++; }
        }
        return { links: kept, reasons, count };
    }

    /** finish.subtitles (wave 2 W8): { key, answer } where answer never rejects (a failure is no subtitles). */
    // A part's askSubtitles: one subtitle request per title and host, shared by the sources that answer there.
    // It runs on the title's signal (the caller passes a title-scoped state), never on one source's cancel.
    const subsOnceBook = new WeakMap();
    function subtitlesOnce(s, st, ask) {
        if (!subsOnceBook.has(s.title)) subsOnceBook.set(s.title, new Map());
        const byHost = subsOnceBook.get(s.title);
        const host = String(st.lookup('base') || '');
        if (!byHost.has(host)) byHost.set(host, ask());
        return byHost.get(host);
    }

    function subtitlesEarly(s, ids, st) {
        const spec = s.source.subtitles;
        const t = s.title;
        const key = `${s.rec.id}:${t.type}:${t.tmdbId}:${t.season || ''}:${t.episode || ''}`;
        const answer = Promise.resolve().then(async () => {
            const r = await runStep(s, ids, st, { name: 'subtitles', ...spec.request }, { last: true, retry: false });
            if (r.notListed) throw new Error(r.why || 'not listed');
            const list = spec.rootList ? r.root : at(r.root, pathFor(spec.list, t.type));
            return P.subtitlesOf2(list, spec, urlBaseOf(spec.urlBase, st, r.url));
        }).catch((e) => { console.log(`${s.tag} subtitles failed: ${clean(s, String(e && e.message)).slice(0, 80)}`); return []; });
        return { key, answer };
    }

    // waitMs: a part's askSubtitles { late: true } gives 0: the rows do not wait; with keepLate the list joins late.
    async function subtitlesFinish(s, spec, early, rows, waitMs = spec.waitMs) {
        const t = s.title;
        let got;
        if (spec.keepLate) {
            got = await s.d.subtitlesWithin({ provider: s.rec.id, tmdbId: t.tmdbId, title: { type: t.type, tmdbId: t.tmdbId, season: t.season, episode: t.episode },
                key: early.key, answer: early.answer, waitMs, rows });
        } else {
            got = await Promise.race([early.answer, new Promise((ok) => setTimeout(() => ok(null), waitMs))]);
        }
        if (got === null) { console.log(`${s.tag} ${s.desc} subtitles: not answered within ${waitMs} ms`); return; }
        if (!got || !got.length) return;
        for (const r of rows) r.subtitles = [...(r.subtitles || []), ...got.filter((x) => !(r.subtitles || []).some((y) => y.url === x.url)).map((x) => ({ ...x }))];
    }

    return { runStep, findSteps, urlBaseOf, titleState, stepsOf, stepAt, addressHolds, droppedAll, subtitlesOnce, subtitlesEarly, subtitlesFinish };
};
