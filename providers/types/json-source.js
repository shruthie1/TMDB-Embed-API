'use strict';
// json-source: a server that answers JSON (whole body, or embedded in a page)
// for a title, with either one mp4 per language (`files`) or one HLS master
// with tagged audio (`master`). Everything site-specific is data in the
// record's `source`. docs/provider-architecture.md section 3. This file holds
// the engine 1 validation and steps; the one flow for every engine is
// jsonSourceFlow.js (source.engine picks its profile).
//
// The engine runs one fixed flow and owns every safety rule:
//   accepts -> buildRequest -> fetch -> decode -> extract -> pick   (the finder)
//   -> files | master (the host read) -> label -> checks -> rows
// The finder's answer ({ kind, links, subtitles }) is all the host read needs,
// so a later finder can hand its links to readHost() (as `linked` does now).
//
// source fields (all checked by checkSource; an unknown key is an error):
//   engine            engine version the record needs (a newer one is skipped)
//   accepts           { movie, tv, id: 'tmdb' | 'imdb' }: titles it can serve
//   base              https address; {base} in requestUrls
//   requestUrls       { movie, tv } templates: {base} {tmdb} {imdb} {season} {episode} {timestamp}
//   requestHeaders    request headers (no Cookie or Authorization)
//   extract           { from: 'json' } | { from: 'next-rsc', startKey: { movie, tv } }
//                     | { from: 'pattern', pattern }  (group 1 is the JSON)
//   pick              { item, titleId, episodes }: dotted paths, each a string or { movie, tv }
//                     episodes: { seasons, seasonNumber, list, episodeNumber, ready }
//   output            'files' | 'master'
//   fields            files: { list, url, quality, language, codec, kind, mode }; master: { url }
//   fileKind          files whose `kind` is another value are skipped (no kind = this)
//   subtitles         { list, url: [paths], language: [paths], languageHint: [paths], label: [paths], idPrefix }
//                     language: a code kept even when unknown; languageHint: used only when a known language
//   originalAudio     values of `mode` or `language` that mean "original audio, language
//                     unknown": never labelled from the name, only from the file's own tag
//   playbackHeaders   headers on every row (an empty object: played with none)
//   statuses          { notListed: [404], throttled: [429], expired: [] }  expired = refetch the finder once
//   expiry            { param, addSec }: lib/urlExpiry.js reads it for the record's hostRoutes hosts
//   hooks             { <point>: <name> }: no point hook is registered, so any name is refused
//
// Engine 2 (docs/provider-engine-spec.md; docs/provider-framework.md "Engine 2 record")
// adds requests (1 to 3 steps, GET or POST), {title} {year} {v.*} {secret.*},
// fields.each/parent/languageValue/urlBase, several masters, subtitles.request,
// and secrets. Its validator is jsonSourceRequestsCheck.js; engine 3 blocks are checked in
// jsonSourceBlocksCheck.js and run as steps in jsonSourceBlocks.js.
// Reused record fields: label (row names), checks.runtime (film length check),
// limits.budgetMs and limits.stepTimeoutMs, hostRoutes (playback route per host,
// expiry hosts, "new host" log), state and surfaces.

const template = require('./template');
const hooks = require('./jsonSourceHooks');
const { knownLanguage, canonicalLanguage } = require('../../utils/streamSchema');

const ENGINE_VERSION = 3;
// The engine a new admin record opens with. Stays 2 until an engine 3 block is built.
const FORM_ENGINE = 2;
const ENGINE_DEFAULTS = Object.freeze({ budgetMs: 12000, stepTimeoutMs: 10000 });
const FILES_MAX = 40;

// ---- pure helpers -------------------------------------------------------------

const FORBIDDEN = new Set(['__proto__', 'prototype', 'constructor']);
/** The value at a dotted path ('' = the object itself). Own keys only; numbers index arrays. */
function at(obj, dotted) {
    if (dotted === '' || dotted == null) return obj;
    let cur = obj;
    for (const k of String(dotted).split('.')) {
        if (cur == null || typeof cur !== 'object' || FORBIDDEN.has(k)) return undefined;
        if (!Object.prototype.hasOwnProperty.call(cur, k)) return undefined;
        cur = cur[k];
    }
    return cur;
}
/** A path spec for this title type: a string, or { movie, tv }. */
const pathFor = (spec, type) => (spec && typeof spec === 'object' ? spec[type] : spec);
const firstOf = (obj, paths) => {
    for (const p of [].concat(paths || [])) { const v = at(obj, p); if (v != null && String(v).trim() !== '') return v; }
    return null;
};
const httpsUrl = (v) => { try { const u = new URL(String(v)); return u.protocol === 'https:' && !u.username && !u.password ? u.href : null; } catch { return null; } };
/** The link as the site wrote it, when it is a plain https address; else null. */
const httpsLink = (v) => (typeof v === 'string' && httpsUrl(v) ? v : null);

