'use strict';
// Catalogue search helpers of step part "catalogue" (DESIGN 2.2, find.titleSearch.match
// catalogue and find.titleSearch.otherNames). Pure: the search itself is a function the
// caller passes (P0B request D4 gives it). Matching is utils/titleMatch, reused as it is.
const tm = require('../../../utils/titleMatch');

// A dotted path; a number step reads a list item ("episodes.0.duration").
const at = (o, path) => String(path || '').split('.').filter(Boolean).reduce((x, k) => (x !== null && typeof x === 'object' ? x[k] : undefined), o);

/**
 * A row's year from a catalogue date field: a 4-digit year, epoch seconds or milliseconds
 * (number or digit string), or any date text Date.parse reads. A year outside
 * 1900..now+2 is unknown (null), so a changed date format never makes every row "far".
 */
function rowYear(value, now = Date.now()) {
    if (value == null || value === '') return null;
    const text = String(value).trim();
    let y = null;
    if (/^\d{4}$/.test(text)) y = Number(text);
    else if (/^\d+(\.\d+)?$/.test(text)) {
        const n = Number(text);
        if (n > 0) y = new Date(n < 1e11 ? n * 1000 : n).getUTCFullYear();
    } else {
        const ms = Date.parse(text);
        if (Number.isFinite(ms)) y = new Date(ms).getUTCFullYear();
    }
    return y != null && y >= 1900 && y <= new Date(now).getUTCFullYear() + 2 ? y : null;
}

/** The first spelling whose search gives rows: { rows, spelling }, or { rows: [], spelling: null }. */
async function firstRows(spellings, search) {
    for (const spelling of spellings) {
        const rows = await search(spelling);
        if (Array.isArray(rows) && rows.length) return { rows, spelling };
    }
    return { rows: [], spelling: null };
}

/** Rows naming `title` (utils/titleMatch matchCatalogueRows); series and an unknown year: title only. */
function matchRows(rows, title, { year = null, yearSlack = 1, yearPath = null, series = false } = {}) {
    const getYear = yearPath ? (r) => rowYear(at(r, yearPath)) : null;
    return tm.matchCatalogueRows(rows, title, { year: series ? null : year, yearSlack, getYear });
}

/** A row with the title but a year further off than the slack (logged, never taken), or null. */
function farYearRow(rows, title, { year = null, yearPath = null, series = false } = {}) {
    if (series || !Number(year) || !yearPath) return null;
    const far = tm.findTitleMatch(rows, title);
    return far ? { row: far, year: rowYear(at(far, yearPath)) } : null;
}

/**
 * No match on the title: search the film's other names (utils/titleMatch otherNames over the
 * whole TMDB details) and match exact forms only, exact year first, then one either side.
 * A row must state a year. Returns { name, matches } or null.
 */
async function byOtherNames(details, year, search, { yearPath }) {
    const want = Number(year);
    const near = (d) => (r) => { const y = rowYear(at(r, yearPath)); return y != null && Math.abs(y - want) <= d; };
    return tm.matchByOtherNames(tm.otherNames(details), year, search, (rows, name) => {
        const exact = tm.findExactTitleMatches(rows.filter(near(0)), name);
        return exact.length ? exact : tm.findExactTitleMatches(rows.filter(near(1)), name);
    });
}

module.exports = { rowYear, firstRows, matchRows, farYearRow, byOtherNames, at };
