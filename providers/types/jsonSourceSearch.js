'use strict';
/**
 * Engine 3 wave 3 steps: a title found through a catalogue search API whose
 * answers are sealed bodies. Each step is general and opt-in per record; no
 * server name belongs here. The flow (jsonSourceFlow.js, jsonSourceBlocks.js) calls
 * these; the checks and settings live in jsonSourceSearchCheck.js (`searchKeys`).
 *
 *   decode.body            the decode hook reads each find answer's whole body
 *   find.retry.on [list]   'reset', 'network', '5xx', 'empty' (an HTTP 200 with an empty body): the try again rule per find request
 *   find.cacheMs           good answers of the named steps are kept per address
 *   find.titleSearch.match 'closest': one search per spelling, the closest row of the
 *                          wanted kinds; a miss moves to the next spelling
 *   find.titleSearch.seasonWord   "<title> <word> <n>" is asked first for season n > 1
 *   pageProof.idCrossCheck the chosen row's title and year must give the title's IMDb id
 *   pageProof.seasonName   a row whose title names another season is not this title
 *   ids.absoluteEpisode    the episode item of a step's list, by absolute number when the
 *                          row is the whole series
 *   media.noRead           rows are the listed links as they are: no master or file read
 *   late.lastGood          an answer status (404) serves the title's last good rows, else
 *                          the title is asked once more after retryMs
 */
const crypto = require('crypto');
const P = require('./jsonSourceParts');
const hooks = require('./jsonSourceHooks');

const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const sleep = (ms, signal) => new Promise((resolve) => {
    if (!ms) return resolve();
    const t = setTimeout(resolve, ms);
    if (signal) signal.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
});
const pinned = (s) => Boolean(s.d.pinnedBase && s.d.pinnedBase(s.rec.id));
const hash = (v) => crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex');

// ---- decode.body, find.retry.on, find.cacheMs ---------------------------------------------

const ANSWERS = new Map();
const ANSWERS_MAX = 500;

// decode.keyPart (wave 4, P0b D2): the config field value, read once per title (heal > remote > built-in > record).
const KEY_PARTS = new WeakMap();
function keyPartValue(s, field) {
    if (!KEY_PARTS.has(s.run)) {
        const fallback = isObj(s.rec.config) ? s.rec.config[field] : undefined;
        const v = s.d.healValue ? s.d.healValue(s.rec.id, field, fallback) : fallback;
        KEY_PARTS.set(s.run, typeof v === 'string' ? v : '');
    }
    return KEY_PARTS.get(s.run);
}

function bodyCtx(s, st) {
    const spec = s.run.blocks.decode;
    const ctx = {
        source: s.source, title: s.title, label: s.label, now: s.now, secretNames: spec.secrets.slice(),
        secret: (name) => {
            if (!spec.secrets.includes(name)) throw new Error(`${s.label} secret ${name} is not listed in decode.secrets`);
            return st.secretOf(name);
        },
    };
    // decode.keyPart (P0b D2): the title's values (read only) and the one config field the record names.
    if (spec.keyPart) {
        ctx.values = Object.freeze({ ...st.values });
        ctx.config = (field) => {
            if (field !== spec.keyPart.field) throw new Error(`${s.label} config ${String(field).slice(0, 40)} is not decode.keyPart.field`);
            return keyPartValue(s, field);
        };
    }
    return ctx;
}

/** decode.body: the hook turns the whole body into a JSON value; the answer then reads as that JSON. */
function bodyDecoded(s, st, res) {
    const spec = s.run.blocks.decode;
    const fn = hooks.getBlock('decode', spec.hook);
    if (!fn) throw new Error(`${s.rec.id}: decode hook "${spec.hook}" is not registered`);
    let value;
    try { value = fn(String(res.text == null ? '' : res.text), bodyCtx(s, st)); } catch (e) {
        const out = new Error(`${s.rec.id}: ${P.clean(s.rec, String(e && e.message), s.d).slice(0, 120)}`);
        if (e && e.notCiphertext) out.notCiphertext = true;
        if (e && e.keyError) out.keyError = true;
        throw out;
    }
    return { ...res, text: JSON.stringify(value) };
}

/** find.retry.on 'empty': an HTTP 200 answer whose body is empty or only white space. */
function emptyAnswer(res) {
    return Boolean(res && res.status === 200 && !String(res.text == null ? '' : res.text).trim());
}

function retryable(r, e) {
    if (!e || e.notCiphertext || e.keyError || e.hookCrash) return false;
    if (e.code === 'ECONNRESET' || (e.cause && e.cause.code === 'ECONNRESET')) return r.on.includes('reset') || r.on.includes('network');
    return r.on.includes('network');
}

