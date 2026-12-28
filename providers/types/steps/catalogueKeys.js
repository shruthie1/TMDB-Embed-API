'use strict';
// Step part "catalogue": the checks and the settings of its record keys (DESIGN 2.2, 2.5).
// Keys (all opt-in; a record that writes none of them runs as before):
//   find.titleSearch.catalogue { keyword, details, yearPath, yearSlack, unwrap, idPaths }
//     (the search step and its row list are the engine's find.titleSearch.step and .list)
//   find.titleSearch.otherNames { movieOnly }
//   find.seasonAsItem { list, number, itemField, episodes: { list, number, id } }
//   pageProof.tieBreak { max, durationPath, countriesPath, languagePath, movieOnly }
//   decode.body.dataField, decode.body.bigIds (read by the hook decrypt.aesCbcSessionKey)
//   late.lateRows { keepMs, titlesMax }
//   lengthProof.catalogueLanguage { path, movieOnly }
// No server names here.

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const has = (o, k) => isObj(o) && Object.prototype.hasOwnProperty.call(o, k);
const intIn = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
const PATH = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)*$/;
const FIELD = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/;
const PARAM = /^[A-Za-z][A-Za-z0-9_]{0,29}$/;
const HOOK = 'decrypt.aesCbcSessionKey';
// The values findTitle gives: the search word as query text, the chosen item and its episode.
const VALUES = Object.freeze({ keyword: 'keyword', item: 'item', episode: 'episode' });

const sub = (o, ...ks) => ks.reduce((x, k) => (isObj(x) ? x[k] : undefined), o);

/** Every key of this part, read from the record as written (absent = undefined). */
function keysOf(src) {
    return {
        catalogue: sub(src, 'find', 'titleSearch', 'catalogue'),
        otherNames: sub(src, 'find', 'titleSearch', 'otherNames'),
        season: sub(src, 'find', 'seasonAsItem'),
        tieBreak: sub(src, 'pageProof', 'tieBreak'),
        dataField: sub(src, 'decode', 'body', 'dataField'),
        bigIds: sub(src, 'decode', 'body', 'bigIds'),
        late: sub(src, 'late', 'lateRows'),
        catalogueLanguage: sub(src, 'lengthProof', 'catalogueLanguage'),
    };
}

const only = (c, at, o, allowed) => { for (const k of Object.keys(o)) if (!allowed.includes(k)) c.err(`${at}.${k}`, `unknown key (${allowed.join(', ')})`); };
const path = (c, at, v) => { if (typeof v !== 'string' || !PATH.test(v)) c.err(at, 'a dotted path'); };
const flag = (c, at, v) => { if (v !== undefined && typeof v !== 'boolean') c.err(at, 'true or false'); };
const stepNames = (src) => (Array.isArray(src.requests) ? src.requests.map((r) => r && r.name) : []);

function checkCatalogue(c, src, k) {
    const at = 'source.find.titleSearch.catalogue';
    const v = k.catalogue;
    if (!isObj(v)) return c.err(at, 'an object { keyword, details, yearPath, yearSlack, unwrap, idPaths }');
    only(c, at, v, ['keyword', 'details', 'yearPath', 'yearSlack', 'unwrap', 'idPaths']);
    if (typeof v.keyword !== 'string' || !PARAM.test(v.keyword)) c.err(`${at}.keyword`, 'a query parameter name');
    if (!stepNames(src).includes(v.details)) c.err(`${at}.details`, 'names a step in requests');
    if (v.yearPath !== undefined) path(c, `${at}.yearPath`, v.yearPath);
    if (v.yearSlack !== undefined && !intIn(v.yearSlack, 0, 2)) c.err(`${at}.yearSlack`, 'a whole number 0 to 2');
    if (v.unwrap !== undefined && (typeof v.unwrap !== 'string' || !FIELD.test(v.unwrap))) c.err(`${at}.unwrap`, 'a field name');
    if (!Array.isArray(v.idPaths) || !v.idPaths.length || v.idPaths.length > 4) c.err(`${at}.idPaths`, '1 to 4 dotted paths');
    else v.idPaths.forEach((p, i) => path(c, `${at}.idPaths.${i}`, p));
}

function checkOthers(c, k) {
    const at = 'source.find.titleSearch.otherNames';
    if (!isObj(k.otherNames)) return c.err(at, 'an object { movieOnly }');
    only(c, at, k.otherNames, ['movieOnly']);
    flag(c, `${at}.movieOnly`, k.otherNames.movieOnly);
}

function checkSeason(c, k) {
    const at = 'source.find.seasonAsItem';
    const v = k.season;
    if (!isObj(v)) return c.err(at, 'an object { list, number, itemField, episodes }');
    only(c, at, v, ['list', 'number', 'itemField', 'episodes']);
    for (const n of ['list', 'number', 'itemField']) path(c, `${at}.${n}`, v[n]);
    const e = v.episodes;
    if (!isObj(e)) return c.err(`${at}.episodes`, 'an object { list, number, id }');
    only(c, `${at}.episodes`, e, ['list', 'number', 'id']);
    for (const n of ['list', 'number', 'id']) path(c, `${at}.episodes.${n}`, e[n]);
}

