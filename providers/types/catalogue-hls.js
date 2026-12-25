'use strict';
// catalogue-hls: a public catalogue keyed on the TMDB id gives the HLS master
// url; the master names the audio languages (docs/provider-architecture.md,
// section 3). Moved from providers/vidout.js, the first user. Everything that
// belongs to one site comes from the record: `source` (server only, never served to apps)
// and `config` (also served in /api/resolve-config):
//
//   catalogue               the catalogue root; {base} in entryUrls means this value
//   base                    the player site; {base} in masterHeaders means this value
//   entryUrls {movie, tv}   templates (providers/types/template.js)
//   tvEntry                 'episode-map': the tv file is JSON {"<episode>": url}
//   masterHeaders           headers for the master and its playlists (User-Agent is always sent).
//                           An Origin header is cut to the URL origin.
//   rejectLinkPatterns      a catalogue value matching any of these is not a direct master
//   primaryFolder, extraFolders
//                           sibling folders of the catalogue root tried in order when the
//                           primary folder has no usable link; their rows carry only the UA
//   extraPolicyPattern      an extra-folder link we must not use (drop reason `policy`)
//   extraNeedsPattern       an extra-folder link's path must match this (else `unsupported-kind`)
//
// A catalogue 404 is the upstream saying "no such title": not a failure.

const tagged = require('../../lib/media/taggedHlsRow');
const template = require('./template');
const sandbox = require('../../lib/providers/patternSandbox');
const { fromArray, failure } = require('../../lib/providers/contract');
const { createDropAccount, attach, record: recordDrops } = require('../../lib/selfheal/dropAccount');

const ENGINE_DEFAULTS = Object.freeze({ budgetMs: 12000, stepTimeoutMs: 6000 });

function safeRe(src) { try { return new RegExp(src, 'i'); } catch { return null; } }

/** Pure: the catalogue address for a title. */
function catalogueUrl(entryUrls, tmdbId, type, season = null, catalogue) {
    const t = type === 'tv' ? entryUrls.tv : entryUrls.movie;
    return template.fill(t, { base: catalogue, tmdb: tmdbId, season });
}

/** Pure: the catalogue value if it is a direct master url, else null. */
function usableLink(value, rejectPatterns = []) {
    const link = String(value || '').trim();
    if (!/^https?:\/\/\S+$/.test(link)) return null;
    for (const src of rejectPatterns) {
        // '#' is a plain character test; the others are path shapes (case-insensitive, as before).
        if (src === '#' ? link.includes('#') : (safeRe(src) || { test: () => false }).test(link)) return null;
    }
    return link;
}

/** Pure: the catalogue folder next to the primary one, or null when the root is not .../<primary>. */
function folderBase(catalogue, folder, primary = 'hls') {
    const re = new RegExp(`\\/${primary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\/?$`);
    return re.test(catalogue) ? catalogue.replace(re, `/${folder}`) : null;
}

/**
 * Pure: why an extra folder's link is not used (a drop reason), or null when
 * it is a playable HLS master. policy pattern -> policy, path not matching the
 * needs pattern -> unsupported-kind, an embed/iframe link -> shape.
 */
function extraDropReason(value, rules = {}) {
    const link = usableLink(value, rules.rejectLinkPatterns || []);
    if (!link) return 'shape';
    let u;
    try { u = new URL(link); } catch { return 'shape'; }
    if (rules.extraPolicyPattern && safeRe(rules.extraPolicyPattern) && safeRe(rules.extraPolicyPattern).test(u.search)) return 'policy';
    if (rules.extraNeedsPattern && safeRe(rules.extraNeedsPattern) && !safeRe(rules.extraNeedsPattern).test(u.pathname)) return 'unsupported-kind';
    return null;
}

function entryOf(text, type, episodeNum, tvEntry = 'episode-map') {
    if (type !== 'tv') return text;
    if (tvEntry !== 'episode-map') return null;
    let map = null;
    try { map = JSON.parse(text); } catch { map = null; }
    return map && typeof map === 'object' ? map[String(episodeNum)] : null;
}

/** Pure: the master and playlist headers. */
function masterHeaders(config) {
    const out = { 'User-Agent': config.userAgent };
    for (const [name, value] of Object.entries(config.masterHeaders || {})) {
        if (/[\r\n]/.test(String(value)) || /[\r\n]/.test(name)) continue;
        let v = template.fill(String(value), { base: config.base });
        if (/^origin$/i.test(name)) { try { v = new URL(v).origin; } catch { continue; } }
        out[name] = v;
    }
    return Object.freeze(out);
}

function rowFromMaster(record, masterText, masterUrl, headers) {
    return tagged.rowFromMaster(masterText, masterUrl, { provider: record.id, display: record.label, headers });
}

const defaultDeps = (stepTimeoutMs) => ({
    fetchText: (url, headers, timeoutMs = stepTimeoutMs) => tagged.fetchText(url, headers, timeoutMs),
    runtimeMinutes: (tmdbId) => require('../../lib/selfheal/proof').runtimeMinutes(tmdbId),
});