/** The page's RSC text (all self.__next_f.push string records joined), or null. */
function rscText(html) {
    const re = /self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g;
    let m; let out = ''; let any = false;
    while ((m = re.exec(String(html || '')))) {
        try { out += JSON.parse(m[1]); any = true; } catch { /* a record that is not a JSON string */ }
    }
    return any ? out : null;
}
/** The JSON object that starts at text[i] ('{'), parsed, or null. */
function objectAt(text, i0) {
    if (text[i0] !== '{') return null;
    let depth = 0; let inStr = false;
    for (let i = i0; i < text.length; i++) {
        const c = text[i];
        if (inStr) { if (c === '\\') i++; else if (c === '"') inStr = false; continue; }
        if (c === '"') inStr = true;
        else if (c === '{') depth++;
        else if (c === '}' && --depth === 0) { try { return JSON.parse(text.slice(i0, i + 1)); } catch { return null; } }
    }
    return null;
}

/** At most `max` files in the site's order. When some must go, Telugu stays first, then one file of every language. */
function keepFiles(links, max, log, noun = 'files') {
    if (links.length <= max) return links;
    const langs = new Set();
    const rank = new Map(links.map((l) => {
        const said = String(l.language || '').trim();
        const language = knownLanguage(said) || said.toLowerCase();
        const first = !langs.has(language); langs.add(language);
        return [l, language === 'Telugu' ? 0 : first ? 1 : 2];
    }));
    const kept = new Set([...links].sort((a, b) => rank.get(a) - rank.get(b)).slice(0, max));
    log(`${links.length} ${noun}, kept ${max}: Telugu, then one per language, then the rest`);
    return links.filter((l) => kept.has(l));
}
const shapeError = (label) => new Error(`${label} answer shape changed`);

/** Subtitle files from raw items: https only, no repeats. */
function subtitlesOf(list, spec = {}) {
    const out = [];
    for (const s of Array.isArray(list) ? list : []) {
        if (!s || typeof s !== 'object') continue;
        const url = httpsUrl(firstOf(s, spec.url || ['url']));
        if (!url || out.some((x) => x.url === url)) continue;
        const code = firstOf(s, spec.language);
        const hint = firstOf(s, spec.languageHint);
        const label = String(firstOf(s, spec.label || ['label']) || '').trim() || null;
        const lang = (code && canonicalLanguage(code)) || knownLanguage(hint) || knownLanguage(label) || label || (code && String(code)) || `Subtitle ${out.length + 1}`;
        out.push({ url, lang, label: label || lang, id: `${spec.idPrefix || 'sub'}-${out.length}` });
    }
    return out;
}

/** File tags -> { audio, languages }, or null. `und` and other non-languages stay null. */
function shapeTags(tracks) {
    if (!Array.isArray(tracks) || !tracks.length) return null;
    const audio = tracks.map((t) => ({ language: (t.language && canonicalLanguage(t.language)) || null, name: null, channels: t.channels || null, codec: t.codec || null }));
    return { audio, languages: [...new Set(audio.map((a) => a.language).filter(Boolean))] };
}

// ---- engine 1 steps (jsonSourceFlow.js calls them) ------------------------------

