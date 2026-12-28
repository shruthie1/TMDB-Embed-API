'use strict';
// findTitle of step part "catalogue" (DESIGN 2.2; P0B request D4). In place of the engine's
// title search: ask the search step in every spelling (first non-empty answer wins), match
// with the catalogue rule and the row year, search the film's other names when nothing
// matched (films only, the row must prove itself), break a same-title tie on the details,
// read the chosen item's details, follow a season entry to its own item, and pick the
// episode (films: the first; series: the asked number). Gives the values item and episode.
// No server names here.
const tm = require('../../../utils/titleMatch');
const filmIdentity = require('../../../lib/media/filmIdentity');
const { canonicalLanguage } = require('../../../utils/streamSchema');
const M = require('./catalogueMatch');
const T = require('./catalogueTieBreak');
const S = require('./catalogueSeason');
const { VALUES, isObj } = require('./catalogueKeys');

/** Read inside `field` when it holds an object (the answer's wrapper), else the value itself. */
const unwrapOf = (v, field) => (field && isObj(v) && isObj(v[field]) ? v[field] : v);
/** The search word as query text: `&<param>=<word>`, form encoded ('*' too, so it stays query text). */
const queryOf = (param, word) => `&${new URLSearchParams({ [param]: word }).toString().replace(/\*/g, '%2A')}`;
/** The first id path of a row that holds a value, as text ('' when none). */
const idOf = (row, paths) => { for (const p of paths) { const v = M.at(row, p); if (v !== undefined && v !== null && v !== '') return String(v); } return ''; };
const yearOf = (d) => String((d && (d.release_date || d.first_air_date)) || '').slice(0, 4) || null;

/** The title's search: the steps it reads, through api (P0B D4). */
function searcher(api, set) {
    const rowsOf = (root) => { const list = M.at(unwrapOf(root, set.unwrap), set.list); return Array.isArray(list) ? list : []; };
    return {
        search: async (word) => rowsOf(await api.ask(set.step, { [VALUES.keyword]: queryOf(set.keyword, word) })),
        details: async (id) => unwrapOf(await api.ask(set.details, { [VALUES.item]: id }), set.unwrap),
    };
}

/** Rows of the first spelling that gives any (each empty spelling logged as today). */
async function searchRows(s, ask, title, year) {
    return M.firstRows(tm.searchSpellings(title, { year }), async (word) => {
        const rows = await ask.search(word);
        if (!rows.length) console.log(`${s.tag} no search results for "${word}"`);
        return rows;
    });
}

/** The same-title pick over the details of up to `max` rows (pageProof.tieBreak). */
function tieBreaker(s, set, ask, details) {
    return async (rows, requireEvidence) => {
        const got = await T.pickSameTitle(rows, { detailsOf: (r) => ask.details(idOf(r, set.find.idPaths)), want: details, info: filmIdentity.peek('movie', s.title.tmdbId) || null,
            canonicalLanguage, max: set.tieBreak.max, paths: set.tieBreak.paths, requireEvidence });
        if (got) console.log(`${s.tag} same-title ${s.title.tmdbId} "${M.at(rows[0], 'title') || M.at(rows[0], 'name') || ''}": ${got.line}`);
        return got;
    };
}

/** The item after the search: { row, details } (details null = not read yet), or { notListed }. */
async function chooseRow(s, set, ask, details, title, year, series) {
    const { rows } = await searchRows(s, ask, title, year);
    let matches = M.matchRows(rows, title, { year, yearSlack: set.find.yearSlack, yearPath: set.find.yearPath, series });
    const tie = set.tieBreak && !(series && set.tieBreak.movieOnly) ? tieBreaker(s, set, ask, details) : null;
    let picked = null;
    if (!matches.length && set.otherNames && !(series && set.otherNames.movieOnly)) {
        const byName = await M.byOtherNames(details, year, ask.search, { yearPath: set.find.yearPath });
        if (byName) {
            // An other name is weaker evidence: even one row must prove itself on runtime or language.
            picked = tie ? await tie(byName.matches, true) : null;
            if (!picked) return { notListed: `other name "${byName.name}" matched, but no runtime or language evidence` };
            console.log(`${s.tag} "${title}" found by its other name "${byName.name}"`);
            matches = [picked.row];
        }
    }
    if (!matches.length && !rows.length) return { notListed: 'no search results' };
    if (!picked && tie && matches.length > 1) picked = await tie(matches, false);
    const row = picked ? picked.row : matches[0] || null;
    if (!row) {
        const far = M.farYearRow(rows, title, { year, yearPath: set.find.yearPath, series });
        if (far) console.log(`${s.tag} year-mismatch "${title}" (${year}): a row is ${far.year} - skipping`);
        const offered = rows.slice(0, 6).map((r) => M.at(r, 'title') || M.at(r, 'name')).join(' | ');
        return { notListed: `no confident match for "${title}" among ${rows.length} rows (saw: ${offered})` };
    }
    return { row, details: picked && picked.details ? picked.details : null };
}

/** The findTitle point: null (record without the catalogue search), { notListed }, or { item, values }. */
async function findTitle(s, ctx, api) {
    const set = ctx.settings;
    if (!set || !set.find) return null;
    const series = s.title.type === 'tv';
    const details = await api.titleDetails();
    const title = (details && (details.title || details.name)) || '';
    if (!title) return { notListed: 'no TMDB title' };
    const year = yearOf(details);
    const ask = searcher(api, set.find);
    const chosen = await chooseRow(s, set, ask, details, title, year, series);
    if (chosen.notListed) return chosen;
    let id = idOf(chosen.row, set.find.idPaths);
    if (!id) return { notListed: 'the matched row has no id' };
    let item = chosen.details || await ask.details(id);
    const season = Number(s.title.season) || 1;
    const episode = Number(s.title.episode) || 1;
    if (series && set.season) {
        const pick = S.seasonPick(item, season, set.season, id);
        if (pick && pick.notListed) return { notListed: pick.notListed };
        if (pick && pick.itemId) { id = pick.itemId; item = await ask.details(id); }
    }
    let ep = null;
    if (set.season) {
        const e = set.season.episodes;
        ep = S.episodePick(M.at(item, e.list), { type: s.title.type, episode, number: e.number, id: e.id });
        if (!ep) return { notListed: `no episode found (${season}/${episode})` };
    }
    // The catalogue's first language, noted on the rows at the end (lengthProof.catalogueLanguage).
    const cl = set.catalogueLanguage;
    ctx.title.catalogueLanguage = cl && !(series && cl.movieOnly) ? M.at(item, cl.path) || null : null;
    const values = { [VALUES.item]: id };
    if (ep) values[VALUES.episode] = String(M.at(ep, set.season.episodes.id));
    // A series matched on its title, then its season and episode by number: the match is the proof (provesTitle).
    return { item: { ...chosen.row }, values, ...(series && ep ? { proof: 'title' } : {}) };
}

module.exports = { findTitle, queryOf, unwrapOf, idOf };