function answerKey(s, st, step, req) {
    const c = s.run.blocks.searchKeys.cacheMs;
    if (!c || !c.steps.includes(step.name) || pinned(s) || (req.method && req.method !== 'GET')) return null;
    const d = s.run.blocks.decode;
    const secrets = d && s.run.blocks.searchKeys.bodyDecode ? d.secrets.map((n) => st.secretOf(n)) : [];
    return hash([s.rec.id, req.url, secrets]);
}

/**
 * One find request with the wave 3 rules: a kept answer first (find.cacheMs), then the
 * read, tried again on the find.retry.on list, the body decoded (decode.body). Only an
 * answer that decoded is kept. readOnce is the engine's own step read.
 */
async function stepAnswer(s, st, step, req, readOnce) {
    const w = s.run.blocks.searchKeys;
    const key = answerKey(s, st, step, req);
    if (key) {
        const hit = ANSWERS.get(key);
        if (hit && s.d.now() - hit.at <= w.cacheMs.ms) return { ...hit.res };
        if (hit) ANSWERS.delete(key);
    }
    const r = w.retry;
    for (let n = 0; ; n++) {
        let res = null; let err = null;
        let empty = false;
        try {
            res = await readOnce();
            empty = Boolean(r && r.on.includes('empty') && n < r.times && emptyAnswer(res));
            if (!empty && res && res.status === 200 && w.bodyDecode) res = bodyDecoded(s, st, res);
        } catch (e) { err = e; }
        const again = r && n < r.times && !(s.signal && s.signal.aborted)
            && (err ? retryable(r, err) : empty || Boolean(res && res.status >= 500 && r.on.includes('5xx')));
        if (!again) {
            if (err) throw err;
            if (key && res.status === 200) {
                if (ANSWERS.size >= ANSWERS_MAX) ANSWERS.delete(ANSWERS.keys().next().value);
                ANSWERS.set(key, { at: s.d.now(), res: { ...res } });
            }
            return res;
        }
        console.warn(`${s.tag} ${step.name} try ${n + 1} failed: ${err ? P.clean(s.rec, String(err.message), s.d).slice(0, 80) : empty ? 'empty answer' : `HTTP ${res.status}`}`);
        await sleep(r.delayMs * (r.growth === 'linear' ? n + 1 : 1), s.signal);
    }
}

// ---- find.titleSearch.match 'closest', seasonWord, pageProof.idCrossCheck ---------------------

/** "RRR (2022)" -> { title: 'RRR', year: 2022 }; no trailing "(YYYY)" -> { title, year: null }. */
function splitTitleYear(value) {
    const t = String(value == null ? '' : value);
    const m = /^(.*\S)\s+\((\d{4})\)\s*$/.exec(t);
    return m ? { title: m[1], year: parseInt(m[2], 10) } : { title: t, year: null };
}

/** The closest row of the wanted kinds (utils/titleMatch findBestMatch), or null. */
function closest(s, list, keyword, year, season) {
    const ts = s.run.blocks.titleSearch;
    const m = s.run.blocks.searchKeys.match;
    const type = s.title.type;
    const want = type === 'tv' ? 'series' : 'movie';
    const kinds = m.kinds && Array.isArray(m.kinds[type]) ? m.kinds[type] : null;
    const rows = list.filter(isObj).filter((r) => !kinds || kinds.includes(String(P.at(r, m.kind) == null ? '' : P.at(r, m.kind)).toLowerCase()));
    if (!rows.length) return null;
    const slack = ts.yearSlack || 0;
    const cands = rows.map((r) => ({ r, split: splitTitleYear(P.at(r, ts.title)) }))
        .filter(({ split }) => !split.year || !year || Math.abs(split.year - Number(year)) <= slack)
        .map(({ r, split }) => ({ title: split.title, year: (ts.year ? parseInt(P.at(r, ts.year), 10) : NaN) || undefined, type: want, season: season ?? undefined, raw: r }));
    const { best } = require('../../utils/titleMatch').findBestMatch({ title: keyword, year: year ?? undefined, type: want, season: season ?? undefined }, cands);
    return best ? best.raw : null;
}

/**
 * find.titleSearch with match 'closest': the step once per spelling (seasonWord first for
 * season n > 1); a spelling whose answer has no close row, or whose status is in emptyOn,
 * moves to the next one. Then pageProof.idCrossCheck. runStep is the flow's step reader.
 */
