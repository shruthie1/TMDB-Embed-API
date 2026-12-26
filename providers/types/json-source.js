'use strict';
// json-source: a server that answers JSON (whole body, or embedded in a page)
// for a title, with either one mp4 per language (`files`) or one HLS master
// with tagged audio (`master`). Everything site-specific is data in the
// record's `source`; differences that data cannot state are named hooks
// (providers/types/jsonSourceHooks.js). docs/provider-architecture.md section 3.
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
//   hooks             { <point>: <registered name> }
//
// Engine 2 (docs/provider-engine-spec.md; docs/provider-framework.md "Engine 2 record")
// adds requests (1 to 3 steps, GET or POST), {title} {year} {v.*} {secret.*},
// fields.each/parent/languageValue/urlBase, several masters, subtitles.request,
// secrets and the find hook. Its validator and runtime are in jsonSource2.js.
// A record with engine 1 runs the engine 1 code below, unchanged.
// Reused record fields: label (row names), checks.runtime (film length check),
// limits.budgetMs and limits.stepTimeoutMs, hostRoutes (playback route per host,
// expiry hosts, "new host" log), state and surfaces.

const tagged = require('../../lib/media/taggedHlsRow');
const template = require('./template');
const hooks = require('./jsonSourceHooks');
const { knownLanguage, canonicalLanguage } = require('../../utils/streamSchema');
const { fromLegacy } = require('../../lib/providers/contract');
const { createDropAccount, attach, record: recordDrops } = require('../../lib/selfheal/dropAccount');

const ENGINE_VERSION = 2;
const ENGINE_DEFAULTS = Object.freeze({ budgetMs: 12000, stepTimeoutMs: 10000 });
const HEAD_BYTES = 65535;
const TEXT_MAX = 1024 * 1024;
const FILES_MAX = 40;
const DEFAULT_STATUSES = Object.freeze({ notListed: [404], throttled: [429], expired: [] });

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

// ---- default hooks ------------------------------------------------------------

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

// ---- rows ---------------------------------------------------------------------

function fileRow(record, link, said, subtitles, tags, headers) {
    const { original, audioName } = said;
    const language = original ? null : (said.language && knownLanguage(said.language)) || null;
    const languages = original ? (tags ? tags.languages : []) : language ? [language] : [];
    const audio = original && tags ? tags.audio.map((a) => ({ ...a, name: 'Original' })) : [{ language, name: audioName, channels: null, codec: null }];
    const stated = Number((/\b(2160|1440|1080|720|480|360)p\b/i.exec(String(link.quality || '')) || [])[1]) || 0;
    const quality = stated ? `${stated}p` : 'Auto';
    const codec = String(link.codec || '');
    return {
        name: `${record.label} | ${quality} | ${audioName}`,
        title: `${record.label} · ${audioName}${languages.length && languages[0] !== audioName ? ` (${languages.join('/')})` : ''}`,
        url: link.url, provider: record.id, quality, container: 'mp4',
        languages, audio, selectableAudio: false,
        ...(original && tags && languages.length ? { languageSource: 'mp4-tag' } : {}),
        levels: stated ? [{ height: stated, quality, bandwidth: 0, codecs: null }] : [],
        ...(/^(h264|avc)/i.test(codec) ? { videoCodec: 'avc' } : /^(h265|hevc)/i.test(codec) ? { videoCodec: 'hevc' } : {}),
        subtitles: subtitles.map((s) => ({ ...s })),
        headers: { ...headers },
    };
}
const heightOf = (r) => Number(String(r.quality).replace(/p$/, '')) || 0;
const throttled = (label, what, res) => Object.assign(new Error(`${label} ${what} HTTP ${res.status}`),
    { status: res.status, throttleScope: 'provider', retryAfter: Number(res.retryAfter) || 60 });

// ---- validation -----------------------------------------------------------------

