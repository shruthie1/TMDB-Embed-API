'use strict';
// linked: a site's embed page lists other services; each is resolved by that
// service's own code (lib/mmhub/linkedResolver.js), docs/provider-architecture.md
// section 3. Moved from two provider files.
// Everything that belongs to one site comes from the record: `source` (server only, never served to apps)
// and `config` (also served in /api/resolve-config):
//
//   base                    the embed site's address ({base} in directUrls)
//   directUrls {movie, tv}  templates (providers/types/template.js)
//   linkFinderServer        the server name on the catalogue page (regex, any case)
//   cataloguePage           which catalogue page lists the servers
//                           (lib/media/cataloguePage.js NAMES; required)
//   keyParam                when a template uses {key}: the query field of the page's
//                           server link that holds it. Learned once from the page, kept
//                           in memory only, learned again after the direct link fails.
//                           Never stored in a file.
//   listedPattern           optional regex (placeholders allowed) the embed page matches
//                           only when the site lists the title. Without a match and with
//                           no row, the answer is "not in its catalogue", not a failure.
//   budgetMs                optional, default 16000
//
// The catalogue page (lib/media/cataloguePage.js) is read only to learn a
// key, or after the direct link failed: to find a moved address, or to hear
// that the title is not listed. A child service's failure keeps that child's
// id in failedProvider, so its fault is not charged to this provider.

const template = require('./template');
const contract = require('../../lib/providers/contract');
const { cataloguePage } = require('../../lib/media/cataloguePage');

const ENGINE_DEFAULTS = Object.freeze({ budgetMs: 16000, stepTimeoutMs: 8000 });
// What the page taught ({ base, key }) lives in each create(): an admin test
// builds its own resolver, so it can never change what a live one fetches
// (review 2026-12-26, finding 2). _reset() forgets every resolver's memory.
let generation = 0;
const notListed = (extra = {}) => Object.assign([], { notListed: true }, extra);