function checkTieBreak(c, k) {
    const at = 'source.pageProof.tieBreak';
    const v = k.tieBreak;
    if (!isObj(v)) return c.err(at, 'an object { max, durationPath, countriesPath, languagePath, movieOnly }');
    only(c, at, v, ['max', 'durationPath', 'countriesPath', 'languagePath', 'movieOnly']);
    if (v.max !== undefined && !intIn(v.max, 2, 8)) c.err(`${at}.max`, 'a whole number 2 to 8');
    for (const n of ['durationPath', 'countriesPath', 'languagePath']) path(c, `${at}.${n}`, v[n]);
    flag(c, `${at}.movieOnly`, v.movieOnly);
}

function checkLate(c, k) {
    const at = 'source.late.lateRows';
    const v = k.late;
    if (!isObj(v)) return c.err(at, 'an object { keepMs, titlesMax }');
    only(c, at, v, ['keepMs', 'titlesMax']);
    if (!intIn(v.keepMs, 1000, 3600000)) c.err(`${at}.keepMs`, 'whole milliseconds 1000 to 3600000');
    if (!intIn(v.titlesMax, 1, 5000)) c.err(`${at}.titlesMax`, 'a whole number 1 to 5000');
}

function checkLanguage(c, k) {
    const at = 'source.lengthProof.catalogueLanguage';
    const v = k.catalogueLanguage;
    if (!isObj(v)) return c.err(at, 'an object { path, movieOnly }');
    only(c, at, v, ['path', 'movieOnly']);
    path(c, `${at}.path`, v.path);
    flag(c, `${at}.movieOnly`, v.movieOnly);
}

/** Checks of this part's keys on the record as written. */
function checkKeys(src, c) {
    if (!isObj(src)) return;
    const k = keysOf(src);
    if (k.catalogue !== undefined) checkCatalogue(c, src, k);
    const needsCatalogue = (name, at) => { if (k[name] !== undefined && k.catalogue === undefined) c.err(at, 'only with find.titleSearch.catalogue'); };
    if (k.otherNames !== undefined) { checkOthers(c, k); needsCatalogue('otherNames', 'source.find.titleSearch.otherNames'); }
    if (k.season !== undefined) { checkSeason(c, k); needsCatalogue('season', 'source.find.seasonAsItem'); }
    if (k.tieBreak !== undefined) { checkTieBreak(c, k); needsCatalogue('tieBreak', 'source.pageProof.tieBreak'); }
    if (k.catalogueLanguage !== undefined) { checkLanguage(c, k); needsCatalogue('catalogueLanguage', 'source.lengthProof.catalogueLanguage'); }
    if (k.late !== undefined) checkLate(c, k);
    const hook = sub(src, 'decode', 'hook');
    if (k.dataField !== undefined) {
        if (typeof k.dataField !== 'string' || !FIELD.test(k.dataField)) c.err('source.decode.body.dataField', 'a field name');
        if (hook !== HOOK) c.err('source.decode.body.dataField', `only with decode.hook ${HOOK}`);
    }
    if (k.bigIds !== undefined) {
        if (k.bigIds !== true) c.err('source.decode.body.bigIds', 'true');
        if (hook !== HOOK) c.err('source.decode.body.bigIds', `only with decode.hook ${HOOK}`);
    }
}

/** The run settings, or null when the record uses none of the keys that run at a call point. */
function settingsOf(src) {
    if (!isObj(src)) return null;
    const k = keysOf(src);
    const out = {};
    if (isObj(k.catalogue)) {
        const v = k.catalogue;
        const ts = sub(src, 'find', 'titleSearch');
        out.find = { step: ts.step, list: ts.list, keyword: v.keyword, details: v.details, yearPath: v.yearPath || null,
            yearSlack: Number.isInteger(v.yearSlack) ? v.yearSlack : 1, unwrap: v.unwrap || null, idPaths: [...v.idPaths] };
        if (isObj(k.otherNames)) out.otherNames = { movieOnly: k.otherNames.movieOnly !== false };
        if (isObj(k.season)) out.season = { list: k.season.list, number: k.season.number, itemField: k.season.itemField, episodes: { ...k.season.episodes } };
        if (isObj(k.tieBreak)) {
            const t = k.tieBreak;
            out.tieBreak = { max: Number.isInteger(t.max) ? t.max : 4, movieOnly: t.movieOnly !== false,
                paths: { durationPath: t.durationPath, countriesPath: t.countriesPath, languagePath: t.languagePath } };
        }
        if (isObj(k.catalogueLanguage)) out.catalogueLanguage = { path: k.catalogueLanguage.path, movieOnly: k.catalogueLanguage.movieOnly !== false };
    }
    if (isObj(k.late)) out.late = { keepMs: k.late.keepMs, titlesMax: k.late.titlesMax };
    return Object.keys(out).length ? out : null;
}

/**
 * The catalogue match proves the title as strictly as the server code it replaces: the row year is read
 * (yearPath) within one year, a series picks its season and episode by number (seasonAsItem), and other
 * names are tried for films only. Any looser setting is no proof.
 */
function provesTitle(src) {
    const set = settingsOf(src);
    const f = set && set.find;
    if (!f || !f.yearPath || f.yearSlack > 1 || !set.season) return false;
    return !set.otherNames || set.otherNames.movieOnly === true;
}

/** Value names given before step 0 ({v.<name>} in a template): only with the catalogue search. */
const valuesBefore = (src) => (isObj(keysOf(src).catalogue) ? Object.values(VALUES) : []);
/** The search word goes in as query text ({v.keyword?} in the search address). */
const queryValues = (src) => (isObj(keysOf(src).catalogue) ? [VALUES.keyword] : []);

module.exports = { checkKeys, settingsOf, provesTitle, valuesBefore, queryValues, keysOf, VALUES, HOOK, isObj, has };