const SOURCE_KEYS = Object.freeze(['engine', 'accepts', 'base', 'requestUrls', 'requestHeaders', 'extract', 'pick', 'output', 'fields',
    'fileKind', 'subtitles', 'originalAudio', 'playbackHeaders', 'statuses', 'expiry', 'hooks', 'budgetMs', 'stepTimeoutMs']);
// Keys that exist only in engine 2: with engine 1 each is "needs engine 2".
const V2_SOURCE_KEYS = Object.freeze(['requests', 'secrets']);
const V2_FIELD_KEYS = Object.freeze({ files: ['each', 'parent', 'languageValue', 'urlBase'], master: ['list', 'language', 'label', 'urlBase', 'languageValue'] });
const V2_SUBTITLE_KEYS = Object.freeze(['request', 'urlBase']);
const LIMIT_RANGE = Object.freeze({ budgetMs: [1000, 20000], stepTimeoutMs: [500, 15000] });
const clampLimit = (k, v) => Math.min(LIMIT_RANGE[k][1], Math.max(LIMIT_RANGE[k][0], v));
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
function checkSource(c, source, { partial = false } = {}) {
    if (!isObj(source)) return c.err('source', 'must be an object');
    if (engineOf(source) >= 2) return require('./jsonSource2').checkSourceV2(c, source, { partial });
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
        if (V2_SOURCE_KEYS.includes(k)) { needs2(field); continue; }
        if (!SOURCE_KEYS.includes(k)) { c.err(field, 'unknown field'); continue; }
        if (v === null && partial) continue;
        switch (k) {
            case 'engine':
                if (!Number.isInteger(v) || v < 1) c.err(field, 'a whole number from 1');
                else if (v > ENGINE_VERSION) c.err(field, `needs engine ${v}; this server has engine ${ENGINE_VERSION}`);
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
                for (const k2 of Object.keys(v)) if (!FIELD_KEYS[out].includes(k2)) c.err(`${field}.${k2}`, V2_FIELD_KEYS[out].includes(k2) ? 'needs engine 2' : 'unknown field');
                for (const [fk, fv] of Object.entries(v)) if (FIELD_KEYS[out].includes(fk)) pathSpec(`${field}.${fk}`, fv);
                if (v.url === undefined) c.err(`${field}.url`, 'required');
                if (out === 'files' && v.list === undefined) c.err(`${field}.list`, 'required');
                break;
            }
            case 'fileKind': if (typeof v !== 'string' || !/^[a-z0-9]{1,10}$/.test(v)) c.err(field, 'a short word, like mp4'); break;
            case 'subtitles':
                if (!isObj(v)) { c.err(field, 'an object'); break; }
                for (const k2 of Object.keys(v)) if (!['list', 'url', 'language', 'languageHint', 'label', 'idPrefix'].includes(k2)) c.err(`${field}.${k2}`, V2_SUBTITLE_KEYS.includes(k2) ? 'needs engine 2' : 'unknown field');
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
                for (const [hk, hv] of Object.entries(v)) {
                    if (hooks.POINTS.includes(hk) && !hooks.V1_POINTS.includes(hk)) needs2(`${field}.${hk}`);
                    else if (!hooks.POINTS.includes(hk)) c.err(`${field}.${hk}`, `unknown hook point; points: ${hooks.V1_POINTS.join(', ')}`);
                    else if (typeof hv !== 'string' || !hooks.get(hk, hv)) c.err(`${field}.${hk}`, `unknown hook; registered: ${hooks.names(hk).join(', ') || 'none'}`);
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
function assertRunnable(record) {
    const errors = [];
    const c = {
        err: (field, error) => errors.push(`${field}: ${error}`),
        url: (field, v) => { if (!httpsUrl(v)) errors.push(`${field}: https only`); },
        templateText: (field, v, { allowed } = {}) => { try { template.placeholders(v, allowed); } catch (e) { errors.push(`${field}: ${e.message}`); } },
        headers: (field, v) => { if (!isObj(v)) errors.push(`${field}: must be an object`); },
        pattern: (field, v) => { try { new RegExp(v, 'i'); } catch (e) { errors.push(`${field}: ${e.message}`); } },
    };
    checkSource(c, record.source || {});
    if (engineOf(record.source) >= 2) require('./jsonSource2').checkRecordV2(c, record);
    if (errors.length) throw Object.assign(new Error(`${record.id}: ${errors.join('; ')}`), { code: 'RECORD_INVALID' });
}

// ---- the engine -----------------------------------------------------------------

const defaultDeps = () => ({
    read: (url, opts) => {
        const sf = require('../../lib/providers/safeFetch');
        // Engine 2 only: a POST through a reader that cannot send a body would
        // go out as a bodiless request. Refused until safeFetch.read sends one.
        if (opts && opts.method && opts.method !== 'GET' && !sf.read.acceptsBody) {
            return Promise.reject(new Error('POST needs a reader that sends a body'));
        }
        return sf.read(url, opts);
    },
    imdbOf: (type, tmdbId) => require('../../utils/tmdb').resolveImdbId(type, tmdbId),
    // Engine 2: {title} {year}. TMDB title (film) or name (series), first 4 of the date.
    titleInfo: async (type, tmdbId) => {
        const d = await require('../../utils/tmdb').getDetails(type === 'movie' ? 'movie' : 'tv', tmdbId);
        if (!d) return null;
        return { title: (type === 'movie' ? d.title : d.name) || null, year: String((type === 'movie' ? d.release_date : d.first_air_date) || '').slice(0, 4) || null };
    },
    // Engine 2: source.secrets values, from env PROVIDER_SECRET_<REF>. Never logged.
    secret: (ref) => process.env[`PROVIDER_SECRET_${ref}`] || null,
    runtimeMinutes: (tmdbId) => require('../../lib/selfheal/proof').runtimeMinutes(tmdbId),
    cachedTags: (url) => require('../../lib/media/mp4AudioProbe').cachedAudioTracks(url),
    probeLater: (id, tmdbId, cold) => require('../../lib/media/languagesLater').later(id, tmdbId, async () => {
        const { probeAudioTracks } = require('../../lib/media/mp4AudioProbe');
        const changed = [];
        await Promise.all(cold.map(async ({ row, url }) => {
            const tags = shapeTags(await probeAudioTracks(url, {}).catch(() => null));
            if (!tags) return;
            row.audio = tags.audio.map((a) => ({ ...a, name: 'Original' }));
            if (tags.languages.length) { row.languages = tags.languages; row.languageSource = 'mp4-tag'; }
            changed.push(row);
        }));
        return changed;
    }),
    now: () => Date.now(),
});

/**
 * The resolver for one record: { resolve, legacy, find, readHost }.
 * opts.deps (merged over the defaults), opts.current() (the live record, read
 * on each call), opts.sandbox (patterns run in the pattern worker), opts.trial.
 */
function create(record, opts = {}) {
    assertRunnable(record);
    const current = () => (typeof opts.current === 'function' && opts.current()) || record;
    const deps = () => ({ ...defaultDeps(), ...(opts.deps || {}) });
    const patternKey = { key: opts.trial ? `${record.id}:trial` : record.id };

    function hook(rec, point) {
        const name = rec.source.hooks && rec.source.hooks[point];
        if (!name) return DEFAULTS[point];
        const fn = hooks.get(point, name);
        if (!fn) throw new Error(`${rec.id}: hook ${point} "${name}" is not registered`);
        return fn;
    }

    function setup(type, season, episode, tmdbId) {
        const rec = current();
        if (rec !== record) assertRunnable(rec);
        const source = rec.source;
        // Engine 1 keeps source.budgetMs / stepTimeoutMs, clamped like limits (docs/provider-engine-spec.md section 1).
        const lim = { ...ENGINE_DEFAULTS, ...(Number.isFinite(source.budgetMs) ? { budgetMs: clampLimit('budgetMs', source.budgetMs) } : {}),
            ...(Number.isFinite(source.stepTimeoutMs) ? { stepTimeoutMs: clampLimit('stepTimeoutMs', source.stepTimeoutMs) } : {}),
            ...require('../../lib/providers/records').runLimits(rec), ...(opts.limits || {}) };
        const d = deps();
        const signal = AbortSignal.timeout(lim.budgetMs);
        const label = rec.label || rec.id;
        const read = async (url, { headers = {}, bytes = false, maxBytes } = {}) => {
            if (!httpsUrl(url)) throw Object.assign(new Error(`refused address: https only (${label})`), { code: 'EBADSCHEME' });
            return d.read(url, { signal, headers, timeoutMs: lim.stepTimeoutMs, ...(bytes ? { bytes: true, maxBytes } : { maxBytes: TEXT_MAX }) });
        };
        const runPattern = async (src, text) => {
            if (opts.sandbox) return require('../../lib/providers/patternSandbox').call('fns', 'firstGroup', [src, 'i', require('../../lib/providers/patternSandbox').cut(text)], patternKey);
            return require('../../lib/providers/patternFns').firstGroup(src, 'i', text);
        };
        const statuses = { ...DEFAULT_STATUSES, ...(source.statuses || {}) };
        const title = { type, season, episode, tmdbId: String(tmdbId) };
        return { rec, source, d, read, label, statuses, title, runPattern, tag: `[${rec.id}]`, desc: `${type} ${tmdbId}${type === 'tv' ? ` S${season}E${episode}` : ''}` };
    }

    /** The finder: { kind, links, subtitles } or { notListed, why }. Throws on a broken or throttled answer. */
    async function find(s, ids) {
        const ctx = { source: s.source, title: s.title, ids, now: s.d.now(), label: s.label, runPattern: s.runPattern };
        const req = await hook(s.rec, 'buildRequest')(ctx);
        if (!req || typeof req.url !== 'string') throw new Error(`${s.label} request could not be built`);
        const res = await s.read(req.url, { headers: req.headers || {} });
        if (s.statuses.notListed.includes(res.status)) return { notListed: true };
        if (s.statuses.throttled.includes(res.status)) throw throttled(s.label, 'request', res);
        if (res.status !== 200) throw Object.assign(new Error(`${s.label} request HTTP ${res.status}`), { status: res.status });
        const text = await hook(s.rec, 'decode')(String(res.text == null ? '' : res.text), ctx);
        if (typeof text !== 'string') throw shapeError(s.label);
        const root = await hook(s.rec, 'extract')(text, ctx);
        if (root == null) return { notListed: true };
        const found = await hook(s.rec, 'pick')(root, ctx);
        if (!found || found.notListed) return { notListed: true, why: found && found.why };
        if (!['files', 'master'].includes(found.kind) || !Array.isArray(found.links)) throw shapeError(s.label);
        const links = found.links.filter((l) => l && httpsLink(l.url));
        if (!links.length) return { notListed: true };
        return { kind: found.kind, links, subtitles: Array.isArray(found.subtitles) ? found.subtitles : [] };
    }

    // A wrong film (the runtime check): every row it found is a `policy` drop,
    // as catalogue-hls counts one. The contract then says not_listed with
    // "our filter kept none of N", and the drop account says dropped-all
    // (no breaker miss). The titleMiss mark stays for older readers.
    function wrongFilm(s, found) {
        const acct = createDropAccount(s.rec.id, { tmdbId: s.title.tmdbId });
        acct.found(found, 'runtime');
        acct.drop('policy', 'runtime', found);
        const summary = acct.summary([]);
        return attach(Object.assign([], { titleMiss: true }), opts.trial ? summary : recordDrops(summary));
    }

    const runtimeOn = (s) => s.title.type === 'movie' && !(s.rec.checks && s.rec.checks.runtime === false);

    async function readFiles(s, found) {
        const headers = { ...(s.source.playbackHeaders || {}) };
        const say = hook(s.rec, 'label');
        const ctx = { source: s.source, title: s.title, label: s.label };
        const originalTags = (link, said) => (said.original ? shapeTags(s.d.cachedTags(link.url)) : null);
        // A hook's answer is data: only these three facts are read, and an
        // original track is never labelled from its name (fileRow).
        const said = (await Promise.all(found.links.map((l) => say(l, ctx)))).map((x) => ({
            original: Boolean(x && x.original),
            audioName: String((x && x.audioName) || 'Unknown').slice(0, 40),
            language: x && typeof x.language === 'string' ? x.language : null,
        }));
        const rows = found.links.map((l, i) => fileRow(s.rec, l, said[i], found.subtitles, originalTags(l, said[i]), headers));
        if (!rows.length) return Object.assign([], { notListed: true });
        // One head read proves the files are there and, for a film, the right one:
        // the best Telugu file first, else the best file.
        const pick = [...rows].sort((a, b) => Number(b.languages.includes('Telugu')) - Number(a.languages.includes('Telugu')) || heightOf(b) - heightOf(a))[0];
        let head;
        try {
            head = await s.read(pick.url, { bytes: true, maxBytes: HEAD_BYTES + 1, headers: { ...headers, Range: `bytes=0-${HEAD_BYTES}` } });
        } catch (e) {
            throw new Error(`${s.label} file unreachable (${String(e && e.message).slice(0, 60)})`);
        }
        if (s.statuses.throttled.includes(head.status)) throw throttled(s.label, 'file', head);
        if (head.status !== 200 && head.status !== 206) throw new Error(`${s.label} file HTTP ${head.status}`);
        const bytes = Buffer.isBuffer(head.bytes) ? head.bytes : Buffer.from(head.bytes || []);
        if (!/ftyp/.test(bytes.subarray(0, 64).toString('latin1'))) throw new Error(`${s.label} file not mp4`);
        if (runtimeOn(s)) {
            const { mp4Seconds } = require('../../lib/selfheal/proof');
            const { runtimeVerdict } = require('../../lib/selfheal/canary');
            const seconds = mp4Seconds(bytes);
            const want = await s.d.runtimeMinutes(s.title.tmdbId).catch(() => null);
            if (runtimeVerdict(seconds, want) === 'mismatch') {
                console.log(`${s.tag} wrong film ${s.title.tmdbId}: file ${Math.round(seconds / 60)}m vs TMDB ${want}m; rows dropped`);
                return wrongFilm(s, rows.length);
            }
        }
        const cold = rows.map((row, i) => ({ row, url: found.links[i].url })).filter((x, i) => said[i].original && s.d.cachedTags(found.links[i].url) === undefined);
        if (cold.length) s.d.probeLater(s.rec.id, s.title.tmdbId, cold);
        console.log(`${s.tag} ${s.desc}: ${rows.length} file(s) ` + rows.map((r) => `${r.quality}:${r.languages.join('/') || 'und'}`).join(','));
        return rows;
    }

    async function readMaster(s, found, refind) {
        const headers = { ...(s.source.playbackHeaders || {}) };
        const hosts = (s.rec.hostRoutes || []).map((h) => h.host).filter(Boolean);
        let master = null;
        for (let attempt = 0; attempt < 2; attempt++) {
            const url = found.links[0].url;
            const host = new URL(url).hostname;
            if (hosts.length && !hosts.includes(host)) console.log(`${s.tag} master on a new host ${host} for ${s.desc}`);
            master = await s.read(url, { headers });
            // An expired link from the finder: one fresh finder answer, then stop.
            if (!s.statuses.expired.includes(master.status) || attempt === 1) break;
            console.log(`${s.tag} master ${master.status} for ${s.desc}: finder read again for a fresh link`);
            found = await refind();
            if (found.notListed) return Object.assign([], { notListed: true });
        }
        if (s.statuses.throttled.includes(master.status)) throw throttled(s.label, 'master', master);
        if (master.status !== 200) throw Object.assign(new Error(`${s.label} master HTTP ${master.status}`), { status: master.status });
        const masterUrl = found.links[0].url;
        const row = tagged.rowFromMaster(master.text, masterUrl, { provider: s.rec.id, display: s.label, headers, subtitles: found.subtitles });
        if (!row) throw new Error(`${s.label} master has no variants`);
        if (runtimeOn(s)) {
            const want = await s.d.runtimeMinutes(s.title.tmdbId).catch(() => null);
            const rc = await tagged.runtimeCheck(master.text, masterUrl, want, (u) => s.read(u, { headers }));
            if (rc.verdict === 'mismatch') {
                console.log(`${s.tag} wrong film ${s.title.tmdbId}: ${Math.round(rc.seconds / 60)}m vs TMDB ${want}m; row dropped`);
                return wrongFilm(s, 1);
            }
            if (rc.seconds) console.log(`${s.tag} ${s.desc} runtime ${Math.round(rc.seconds / 60)}m vs TMDB ${want || '-'}m (${rc.verdict})`);
        }
        console.log(`${s.tag} ${s.desc}: 1 master ${row.quality} audio=${row.languages.join('/') || 'und'}`);
        return [row];
    }

    /** The host read for a finder's answer. `refind` gives a fresh answer once on an expired link. */
    function readHost(s, found, refind) {
        return found.kind === 'master' ? readMaster(s, found, refind) : readFiles(s, found);
    }

    /** The older form: an array with marks, or a throw. */
    let engine2 = null;
    async function legacy(tmdbId, mediaType = 'movie', season = null, episode = null) {
        if (engineOf(current().source) >= 2) {
            engine2 = engine2 || require('./jsonSource2').createV2({ record, current, deps, opts, patternKey });
            return engine2.legacy(tmdbId, mediaType, season, episode);
        }
        const type = mediaType === 'movie' ? 'movie' : 'tv';
        const accepts = current().source.accepts || {};
        if (!accepts[type]) return Object.assign([], { notListed: true });
        if (type === 'tv' && !(season && episode)) return Object.assign([], { notListed: true });
        const s = setup(type, season, episode, tmdbId);
        const ids = { tmdb: String(tmdbId), imdb: null };
        if (accepts.id === 'imdb') {
            ids.imdb = await s.d.imdbOf(type, tmdbId).catch(() => null);
            if (!ids.imdb) { console.log(`${s.tag} no IMDb id for ${s.desc}`); return Object.assign([], { notListed: true }); }
        }
        const found = await find(s, ids);
        if (found.notListed) {
            if (found.why) console.log(`${s.tag} not listed ${s.desc}: ${found.why}`);
            return Object.assign([], { notListed: true });
        }
        return readHost(s, found, () => find(s, ids));
    }

    const resolve = fromLegacy(legacy);
    return { resolve, legacy, find, readHost, setup };
}

// Shared with jsonSource2.js (engine 2). Not a public interface.
const _internal = { at, pathFor, firstOf, httpsUrl, httpsLink, rscText, objectAt, shapeError, subtitlesOf, shapeTags, fileRow, heightOf, throttled,
    FORBIDDEN, PATH, HEAD_BYTES, TEXT_MAX, FILES_MAX, keepFiles, DEFAULT_STATUSES, LIMIT_RANGE, clampLimit, engineOf, isObj, defaultDeps };

module.exports = { create, checkSource, assertRunnable, at, rscText, objectAt, subtitlesOf, shapeTags, ENGINE_VERSION, ENGINE_DEFAULTS, DEFAULTS, _internal };