/** Pure: the id of the first child service named in a linked error text, or null. */
function childFailure(text, selfId = null) {
    const records = require('../../lib/providers/records');
    for (const m of String(text || '').matchAll(/(?:^|[\s(,:])([a-z0-9]{2,30})(?=:|-partial\b)/g)) {
        if (m[1] !== selfId && records.get(m[1])) return m[1];
    }
    return null;
}

// The parent's own faults in a linked error text (lib/mmhub/linkedResolver.js):
// its embed page or a sub-page answered badly, its directory, the walk ran
// out, or the catalogue page (its link finder) was unreachable.
const OWN_FAULT = /(?:^|[\s(,])(?:linked-http-\d+|linked-page|directory-partial|discovery-incomplete|runtime-mismatch)(?=[,)]|$)|catalog lookup unavailable/;

/** Pure: true when a linked error text names a fault of the parent itself. */
function ownFault(text) { return OWN_FAULT.test(String(text || '')); }

/**
 * A contract result with the failing child named, only when a child is the
 * whole cause. A parent fault beside it keeps the failure on the parent.
 */
function withFailedProvider(r, selfId) {
    if (!r || r.failedProvider || !['partial', 'broken', 'blocked', 'throttled'].includes(r.status)) return r;
    if (ownFault(r.reason)) return r;
    const child = childFailure(r.reason, selfId);
    if (child) r.failedProvider = child;
    return r;
}

/** Pure: origin and key of a server link, or null when it is not https. */
function linkFacts(url, keyParam) {
    let u;
    try { u = new URL(url); } catch { return null; }
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    return { base: u.origin, key: keyParam ? u.searchParams.get(keyParam) || null : null };
}

const defaultDeps = (page) => ({
    read: page.finder._deps.read,
    resolveLinked: (...a) => require('../../lib/mmhub/linkedResolver').resolveLinked(...a),
    imdbOf: (type, id) => require('../../utils/tmdb').resolveImdbId(type, id),
    fetchPage: (url, options) => require('../../lib/mmhub/publishedSources').fetchPublic(url, options),
});

/** The resolver for one record. `opts.deps` is read on each call. */
function create(record, opts = {}) {
    const shipped = { ...(record.config || {}), ...(record.source || {}) };
    template.check(shipped.directUrls, `${record.id}.directUrls`);
    if (!shipped.directUrls || !shipped.directUrls.movie) throw new Error(`${record.id}: linked needs config.directUrls.movie`);
    if (!shipped.linkFinderServer) throw new Error(`${record.id}: linked needs config.linkFinderServer`);
    let page;
    try { page = cataloguePage(shipped.cataloguePage); } catch (e) { throw new Error(`${record.id}: ${e.message}`); }
    if (shipped.listedPattern) template.placeholders(shipped.listedPattern);
    const usesKey = Object.values(shipped.directUrls).some((t) => template.placeholders(t).includes('key'));
    if (usesKey && !shipped.keyParam) throw new Error(`${record.id}: a {key} template needs config.keyParam`);
    const id = record.id;
    const defaults = { ...ENGINE_DEFAULTS, ...shipped };
    const deps = () => ({ ...defaultDeps(page), ...(opts.deps || {}) });
    // `opts.current()`: the live record, read on each call (label, limits).
    const current = () => (typeof opts.current === 'function' && opts.current()) || record;
    // This resolver's own memory of the page's link.
    let memory = null;
    let memoryAt = generation;
    const learnedNow = () => { if (memoryAt !== generation) { memory = null; memoryAt = generation; } return memory; };
    // `opts.sandbox`: a custom provider; its patterns run in the pattern worker.
    const sandbox = opts.sandbox ? require('../../lib/providers/patternSandbox') : null;
    // The pattern queue key: one per provider, an admin test apart from live calls.
    const patternKey = { key: opts.trial ? `${record.id}:trial` : record.id };
    const pick = sandbox ? (names, pattern) => sandbox.call('fns', 'pickIndex', [names.map((n) => sandbox.cut(n, sandbox.VALUE_MAX)), pattern, 'i'], patternKey) : undefined;

    /** The older form: an array with marks, or a throw. */
    async function resolveTitle(tmdbId, mediaType = 'movie', season = null, episode = null) {
        if (mediaType !== 'movie' && !(season && episode)) return notListed();
        const d = deps();
        const rec = current();
        const label = rec.label || id;
        const config = require('../../lib/media/runConfig').recordConfig(id, rec, defaults);
        const signal = AbortSignal.timeout(config.budgetMs);
        const ctx = { tmdbId: String(tmdbId), type: mediaType === 'movie' ? 'movie' : 'tv', season, episode };
        const title = { tmdbId: ctx.tmdbId, type: ctx.type, season, episode };
        const templates = config.directUrls || shipped.directUrls;
        const tpl = ctx.type === 'tv' ? templates.tv : templates.movie;
        const needsImdb = Object.values(templates).some((t) => template.placeholders(t).includes('imdb'));
        let facts = { base: config.base, key: null, ...(learnedNow() || {}) };
        let pageUsed = false;

        const remember = (url) => {
            const f = linkFacts(url, config.keyParam);
            if (!f) return false;
            const next = { base: f.base, key: f.key || facts.key };
            const changed = next.base !== facts.base || next.key !== facts.key;
            facts = next;
            learnedNow();
            memory = next;
            return changed;
        };
        const ask = async () => { pageUsed = true; return page.finder.server(title, config.linkFinderServer, { signal, read: d.read, ...(pick ? { pick } : {}) }); };
        const unlistedAnswer = (found) => {
            // Prod 2026-12-19: 7 runs said only "returned 0 streams". Name the empty.
            const why = found.status === 'no_server' || found.path ? `${page.label} page ${found.path} has no ${label} server` : `${page.label} catalogue has no page for the title`;
            console.warn(`[${id}] ${ctx.tmdbId} not listed: ${why}`);
            return notListed();
        };
        // The site's reason (e.g. "HTTP 301 moved to <host>") reaches the admin page.
        const unavailable = (found) => new Error(`${label}: catalog lookup unavailable${found.reason ? `: ${found.reason}` : ''}`);

        let start = null;
        if (template.placeholders(tpl).includes('key') && !facts.key) {
            const found = await ask();
            if (found.status === 'unavailable') throw unavailable(found);
            if (found.status !== 'listed') return unlistedAnswer(found);
            remember(found.server.url);
            start = found.server.url;
        }
        if (needsImdb) ctx.imdbId = await d.imdbOf(ctx.type, ctx.tmdbId);
        if (!start) {
            try { start = template.fill(tpl, { base: facts.base, tmdb: ctx.tmdbId, imdb: ctx.imdbId, season, episode, key: facts.key }); }
            catch (e) { if (e.code !== 'TEMPLATE_VALUE') throw e; }
        }
        if (!start) {
            // A value the link needs is missing (no IMDb id): the page's own link.
            const found = await ask();
            if (found.status === 'unavailable') throw unavailable(found);
            if (found.status !== 'listed') return unlistedAnswer(found);
            remember(found.server.url);
            start = found.server.url;
        }

        async function run(url) {
            let seedText = null;
            let unlisted = false;
            if (config.listedPattern) {
                try {
                    const UA = require('../../lib/mmhub/linkedResolver').UA;
                    const r = await d.fetchPage(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(config.stepTimeoutMs)]), headers: { 'User-Agent': UA, Referer: new URL(url).origin + '/' } });
                    if (r && r.status === 200) {
                        seedText = String(r.text || '');
                        const src = template.fillPattern(config.listedPattern, { base: facts.base, tmdb: ctx.tmdbId, imdb: ctx.imdbId || 'none', season: season || 0, episode: episode || 0, key: facts.key || 'none' });
                        unlisted = sandbox ? !(await sandbox.call('fns', 'test', [src, '', sandbox.cut(seedText)], patternKey)) : !new RegExp(src).test(seedText);
                    }
                } catch (error) {
                    if (signal.aborted) throw error;
                    return { error };
                }
            }
            try {
                const value = await d.resolveLinked(url, ctx, { provider: id, display: label, pageLabel: page.label, signal, ...(seedText != null ? { seedText } : {}),
                    ...(shipped.handTo ? { children: shipped.handTo } : {}), ...(shipped.directoryOf ? { directoryOf: shipped.directoryOf } : {}),
                    ...(shipped.directoryPlayer ? { directoryPlayer: shipped.directoryPlayer } : {}) });
                return { value, unlisted };
            } catch (error) { return { error, unlisted }; }
        }
        const answered = (o) => o.value && (o.value.length || o.value.notListed);
        const final = (o) => { if (o.error) throw o.error; return o.value; };
        // Our own budget, a viewer cancel or a rate limit ends the run: no page lookup.
        const stop = (o) => signal.aborted || (o.error && (o.error.status === 429 || o.error.throttleScope));

        let out = await run(start);
        if (answered(out) || stop(out)) return final(out);
        if (out.unlisted) {
            console.log(`[${id}] ${ctx.tmdbId} not listed: the embed page lists no title-specific server`);
            return notListed();
        }
        if (pageUsed) return final(out);
        let found;
        try { found = await ask(); } catch (e) { if (signal.aborted) return final(out); found = { status: 'unavailable', reason: e.message }; }
        if (found.status === 'not_listed' || found.status === 'no_server') return unlistedAnswer(found);
        if (found.status === 'listed' && remember(found.server.url)) {
            console.log(`[${id}] direct link failed; the page gave a new ${config.keyParam && facts.key ? 'link' : 'address'} ${facts.base}`);
            out = await run(found.server.url);
        }
        return final(out);
    }

    const resolve = async (ctx) => withFailedProvider(await contract.fromLegacy(resolveTitle)(ctx), id);
    return { resolve, resolveTitle };
}

module.exports = { create, childFailure, ownFault, withFailedProvider, linkFacts, ENGINE_DEFAULTS, _reset() { generation++; } };