const DEFAULTS = {
    buildRequest(ctx) {
        const { source, title, ids, now } = ctx;
        const url = template.fill(source.requestUrls[title.type], {
            base: source.base, tmdb: ids.tmdb, imdb: ids.imdb, season: title.season, episode: title.episode,
            timestamp: String(Math.floor(now / 1000)),
        }, encodeURIComponent, false, template.JSON_SOURCE_PLACEHOLDERS);
        return { url, headers: { ...(source.requestHeaders || {}) } };
    },
    decode(text) { return text; },
    async extract(text, ctx) {
        const ex = ctx.source.extract || { from: 'json' };
        if (ex.from === 'next-rsc') {
            const rsc = rscText(text);
            if (rsc == null) throw shapeError(ctx.label);
            const key = pathFor(ex.startKey, ctx.title.type);
            const i = rsc.indexOf(`{"${key}":`);
            return i < 0 ? null : objectAt(rsc, i);
        }
        let json = text;
        if (ex.from === 'pattern') {
            json = await ctx.runPattern(ex.pattern, text);
            if (json == null) return null;
        }
        let body;
        try { body = JSON.parse(json); } catch { throw shapeError(ctx.label); }
        if (!body || typeof body !== 'object') throw shapeError(ctx.label);
        return body;
    },
    pick(root, ctx) {
        const { source, title } = ctx;
        const p = source.pick || {};
        const type = title.type;
        let item = at(root, pathFor(p.item, type) || '');
        const idPath = pathFor(p.titleId, type);
        const idOf = (o) => (idPath ? at(o, idPath) : undefined);
        const fields = source.fields || {};
        if (type === 'tv' && p.episodes) {
            const e = p.episodes;
            const seasons = at(item, e.seasons);
            if (!item || !Array.isArray(seasons)) return { notListed: true };
            const id = idOf(item);
            if (id != null && String(id) !== String(ctx.ids[(source.accepts || {}).id] || ctx.ids.tmdb)) return { notListed: true, why: `page is for ${id}` };
            const s = seasons.find((x) => Number(at(x, e.seasonNumber)) === Number(title.season));
            const list = s ? at(s, e.list) : null;
            item = Array.isArray(list) ? list.find((x) => Number(at(x, e.episodeNumber)) === Number(title.episode)) : null;
            if (!item || (e.ready && at(item, e.ready) === false)) return { notListed: true };
        } else if (idPath && source.output === 'master') {
            // A film page: no master is "not listed" before the id is compared.
            const said = item ? at(item, pathFor(fields.url, type)) : null;
            if (said == null || said === '') return { notListed: true };
            if (!httpsUrl(said)) throw shapeError(ctx.label);
            const id = idOf(item);
            if (id != null && String(id) !== String(ctx.ids[(source.accepts || {}).id] || ctx.ids.tmdb)) return { notListed: true, why: `page is for ${id}` };
        } else if (idPath) {
            const id = idOf(item);
            if (id != null && String(id) !== String(ctx.ids[(source.accepts || {}).id] || ctx.ids.tmdb)) return { notListed: true, why: `page is for ${id}` };
        }
        if (!item || typeof item !== 'object') return { notListed: true };
        const subtitles = subtitlesOf(at(item, pathFor((source.subtitles || {}).list, type)), source.subtitles);
        if (source.output === 'master') {
            const url = httpsLink(at(item, pathFor(fields.url, type)));
            // A link that is there but unusable is a changed answer, not a missing title.
            const said = at(item, pathFor(fields.url, type));
            if (!url && said != null && said !== '') throw shapeError(ctx.label);
            return url ? { kind: 'master', links: [{ url }], subtitles } : { notListed: true };
        }
        const list = at(item, pathFor(fields.list, type));
        if (list != null && !Array.isArray(list)) throw shapeError(ctx.label);
        const kindWanted = String(source.fileKind || 'mp4').toLowerCase();
        const links = (list || []).filter((t) => t && typeof t === 'object')
            .map((t) => ({
                url: httpsLink(at(t, pathFor(fields.url, type))),
                quality: at(t, pathFor(fields.quality, type)), language: at(t, pathFor(fields.language, type)),
                codec: at(t, pathFor(fields.codec, type)), mode: at(t, pathFor(fields.mode, type)),
                kind: fields.kind ? at(t, pathFor(fields.kind, type)) : null,
            }))
            .filter((t) => t.url && String(t.kind || kindWanted).toLowerCase() === kindWanted)
            .filter((t, i, a) => a.findIndex((x) => x.url === t.url) === i);
        // Files are there and we can use none: the answer changed. An empty list is a missing title.
        if (!links.length && (list || []).length) throw shapeError(ctx.label);
        return links.length ? { kind: 'files', links: keepFiles(links, FILES_MAX, (m) => console.log(`[${ctx.label}] ${m}`)), subtitles } : { notListed: true };
    },
    label(link, ctx) {
        const originals = (ctx.source.originalAudio || []).map((v) => String(v).trim().toLowerCase());
        const original = originals.length > 0 && [link.mode, link.language].some((v) => originals.includes(String(v || '').trim().toLowerCase()));
        const audioName = original ? 'Original' : String(link.language || '').trim() || 'Unknown';
        return { audioName, language: original ? null : knownLanguage(audioName), original };
    },
};

