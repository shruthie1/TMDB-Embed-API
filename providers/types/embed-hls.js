'use strict';
// embed-hls: one embed page carries the HLS master as a JS literal; the
// master names the audio languages (docs/provider-architecture.md, section 3).
// Moved from providers/insertunit.js, the first user. Everything that belongs
// to one site comes from the record: `source` (server only, never served to apps)
// and `config` (also served in /api/resolve-config):
//
//   base, userAgent         the page address and the User-Agent its links are bound to
//   pageUrls {movie, tv}    templates (providers/types/template.js), e.g. "{base}/embed/imdb/{imdb}"
//   hlsPatterns             regexes tried in order; group 1 is the master url (movies)
//   seasonsPatterns         regexes that find the start of the series JSON array
//   seasons                 field names in that array: {season, episodes, episode, url, subtitles}
//   notListedStatus         page HTTP statuses that mean "no such title" (kept out of the breaker)
//   subtitles               {pattern, languages, idPrefix}, or null for none
//   budgetMs, stepTimeoutMs optional; clamped by lib/mmhub/extractorConfig.js
//
// A live config layer (resolve-config, selfheal) may override any of these at
// call time, as before. Language comes only from the master
// (lib/media/taggedHlsRow.js); the page's own labels are never used.

const tagged = require('../../lib/media/taggedHlsRow');
const template = require('./template');
const sandbox = require('../../lib/providers/patternSandbox');
const { fromArray, failure } = require('../../lib/providers/contract');

const ENGINE_DEFAULTS = Object.freeze({ budgetMs: 12000, stepTimeoutMs: 6000 });
const SEASON_FIELDS = Object.freeze({ season: 'season', episodes: 'episodes', episode: 'episode', url: 'hls', subtitles: 'cc' });

function safeRe(src) { try { return new RegExp(src); } catch { return null; } }

/**
 * The page patterns: the live config first, then any shipped default it does
 * not already list. `override` (a config object) replaces the live lookup.
 */
function patterns(id, defaults, override) {
    const pick = (field) => {
        if (override && Array.isArray(override[field])) return override[field];
        try { return require('../../lib/selfheal/config').cfg(id, field, defaults[field]); } catch { return defaults[field]; }
    };
    // Config first, then any code default it does not already list.
    const merged = (field) => [...new Set([...(pick(field) || []), ...(defaults[field] || [])])];
    return { hls: merged('hlsPatterns'), seasons: merged('seasonsPatterns') };
}

// The JSON array that starts at `from` ('[' ... matching ']'), or null.
function arrayAt(s, from) {
    let depth = 0; let inStr = false; let esc = false;
    for (let i = from; i < s.length; i++) {
        const c = s[i];
        if (inStr) {
            if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false;
            continue;
        }
        if (c === '"') inStr = true;
        else if (c === '[') depth++;
        else if (c === ']' && --depth === 0) {
            try { return JSON.parse(s.slice(from, i + 1)); } catch { return null; }
        }
    }
    return null;
}

/** Pure: the seasons array on a series page, or null. `pats` from patterns(). */
function seasonsFromPage(s, pats) {
    for (const src of pats.seasons) {
        const re = safeRe(src);
        const m = re && re.exec(s);
        if (!m) continue;
        const seasons = arrayAt(s, s.indexOf('[', m.index));
        if (Array.isArray(seasons)) return seasons;
    }
    return null;
}

function episodeOf(seasons, season, episode, fields = SEASON_FIELDS) {
    const se = Array.isArray(seasons) && seasons.find((x) => x && Number(x[fields.season]) === Number(season));
    const list = se && se[fields.episodes];
    return (Array.isArray(list) && list.find((x) => x && Number(x[fields.episode]) === Number(episode))) || null;
}

/** Pure: the page's HLS master for a movie, or for one episode; null when none. */
function masterFromPage(html, type, season, episode, pats, fields = SEASON_FIELDS) {
    const s = String(html || '');
    if (type !== 'tv') {
        for (const src of pats.hls) {
            const re = safeRe(src);
            const m = re && re.exec(s);
            if (m && m[1]) return m[1];
        }
        return null;
    }
    const ep = episodeOf(seasonsFromPage(s, pats), season, episode, fields);
    const url = ep && typeof ep[fields.url] === 'string' ? ep[fields.url] : null;
    return url && /^https?:\/\//.test(url) ? url : null;
}