async function titleSearch(s, ids, st, step, last, runStep) {
    const ts = s.run.blocks.titleSearch;
    const w = s.run.blocks.searchKeys;
    const tm = require('../../utils/titleMatch');
    const title = ids.title;
    const season = s.title.season || 1;
    const spellings = isObj(ts.spellings) ? tm.searchSpellings(title, ts.spellings.withYear === true ? { year: ids.year } : {}) : [title];
    if (w.seasonWord && s.title.type === 'tv' && season > 1) spellings.unshift(`${title} ${w.seasonWord} ${season}`);
    const year = ids.year ? Number(ids.year) : null;
    for (const spelling of spellings) {
        const kwYear = spelling !== title && season > 1 ? null : year;
        let item = null;
        const choose = (root) => {
            const list = P.at(root, ts.list);
            item = closest(s, Array.isArray(list) ? list : [], spelling, kwYear, season);
            return item ? { item } : { empty: true };
        };
        let r;
        ids.title = spelling;
        try {
            r = await runStep(s, ids, st, step, { last, choose });
        } catch (e) {
            if (e && w.match.emptyOn.includes(e.status)) continue;
            throw e;
        } finally { ids.title = title; }
        if (r.empty) continue;
        if (r.notListed) return r;
        st.searchItem = item;
        console.log(`${s.tag} closest title "${String(P.at(item, ts.title)).slice(0, 60)}" for "${spelling.slice(0, 60)}"`);
        if (w.idCrossCheck) {
            const miss = await idCrossCheck(s, ids, item);
            if (miss) return miss;
        }
        return r;
    }
    return P.notListed('no search results');
}

/** pageProof.idCrossCheck: the row's own title and year, looked up on TMDB, must give this title's IMDb id. */
async function idCrossCheck(s, ids, item) {
    const ts = s.run.blocks.titleSearch;
    const imdb = await imdbOf(s, ids);
    if (!imdb || !String(imdb).startsWith('tt')) return null;
    const split = splitTitleYear(P.at(item, ts.title));
    const rowYear = ts.year ? P.at(item, ts.year) : null;
    const year = rowYear ? parseInt(rowYear, 10) : (split.year || undefined);
    const idOfTitle = s.d.idOfTitle || ((t, y, kind) => require('../../utils/tmdbTitleToImdb').tmdbTitleToImdbId(t, y, kind));
    const resolved = await Promise.resolve().then(() => idOfTitle(split.title, Number.isFinite(year) ? year : undefined, s.title.type === 'tv' ? 'series' : 'movie')).catch(() => null);
    if (resolved && resolved !== imdb) return P.notListed(`id cross-check: the row is ${resolved}, not ${imdb}`);
    return null;
}

async function imdbOf(s, ids) {
    if (ids.imdb) return ids.imdb;
    if (ids.imdbAsked) return ids.imdbAsked.value;
    const value = await s.d.imdbOf(s.title.type, ids.tmdb);
    ids.imdbAsked = { value: value || null };
    return value || null;
}

// ---- ids.absoluteEpisode, pageProof.seasonName -------------------------------------------

/** True when this step picks its item by ids.absoluteEpisode. */
const picksEpisode = (s, step) => Boolean(s.run && s.run.blocks.searchKeys && s.run.blocks.searchKeys.absoluteEpisode && s.run.blocks.searchKeys.absoluteEpisode.step === step.name);

async function absoluteNumber(imdb, season, episode) {
    if (season <= 1) return episode;
    const perSeason = await require('../../utils/cinemetaEpisodes').getEpisodesPerSeason(imdb);
    if (perSeason.length < season - 1) return null;
    let offset = 0;
    for (let n = 0; n < season - 1; n++) {
        const count = perSeason[n] ?? 0;
        if (count === 0) return null;
        offset += count;
    }
    return offset + episode;
}

/** The episode item of the step's list: { item } or not listed. A film takes the first item. */
async function pickEpisode(s, ids, st, root) {
    const w = s.run.blocks.searchKeys;
    const a = w.absoluteEpisode;
    const list = P.at(root, a.list);
    if (!Array.isArray(list) || !list.length) return P.notListed(`no episodes in ${a.step}`);
    if (s.title.type === 'movie') return list[0] != null ? { item: list[0] } : P.notListed('no episode');
    const num = (e) => parseInt(isObj(e) ? P.at(e, a.number) : undefined, 10);
    const season = s.title.season || 1;
    const episode = s.title.episode || 1;
    const name = String(st.searchItem && s.run.blocks.titleSearch ? P.at(st.searchItem, s.run.blocks.titleSearch.title) ?? '' : '');
    let forSeason = season === 1;
    if (w.seasonName) {
        const word = (w.seasonWord || 'season').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const any = new RegExp(`\\b${word}\\s+(\\d+)\\b`, 'i').exec(name);
        if (season > 1 && any && parseInt(any[1], 10) !== season) return P.notListed('the row names another season');
        forSeason = forSeason || new RegExp(`\\b${word}\\s+${season}\\b`, 'i').test(name);
    }
    let item = null;
    if (forSeason) item = list.find((e) => num(e) === episode) ?? null;
    else {
        const imdb = await imdbOf(s, ids);
        const abs = imdb ? await absoluteNumber(imdb, season, episode) : null;
        if (abs !== null) item = list.find((e) => num(e) === abs) ?? null;
    }
    return item ? { item } : P.notListed(`episode not found (S${season}E${episode})`);
}