// Rows, limits and the reader: jsonSourceParts.js and jsonSourceFlow.js.

// ---- validation -----------------------------------------------------------------

const SOURCE_KEYS = Object.freeze(['engine', 'accepts', 'base', 'requestUrls', 'requestHeaders', 'extract', 'pick', 'output', 'fields',
    'fileKind', 'subtitles', 'originalAudio', 'playbackHeaders', 'statuses', 'expiry', 'hooks', 'budgetMs', 'stepTimeoutMs']);
// Keys that exist only in engine 2: with engine 1 each is "needs engine 2".
const REQUEST_SOURCE_KEYS = Object.freeze(['requests', 'secrets']);
const REQUEST_ONLY_FIELD_KEYS = Object.freeze({ files: ['each', 'parent', 'languageValue', 'urlBase'], master: ['list', 'language', 'label', 'urlBase', 'languageValue'] });
const REQUEST_SUBTITLE_KEYS = Object.freeze(['request', 'urlBase']);
const engineOf = (source) => (isObjAny(source) && Number.isInteger(source.engine) && source.engine >= 2 ? 2 : 1);
function isObjAny(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
const REQUIRED = Object.freeze(['engine', 'accepts', 'base', 'requestUrls', 'output', 'fields']);
const PATH = /^(?:[A-Za-z0-9_$-]{1,40})(?:\.[A-Za-z0-9_$-]{1,40}){0,7}$/;
const FIELD_KEYS = { files: ['list', 'url', 'quality', 'language', 'codec', 'kind', 'mode'], master: ['url'] };
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * Checks a source against the schema. `c` is lib/providers/schema.js's checker
 * (url, templateText, headers, pattern, err). Every unknown key is an error at its path.
 */
// maxEngine: the newest engine to accept (default ENGINE_VERSION); a record
// above it is "needs engine N" (a test runs an older client with it).
function checkSource(c, source, { partial = false, maxEngine = ENGINE_VERSION } = {}) {
    if (!isObj(source)) return c.err('source', 'must be an object');
    if (engineOf(source) >= 2) return require('./jsonSourceRequestsCheck').checkRequestsSource(c, source, { partial, maxEngine });
    const f = (k) => `source.${k}`;
    const needs2 = (field) => c.err(field, 'needs engine 2');
    const keysOnly = (field, v, allowed) => { for (const k of Object.keys(v)) if (!allowed.includes(k)) c.err(`${field}.${k}`, 'unknown field'); };
    const path = (field, v, { blank = false } = {}) => {
        if (blank && v === '') return;
        if (typeof v === 'string' && v.includes('{')) return needs2(field);
        if (typeof v !== 'string' || FORBIDDEN.has(v) || !PATH.test(v) || v.split('.').some((k) => FORBIDDEN.has(k))) c.err(field, 'a dotted path of field names, like data.items');
    };
    const pathSpec = (field, v, opts) => {
        if (isObj(v)) { keysOnly(field, v, ['movie', 'tv']); for (const [k, x] of Object.entries(v)) if (k === 'movie' || k === 'tv') path(`${field}.${k}`, x, opts); }
        else path(field, v, opts);
    };
    const paths = (field, v) => {
        if (!Array.isArray(v) || !v.length || v.length > 5) return c.err(field, 'a list of 1 to 5 dotted paths');
        v.forEach((p, i) => path(`${field}.${i}`, p));
    };
    const statusList = (field, v) => {
        if (!Array.isArray(v) || v.length > 5 || !v.every((n) => Number.isInteger(n) && n >= 400 && n <= 599)) c.err(field, 'up to 5 HTTP statuses 400 to 599');
    };
    for (const [k, v] of Object.entries(source)) {
        const field = f(k);
        if (REQUEST_SOURCE_KEYS.includes(k)) { needs2(field); continue; }
        if (!SOURCE_KEYS.includes(k)) { c.err(field, 'unknown field'); continue; }
        if (v === null && partial) continue;
        switch (k) {
            case 'engine':
                if (!Number.isInteger(v) || v < 1) c.err(field, 'a whole number from 1');
                else if (v > maxEngine) c.err(field, `needs engine ${v}; this server has engine ${maxEngine}`);
                break;
            case 'accepts':
                if (!isObj(v)) { c.err(field, 'an object { movie, tv, id }'); break; }
                keysOnly(field, v, ['movie', 'tv', 'id']);
                for (const b of ['movie', 'tv']) if (typeof v[b] !== 'boolean') c.err(`${field}.${b}`, 'true or false');
                if (!['tmdb', 'imdb'].includes(v.id)) c.err(`${field}.id`, "'tmdb' or 'imdb'");
                if (v.movie === false && v.tv === false) c.err(field, 'accepts no title');
                break;
            case 'base': c.url(field, v); break;
            case 'requestUrls':
                if (!isObj(v) || (!v.movie && !v.tv)) { c.err(field, 'needs movie and/or tv templates'); break; }
                for (const [tk, tv] of Object.entries(v)) {
                    if (tk !== 'movie' && tk !== 'tv') c.err(`${field}.${tk}`, 'unknown field');
                    else c.templateText(`${field}.${tk}`, tv, { allowed: template.JSON_SOURCE_PLACEHOLDERS });
                }
                break;
            case 'requestHeaders': case 'playbackHeaders': c.headers(field, v); break;
            case 'extract':
                if (!isObj(v)) { c.err(field, 'an object'); break; }
                if (!['json', 'next-rsc', 'pattern'].includes(v.from)) c.err(`${field}.from`, "one of 'json', 'next-rsc', 'pattern'");
                keysOnly(field, v, v.from === 'next-rsc' ? ['from', 'startKey'] : v.from === 'pattern' ? ['from', 'pattern'] : ['from']);
                if (v.from === 'next-rsc') { if (v.startKey === undefined) c.err(`${field}.startKey`, 'required'); else pathSpec(`${field}.startKey`, v.startKey); }
                if (v.from === 'pattern') { if (v.pattern === undefined) c.err(`${field}.pattern`, 'required'); else c.pattern(`${field}.pattern`, v.pattern); }
                break;
            case 'pick':
                if (!isObj(v)) { c.err(field, 'an object'); break; }
                keysOnly(field, v, ['item', 'titleId', 'episodes']);
                if (v.item !== undefined) pathSpec(`${field}.item`, v.item, { blank: true });
                if (v.titleId !== undefined) pathSpec(`${field}.titleId`, v.titleId);
                if (v.episodes !== undefined) {
                    if (!isObj(v.episodes)) { c.err(`${field}.episodes`, 'an object'); break; }
                    keysOnly(`${field}.episodes`, v.episodes, ['seasons', 'seasonNumber', 'list', 'episodeNumber', 'ready']);
                    for (const r of ['seasons', 'seasonNumber', 'list', 'episodeNumber']) {
                        if (v.episodes[r] === undefined) c.err(`${field}.episodes.${r}`, 'required'); else path(`${field}.episodes.${r}`, v.episodes[r]);
                    }
                    if (v.episodes.ready !== undefined) path(`${field}.episodes.ready`, v.episodes.ready);
                }
                break;
            case 'output': if (!['files', 'master'].includes(v)) c.err(field, "'files' or 'master'"); break;
            case 'fields': {
                if (!isObj(v)) { c.err(field, 'an object'); break; }
                const out = source.output === 'master' ? 'master' : 'files';
                for (const k2 of Object.keys(v)) if (!FIELD_KEYS[out].includes(k2)) c.err(`${field}.${k2}`, REQUEST_ONLY_FIELD_KEYS[out].includes(k2) ? 'needs engine 2' : 'unknown field');
                for (const [fk, fv] of Object.entries(v)) if (FIELD_KEYS[out].includes(fk)) pathSpec(`${field}.${fk}`, fv);
                if (v.url === undefined) c.err(`${field}.url`, 'required');
                if (out === 'files' && v.list === undefined) c.err(`${field}.list`, 'required');
                break;
            }
            case 'fileKind': if (typeof v !== 'string' || !/^[a-z0-9]{1,10}$/.test(v)) c.err(field, 'a short word, like mp4'); break;
            case 'subtitles':
                if (!isObj(v)) { c.err(field, 'an object'); break; }
                for (const k2 of Object.keys(v)) if (!['list', 'url', 'language', 'languageHint', 'label', 'idPrefix'].includes(k2)) c.err(`${field}.${k2}`, REQUEST_SUBTITLE_KEYS.includes(k2) ? 'needs engine 2' : 'unknown field');
                if (v.list === undefined) c.err(`${field}.list`, 'required'); else pathSpec(`${field}.list`, v.list);
                for (const pk of ['url', 'language', 'languageHint', 'label']) if (v[pk] !== undefined) paths(`${field}.${pk}`, v[pk]);
                if (v.idPrefix !== undefined && (typeof v.idPrefix !== 'string' || !/^[a-z0-9-]{1,20}$/.test(v.idPrefix))) c.err(`${field}.idPrefix`, 'up to 20 of a-z 0-9 -');
                break;
            case 'originalAudio':
                if (!Array.isArray(v) || v.length > 5 || !v.every((x) => typeof x === 'string' && /^[A-Za-z0-9 _-]{1,30}$/.test(x))) c.err(field, 'up to 5 short words');
                break;
            case 'statuses':
                if (!isObj(v)) { c.err(field, 'an object'); break; }
                keysOnly(field, v, ['notListed', 'throttled', 'expired']);
                for (const [sk, sv] of Object.entries(v)) if (['notListed', 'throttled', 'expired'].includes(sk)) statusList(`${field}.${sk}`, sv);
                break;
            case 'expiry':
                if (!isObj(v)) { c.err(field, 'an object { param, addSec }'); break; }
                keysOnly(field, v, ['param', 'addSec']);
                if (typeof v.param !== 'string' || !/^[A-Za-z0-9_]{1,20}$/.test(v.param)) c.err(`${field}.param`, 'a query field name');
                if (v.addSec !== undefined && (!Number.isInteger(v.addSec) || v.addSec < 0 || v.addSec > 86400)) c.err(`${field}.addSec`, 'whole seconds 0 to 86400');
                break;
            case 'hooks':
                if (!isObj(v)) { c.err(field, 'an object { point: name }'); break; }
                for (const hk of Object.keys(v)) {
                    if (hooks.POINTS.includes(hk) && !hooks.V1_POINTS.includes(hk)) needs2(`${field}.${hk}`);
                    else if (!hooks.POINTS.includes(hk)) c.err(`${field}.${hk}`, `unknown hook point; points: ${hooks.V1_POINTS.join(', ')}`);
                    else c.err(`${field}.${hk}`, 'unknown hook; registered: none');
                }
                break;
            case 'budgetMs': case 'stepTimeoutMs': if (!Number.isFinite(v)) c.err(field, 'a number'); break;
            default: c.err(field, 'unknown field');
        }
    }
    if (!partial) for (const k of REQUIRED) if (source[k] === undefined) c.err(f(k), 'required');
    if (isObj(source.accepts) && isObj(source.requestUrls)) {
        for (const t of ['movie', 'tv']) if (source.accepts[t] && !source.requestUrls[t]) c.err(`${f('requestUrls')}.${t}`, `required: accepts.${t} is true`);
        if (source.accepts.id === 'tmdb' && Object.values(source.requestUrls).some((u) => String(u).includes('{imdb}'))) c.err(f('requestUrls'), '{imdb} needs accepts.id imdb');
    }
}

/** Throws unless the record can run on this engine. Same rules as checkSource, collected. */
function assertRunnable(record, { maxEngine = ENGINE_VERSION } = {}) {
    const errors = [];
    const c = {
        err: (field, error) => errors.push(`${field}: ${error}`),
        url: (field, v) => { if (!httpsUrl(v)) errors.push(`${field}: https only`); },
        templateText: (field, v, { allowed } = {}) => { try { template.placeholders(v, allowed); } catch (e) { errors.push(`${field}: ${e.message}`); } },
        headers: (field, v) => { if (!isObj(v)) errors.push(`${field}: must be an object`); },
        pattern: (field, v) => { try { new RegExp(v, 'i'); } catch (e) { errors.push(`${field}: ${e.message}`); } },
    };
    checkSource(c, record.source || {}, { maxEngine });
    if (engineOf(record.source) >= 2) require('./jsonSourceRequestsCheck').checkRequestsRecord(c, record);
    if (errors.length) throw Object.assign(new Error(`${record.id}: ${errors.join('; ')}`), { code: 'RECORD_INVALID' });
}

// ---- the engine -----------------------------------------------------------------

/**
 * The resolver for one record, every source.engine: jsonSourceFlow.js runs it
 * ({ resolve, resolveTitle, find, readHost, setup }).
 */
function create(record, opts = {}) {
    return require('./jsonSourceFlow').create(record, opts, { assertRunnable });
}

module.exports = { create, checkSource, assertRunnable, at, rscText, objectAt, subtitlesOf, shapeTags, ENGINE_VERSION, FORM_ENGINE, ENGINE_DEFAULTS, DEFAULTS };