// Only a known prefix names a language; any other name is kept as written
// (never a guessed language). `languages` maps a lower-case first word to a language.
function ccLanguage(name, languages = {}) {
    const word = String(name || '').trim().split(/[\s.,\-]+/)[0].toLowerCase();
    return languages[word] || require('../../utils/streamSchema').knownLanguage(word) || null;
}

/**
 * Pure: the page's subtitle files. A movie page's player opts carry a list
 * found by `rules.pattern`; a series episode carries its own list under the
 * `subtitles` season field. Absolute http(s) urls only, no url twice. [] when none.
 */
function subtitlesFromPage(html, type, season, episode, pats, rules, fields = SEASON_FIELDS) {
    if (!rules) return [];
    const s = String(html || '');
    let list = null;
    if (type !== 'tv') {
        const re = safeRe(rules.pattern);
        const m = re && re.exec(s);
        list = m ? arrayAt(s, s.indexOf('[', m.index)) : null;
    } else {
        const ep = episodeOf(seasonsFromPage(s, pats), season, episode, fields);
        list = ep ? ep[fields.subtitles] : null;
    }
    const out = [];
    for (const c of Array.isArray(list) ? list : []) {
        if (!c || typeof c.url !== 'string' || !/^https?:\/\//.test(c.url) || out.some((x) => x.url === c.url)) continue;
        const label = String(c.name || '').trim() || null;
        out.push({ url: c.url, lang: ccLanguage(label, rules.languages) || label || `Subtitle ${out.length + 1}`, label: label || `Subtitle ${out.length + 1}`, id: `${rules.idPrefix || 'cc-'}${out.length}` });
    }
    return out;
}

/** Pure: the row for a fetched master. */
function rowFromMaster(record, masterText, masterUrl, agent, subtitles = []) {
    return tagged.rowFromMaster(masterText, masterUrl, { provider: record.id, display: record.label, headers: { 'User-Agent': agent }, subtitles });
}

const defaultDeps = (stepTimeoutMs) => ({
    fetchText: (url, headers, timeoutMs = stepTimeoutMs) => tagged.fetchText(url, headers, timeoutMs),
    imdbOf: (type, tmdbId) => require('../../utils/tmdb').resolveImdbId(type, tmdbId),
    runtimeMinutes: (tmdbId) => require('../../lib/selfheal/proof').runtimeMinutes(tmdbId),
});

/**
 * The resolver for one record. `opts.deps` (fetchText, imdbOf, runtimeMinutes,
 * sampleDir) and `opts.limits` (budget ceilings) are read on each call, so a
 * caller may replace them in tests.
 */
function create(record, opts = {}) {
    const shipped = { ...(record.config || {}), ...(record.source || {}) };
    template.check(shipped.pageUrls, `${record.id}.pageUrls`);
    if (!shipped.pageUrls || !shipped.pageUrls.movie) throw new Error(`${record.id}: embed-hls needs config.pageUrls.movie`);
    const tag = `[${record.id}]`;
    const defaults = { enabled: true, ...ENGINE_DEFAULTS, ...shipped };
    const fields = { ...SEASON_FIELDS, ...(shipped.seasons || {}) };
    const notFound = Array.isArray(shipped.notListedStatus) ? shipped.notListedStatus.map(Number) : [];
    const deps = () => opts.deps || defaultDeps(defaults.stepTimeoutMs);
    // `opts.current()`: the live record, read on each call (label, checks,
    // limits); a shipped module passes it so an admin edit reaches its rows.
    const current = () => (typeof opts.current === 'function' && opts.current()) || record;
    // `opts.sandbox`: a custom provider; its patterns run in the pattern worker.
    // The pattern queue key: one per provider, an admin test apart from live calls.
    const patternKey = { key: opts.trial ? `${record.id}:trial` : record.id };
    const run = (fn, args) => (opts.sandbox ? sandbox.call('embed-hls', fn, args, patternKey) : PURE[fn](...args));

    /** The older form: an array with marks, or a throw. Same answers as providers/insertunit.js gave. */
    async function legacy(tmdbId, mediaType = 'movie', seasonNum = null, episodeNum = null, imdbLookup = null) {
        const d = deps();
        const type = mediaType === 'tv' ? 'tv' : 'movie';
        if (type === 'tv' && !(seasonNum && episodeNum)) {
            console.log(`${tag} tv ${tmdbId} without season/episode - no rows (never guess S1E1)`);
            return [];
        }
        const rec = current();
        const lim = require('../../lib/providers/records').runLimits(rec);
        const config = require('../../lib/mmhub/extractorConfig').current(record.id, { ...defaults, ...lim }, { ...(opts.limits || {}), ...lim });
        if (!config.enabled) return Object.assign([], { notListed: true });
        const t0 = Date.now();
        const deadline = t0 + config.budgetMs;
        const left = () => require('../../lib/mmhub/extractorConfig').remaining(deadline, config.stepTimeoutMs);
        const pageTemplate = (type === 'tv' && config.pageUrls && config.pageUrls.tv) || (config.pageUrls || shipped.pageUrls).movie;
        const wants = template.placeholders(pageTemplate);
        let imdb = null;
        if (wants.includes('imdb')) {
            imdb = await (imdbLookup ? imdbLookup() : d.imdbOf(type, tmdbId));
            if (!imdb || !/^tt\d+$/.test(imdb)) {
                console.log(`${tag} no IMDb id for ${type} ${tmdbId} - no rows`);
                return [];
            }
        }
        const label = imdb || tmdbId;
        const pageUrl = template.fill(pageTemplate, { base: config.base, tmdb: tmdbId, imdb, season: seasonNum, episode: episodeNum });
        const page = await d.fetchText(pageUrl, { 'User-Agent': config.userAgent }, left());
        if (opts.sandbox) page.text = sandbox.cut(page.text);
        if (notFound.includes(page.status)) {
            console.log(`${tag} not-found ${label} (HTTP ${page.status})`);
            // Upstream says "no such title": not a failure, keep it out of the breaker.
            return Object.assign([], { notListed: true });
        }
        if (!(page.status >= 200 && page.status < 300)) throw new Error(`${record.id}: page HTTP ${page.status} for ${label}`);
        const pats = patterns(record.id, defaults, config);
        const masterUrl = await run('masterFromPage', [page.text, type, seasonNum, episodeNum, pats, fields]);
        if (!masterUrl) {
            console.log(`${tag} no hls master on the page for ${label}${type === 'tv' ? ` S${seasonNum}E${episodeNum}` : ''}`);
            // No pattern matched anything (a series page with no seasons array,
            // or a movie page with no master): keep a redacted copy for diagnosis.
            if (type !== 'tv' || !(await run('seasonsFromPage', [String(page.text || ''), patterns(record.id, defaults)]))) {
                require('../../lib/mmhub/page').parseFailed(record.id, page.text, { sampleDir: d.sampleDir });
            }
            return [];
        }
        const master = await d.fetchText(masterUrl, { 'User-Agent': config.userAgent }, left());
        if (!(master.status >= 200 && master.status < 300)) throw new Error(`${record.id}: master HTTP ${master.status} for ${label}`);
        const subs = await run('subtitlesFromPage', [page.text, type, seasonNum, episodeNum, pats, config.subtitles || shipped.subtitles, fields]);
        const row = rowFromMaster(rec, master.text, masterUrl, config.userAgent, subs);
        if (!row) throw new Error(`${record.id}: master without variants for ${label}`);
        if (type === 'movie' && !(rec.checks && rec.checks.runtime === false)) {
            const runtime = await d.runtimeMinutes(tmdbId).catch(() => null);
            const rc = await tagged.runtimeCheck(master.text, masterUrl, runtime,
                (u) => d.fetchText(u, { 'User-Agent': config.userAgent }, left()));
            const mins = rc.seconds ? Math.round(rc.seconds / 60) : '-';
            if (rc.verdict === 'mismatch') {
                console.log(`${tag} runtime mismatch ${tmdbId}: ${mins}m vs ${runtime}m - row dropped`);
                return [];
            }
            console.log(`${tag} runtime ${rc.verdict} ${tmdbId}: ${mins}m vs ${runtime || '-'}m`);
        }
        console.log(`${tag} ok ${tmdbId} in ${Date.now() - t0}ms rows=1 langs=[${row.languages.join(',')}] ${row.quality}`);
        return [row];
    }

    /** resolve(ctx) per lib/providers/contract.js. */
    async function resolve(ctx) {
        const { type, tmdbId, season, episode } = ctx.title;
        try {
            return fromArray(await legacy(tmdbId, type, season || null, episode || null, ctx.imdbId || null));
        } catch (e) { return failure(e); }
    }

    return { resolve, legacy };
}

const PURE = { masterFromPage, seasonsFromPage, subtitlesFromPage };
module.exports = { create, patterns, arrayAt, seasonsFromPage, masterFromPage, subtitlesFromPage, ccLanguage, rowFromMaster, SEASON_FIELDS, ENGINE_DEFAULTS };