// ---- media.noRead -----------------------------------------------------------------------

function qualityWord(q) {
    if (!q) return 'Auto';
    const t = String(q).toLowerCase();
    if (t === 'auto') return 'Auto';
    if (t.includes('2160') || t.includes('4k') || t.includes('uhd')) return '2160p';
    for (const h of ['1440', '1080', '720', '480', '360']) if (t.includes(h)) return `${h}p`;
    return 'Auto';
}

/**
 * media.noRead: the found answer as rows, no read. Each listed item with a url is a row
 * (first of a url kept); the subtitles are the listed items that have both url and label.
 * No item: plain no rows (`plainEmpty`), as an answer with an empty list.
 */
function listedFound(s, st, root, answerUrl) {
    const nr = s.run.blocks.searchKeys.noRead;
    const type = s.title.type;
    const fields = s.source.fields || {};
    const list = P.at(root, P.pathFor(fields.list, type));
    const subtitles = [];
    if (nr.subtitles) {
        for (const t of P.at(root, nr.subtitles.list) || []) {
            if (!isObj(t)) continue;
            const url = P.at(t, nr.subtitles.url); const label = P.at(t, nr.subtitles.label);
            if (url && label) subtitles.push({ url, lang: label });
        }
    }
    const links = [];
    for (const src of Array.isArray(list) ? list : []) {
        if (!isObj(src)) continue;
        const url = P.at(src, P.pathFor(fields.url, type));
        if (!url || links.some((l) => l.url === url)) continue;
        links.push({ url, quality: qualityWord(P.at(src, P.pathFor(fields.quality, type))), label: nr.label ? P.at(src, nr.label) : null, kind: nr.kind ? P.at(src, nr.kind) : null });
    }
    if (!links.length) return { plainEmpty: true };
    const ts = s.run.blocks.titleSearch;
    const shown = st.searchItem && ts ? String(P.at(st.searchItem, ts.title) ?? '') : s.label;
    return { kind: 'files', listed: true, links, subtitles, proof: 'title', answerUrl, shown };
}

/** The rows of a listedFound answer (after the engine's secret screen). */
function listedRows(s, found, headers) {
    return found.links.map((l) => {
        const kind = l.kind;
        return {
            name: `${s.label}${l.label ? ` | ${l.label}` : ''}`,
            title: `${found.shown}\n${l.quality} · ${String(kind ?? 'HLS').toUpperCase()}`,
            url: l.url, quality: l.quality, provider: s.label,
            container: String(kind || 'hls').toLowerCase() === 'hls' ? 'hls' : (kind || null),
            languages: [], audio: [], size: null, headers: { ...headers },
            ...(found.subtitles.length ? { subtitles: found.subtitles.map((x) => ({ ...x })) } : {}),
        };
    });
}

// ---- late.lastGood ----------------------------------------------------------------------

const LAST_GOOD = new Map();

function lastGoodKey(rec, d, args) {
    const [tmdbId, mediaType, season, episode] = args;
    let base = rec.source && rec.source.base;
    try { base = require('../../utils/upstreamBase').getBase(rec.id, base) || base; } catch { /* the record's own base */ }
    return `${hash([rec.id, base, P.secretValuesOf(rec, d)])}:${mediaType}:${tmdbId}:${season ?? ''}:${episode ?? ''}`;
}

/**
 * late.lastGood around one title run. Good rows are kept per title (capped by their own
 * link expiry). A run that throws a status in `on`: the kept rows if any, else one more
 * run after retryMs; when that also throws it from the last request step, the error is
 * marked titleEmpty (a title miss: no host streak, no breaker count, never cached empty).
 */