/** The resolver for one record. `opts.deps` and `opts.limits` are read on each call. */
function create(record, opts = {}) {
    const shipped = { ...(record.config || {}), ...(record.source || {}) };
    template.check(shipped.entryUrls, `${record.id}.entryUrls`);
    if (!shipped.entryUrls || !shipped.entryUrls.movie) throw new Error(`${record.id}: catalogue-hls needs config.entryUrls.movie`);
    for (const v of Object.values(shipped.masterHeaders || {})) if (String(v).includes('{')) template.placeholders(String(v));
    const tag = `[${record.id}]`;
    const defaults = { enabled: true, ...ENGINE_DEFAULTS, ...shipped };
    const deps = () => opts.deps || defaultDeps(defaults.stepTimeoutMs);
    const notListed = () => Object.assign([], { notListed: true });
    // `opts.current()`: the live record, read on each call (label, checks, limits).
    const current = () => (typeof opts.current === 'function' && opts.current()) || record;
    // `opts.sandbox`: a custom provider; its patterns run in the pattern worker.
    // The pattern queue key: one per provider, an admin test apart from live calls.
    const patternKey = { key: opts.trial ? `${record.id}:trial` : record.id };
    const run = (fn, args) => (opts.sandbox
        ? sandbox.call('catalogue-hls', fn, [args[0] == null ? args[0] : sandbox.cut(args[0], sandbox.VALUE_MAX), ...args.slice(1)], patternKey)
        : PURE[fn](...args));
    // `opts.trial`: an admin test; the drop account is logged, not stored.
    const keepDrops = (summary) => (opts.trial ? summary : recordDrops(summary));

    // Runtime gate for films: 'mismatch' drops the row (wrong cut).
    async function runtimeVerdict(tmdbId, masterText, masterUrl, get) {
        const runtime = await deps().runtimeMinutes(tmdbId).catch(() => null);
        const rc = await tagged.runtimeCheck(masterText, masterUrl, runtime, get);
        const mins = rc.seconds ? Math.round(rc.seconds / 60) : '-';
        return { verdict: rc.verdict, note: `${mins}m vs ${runtime || '-'}m` };
    }
    const runtimeOn = (type) => type === 'movie' && !(current().checks && current().checks.runtime === false);

    // The primary folder has no usable link: try the extra folders in order. The
    // catalogue reads run in parallel. A failed read or a dead master is kept: if
    // no folder gives a row, any failure makes this an outage (throw), never
    // "not listed". A link that is there but we cannot play is a drop
    // (lib/selfheal/dropAccount.js): no row ends as dropped-all, not notListed.
    // notListed only when no folder has a value for the title.
    async function fromExtraFolders({ tmdbId, type, seasonNum, episodeNum, config, left, t0 }) {
        const d = deps();
        const ua = { 'User-Agent': config.userAgent };
        const headers = Object.freeze({ 'User-Agent': config.userAgent });
        const folders = (config.extraFolders || []).map((f) => ({ folder: f, base: folderBase(config.catalogue, f, config.primaryFolder) })).filter((f) => f.base);
        const reads = await Promise.allSettled(folders.map(({ base }) => d.fetchText(catalogueUrl(config.entryUrls, tmdbId, type, seasonNum, base), ua, left())));
        const failures = [];
        const label = `${type} ${tmdbId}${type === 'tv' ? ` S${seasonNum}E${episodeNum}` : ''}`;
        const acct = createDropAccount(record.id, { tmdbId });
        const finish = (rows) => attach(rows, keepDrops(acct.summary(rows)));
        for (let i = 0; i < folders.length; i++) {
            const { folder } = folders[i];
            const r = reads[i];
            if (r.status === 'rejected') { failures.push(`${folder} catalogue ${r.reason && r.reason.message}`); continue; }
            const cat = r.value;
            if (cat.status === 404) continue;
            if (!(cat.status >= 200 && cat.status < 300)) { failures.push(`${folder} catalogue HTTP ${cat.status}`); continue; }
            const value = entryOf(cat.text, type, episodeNum, config.tvEntry);
            if (!String(value || '').trim()) continue;
            acct.found(1, folder);
            const why = await run('extraDropReason', [value, config]);
            if (why) {
                console.log(`${tag} ${folder} link not playable for ${label} (${why}) - dropped`);
                acct.drop(why, folder);
                continue;
            }
            const masterUrl = await run('usableLink', [value, config.rejectLinkPatterns]);
            let master;
            try { master = await d.fetchText(masterUrl, headers, left()); } catch (e) { failures.push(`${folder} master ${e.message}`); acct.drop('network', folder); continue; }
            if (!(master.status >= 200 && master.status < 300)) { failures.push(`${folder} master HTTP ${master.status}`); acct.drop('master-http', folder); continue; }
            const row = rowFromMaster(current(), master.text, masterUrl, headers);
            if (!row) { failures.push(`${folder} master without variants`); acct.drop('no-variants', folder); continue; }
            if (runtimeOn(type)) {
                const rv = await runtimeVerdict(tmdbId, master.text, masterUrl, (u) => d.fetchText(u, headers, left()));
                if (rv.verdict === 'mismatch') { console.log(`${tag} ${folder} runtime mismatch ${tmdbId}: ${rv.note} - dropped`); acct.drop('policy', folder); continue; }
            }
            acct.keep(row, folder);
            console.log(`${tag} ok ${tmdbId} via ${folder} in ${Date.now() - t0}ms rows=1 langs=[${row.languages.join(',')}] ${row.quality}`);
            return finish([row]);
        }
        if (failures.length) {
            finish([]);
            throw new Error(`${record.id}: no ${config.primaryFolder || 'primary'}/ link and extra sources failed for ${label}: ${failures.join('; ')}`);
        }
        if (acct.summary([]).found > 0) return finish([]);
        console.log(`${tag} not-in-catalogue ${label} (${[config.primaryFolder || 'primary', ...folders.map((f) => f.folder)].join(', ')})`);
        return notListed();
    }

    /** The older form: an array with marks, or a throw. Same answers as providers/vidout.js gave. */
    async function legacy(tmdbId, mediaType = 'movie', seasonNum = null, episodeNum = null) {
        const d = deps();
        const type = mediaType === 'tv' ? 'tv' : 'movie';
        if (type === 'tv' && !(seasonNum && episodeNum)) {
            console.log(`${tag} tv ${tmdbId} without season/episode - no rows (never guess S1E1)`);
            return [];
        }
        const lim = require('../../lib/providers/records').runLimits(current());
        const config = require('../../lib/mmhub/extractorConfig').current(record.id, { ...defaults, ...lim }, { ...(opts.limits || {}), ...lim });
        if (!config.enabled) return notListed();
        const headers = masterHeaders(config);
        const t0 = Date.now();
        const deadline = t0 + config.budgetMs;
        const left = () => require('../../lib/mmhub/extractorConfig').remaining(deadline, config.stepTimeoutMs);
        const primary = config.primaryFolder || 'primary';
        const extras = (config.extraFolders || []).join(', ');
        const cat = await d.fetchText(catalogueUrl(config.entryUrls, tmdbId, type, seasonNum, config.catalogue), { 'User-Agent': config.userAgent }, left());
        if (cat.status === 404) {
            console.log(`${tag} not-in-catalogue ${primary}/ ${type} ${tmdbId} - trying ${extras}`);
            return fromExtraFolders({ tmdbId, type, seasonNum, episodeNum, config, left, t0 });
        }
        if (!(cat.status >= 200 && cat.status < 300)) throw new Error(`${record.id}: catalogue HTTP ${cat.status} for ${tmdbId}`);
        const value = entryOf(cat.text, type, episodeNum, config.tvEntry);
        const masterUrl = await run('usableLink', [value, config.rejectLinkPatterns]);
        if (!masterUrl) {
            console.log(`${tag} no direct master in ${primary}/ for ${type} ${tmdbId}${type === 'tv' ? ` S${seasonNum}E${episodeNum}` : ''} - trying ${extras}`);
            return fromExtraFolders({ tmdbId, type, seasonNum, episodeNum, config, left, t0 });
        }
        const master = await d.fetchText(masterUrl, headers, left());
        if (!(master.status >= 200 && master.status < 300)) throw new Error(`${record.id}: master HTTP ${master.status} for ${tmdbId}`);
        const row = rowFromMaster(current(), master.text, masterUrl, headers);
        if (!row) throw new Error(`${record.id}: master without variants for ${tmdbId}`);
        if (runtimeOn(type)) {
            const rv = await runtimeVerdict(tmdbId, master.text, masterUrl, (u) => d.fetchText(u, headers, left()));
            if (rv.verdict === 'mismatch') {
                console.log(`${tag} runtime mismatch ${tmdbId}: ${rv.note} - row dropped`);
                return notListed();
            }
            console.log(`${tag} runtime ${rv.verdict} ${tmdbId}: ${rv.note}`);
        }
        console.log(`${tag} ok ${tmdbId} in ${Date.now() - t0}ms rows=1 langs=[${row.languages.join(',')}] ${row.quality}`);
        return [row];
    }

    /** resolve(ctx) per lib/providers/contract.js. */
    async function resolve(ctx) {
        const { type, tmdbId, season, episode } = ctx.title;
        try { return fromArray(await legacy(tmdbId, type, season || null, episode || null)); } catch (e) { return failure(e); }
    }

    return { resolve, legacy };
}

const PURE = { usableLink, extraDropReason };
module.exports = { create, catalogueUrl, usableLink, folderBase, extraDropReason, entryOf, masterHeaders, rowFromMaster, ENGINE_DEFAULTS };