async function withLastGood(rec, d, lg, args, run) {
    const urlExpiry = require('../../lib/urlExpiry');
    const key = lastGoodKey(rec, d, args);
    const isPinned = Boolean(d.pinnedBase && d.pinnedBase(rec.id));
    const keep = (rows) => {
        if (isPinned || !Array.isArray(rows) || !rows.length) return;
        LAST_GOOD.delete(key);
        if (LAST_GOOD.size >= lg.max) LAST_GOOD.delete(LAST_GOOD.keys().next().value);
        LAST_GOOD.set(key, { rows, until: Date.now() + urlExpiry.cappedTtlMs(lg.ms, rows) });
    };
    try {
        const rows = await run();
        keep(rows);
        return rows;
    } catch (err) {
        if (!err || !lg.on.includes(err.status) || isPinned) throw err;
        const hit = LAST_GOOD.get(key);
        if (hit && (Date.now() > hit.until || urlExpiry.anyStreamExpired(hit.rows))) LAST_GOOD.delete(key);
        else if (hit) {
            console.log(`[${rec.id}] last good served after HTTP ${err.status} (${hit.rows.length} rows)`);
            return hit.rows.map((r) => ({ ...r }));
        }
        console.log(`[${rec.id}] HTTP ${err.status}, no last good; asking once more in ${lg.retryMs}ms`);
        await sleep(lg.retryMs);
        let rows;
        try { rows = await run(); } catch (again) {
            const steps = Array.isArray(rec.source.requests) ? rec.source.requests : [];
            const lastStep = steps.length ? steps[steps.length - 1].name : null;
            if (again && lg.on.includes(again.status) && lastStep && String(again.message).includes(` ${lastStep} HTTP ${again.status}`)) {
                again.titleEmpty = true;
                console.log(`[${rec.id}] ${lastStep} HTTP ${again.status} after the second ask: title miss`);
            }
            throw again;
        }
        keep(rows);
        return rows;
    }
}

function _reset() { ANSWERS.clear(); LAST_GOOD.clear(); }

/**
 * {heal.<name>} (source.heal.fields): the record's config field, read per request (heal, then remote,
 * then built-in, then the record's own config block). shape 'origin': an http(s) scheme and host, an
 * optional port, trailing slashes cut. A value that fails the shape check is ignored for the record's
 * own config value; null when that fails too (the template's blank-value error).
 */
const ORIGIN = /^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?\/*$/;
function healedField(s, name) {
    const spec = s.source.heal && s.source.heal.fields && s.source.heal.fields[name];
    if (!spec) return null;
    const own = s.rec && s.rec.config ? s.rec.config[name] : undefined;
    let v = null;
    try { v = s.d.healValue ? s.d.healValue(s.rec.id, name, own) : own; } catch { v = null; }
    const shaped = (x) => (typeof x === 'string' && ORIGIN.test(x.trim()) ? x.trim().replace(/\/+$/, '') : null);
    return shaped(v) || shaped(own);
}

/**
 * P0b D7 {config.<field>.<key>} (source.configFields): key `key` of the record's config field, read per
 * request (deps.healValue: heal, then remote, then built-in, then the record's own config block). Text that
 * matches the key's rule is used; anything else (no such key, not text, too long, no match, a read that
 * throws) gives the key's fallback. Never logged: it goes into a find request address only, and an engine
 * error never holds a request address.
 */
const RULES = new Map();
function configValue(s, name) {
    const [field, key] = name.split('.');
    const keys = s.source.configFields && s.source.configFields[field];
    const spec = keys && Object.prototype.hasOwnProperty.call(keys, key) ? keys[key] : null;
    if (!spec) return null;
    if (!RULES.has(spec.rule)) RULES.set(spec.rule, new RegExp(spec.rule));
    const own = s.rec && s.rec.config ? s.rec.config[field] : undefined;
    let v = null;
    try { v = s.d.healValue ? s.d.healValue(s.rec.id, field, own) : own; } catch { v = null; }
    const x = v && typeof v === 'object' && !Array.isArray(v) && Object.prototype.hasOwnProperty.call(v, key) ? v[key] : undefined;
    const { CONFIG_VALUE_MAX } = require('./jsonSourceBlocksCheck');
    return typeof x === 'string' && x.length <= CONFIG_VALUE_MAX && RULES.get(spec.rule).test(x) ? x : spec.fallback;
}

/** Tests: the find cache as kept ({ key, res } per entry). */
const _kept = () => [...ANSWERS.entries()].map(([key, v]) => ({ key, res: v.res }));

module.exports = { configValue, _kept, healedField, stepAnswer, titleSearch, picksEpisode, pickEpisode, listedFound, listedRows, withLastGood, splitTitleYear, qualityWord, _reset };
