'use strict';
// Part B helper (not a part): a row's name and title from record templates (`fields.rowText`).
// A template is text with values in braces and optional parts in angle brackets:
//   {label} {id} {quality} {size} {word} {langs} {langs/} {note} {film} {linkLabel}; `{name|text}` gives text when empty;
//   `<...>` is left out when a value inside it is empty. `labelPath`: the answer item's label for file rows whose link has none.
// `name: ''` leaves the row without a name. `provider`: a template for the row's provider name (absent: the record id).
// Pure, except filmOf (one cached details call per title).

const { knownLanguage } = require('../../../utils/streamSchema');
const { sizeText } = require('./rowsAnswer');

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const VALUES = ['label', 'id', 'quality', 'size', 'word', 'langs', 'langs/', 'note', 'film', 'linkLabel'];
const KEYS = ['name', 'title', 'provider', 'words', 'notes', 'labelPath', 'codesAsWritten', 'firstLanguage'];
const PATH = /^[A-Za-z_][A-Za-z0-9_]{0,39}(\.[A-Za-z0-9_]{1,40}){0,3}$/;
const VALUE = /\{([A-Za-z/]+)(?:\|([^{}<>]*))?\}/g;
const PART = /<([^<>]*)>/g;
const TEXT_MAX = 200;

/** Problems of a `fields.rowText` value, as [path, text] pairs. */
function rowTextProblems(r) {
    if (!isObj(r)) return [['', '{ name, title, provider, words: { several, none, stated }, notes: { <reason>, else }, labelPath, codesAsWritten, firstLanguage }']];
    const out = [];
    for (const k of Object.keys(r)) if (!KEYS.includes(k)) out.push([`.${k}`, 'unknown field']);
    for (const k of ['name', 'title', 'provider']) if (r[k] !== undefined && templateProblem(r[k])) out.push([`.${k}`, templateProblem(r[k])]);
    if (r.provider === '') out.push(['.provider', 'a template that gives a name']);
    if (r.title === undefined) out.push(['.title', 'a template']);
    if (r.words !== undefined && !wordsOk(r.words)) out.push(['.words', '{ several: text, none: text, stated: { <stated word>: text } }']);
    if (r.notes !== undefined && !(isObj(r.notes) && Object.values(r.notes).every(shortText))) out.push(['.notes', '{ <plan reason>: text, else: text }']);
    if (r.codesAsWritten !== undefined && typeof r.codesAsWritten !== 'boolean') out.push(['.codesAsWritten', 'true or false']);
    if (r.firstLanguage !== undefined && knownLanguage(r.firstLanguage) !== r.firstLanguage) out.push(['.firstLanguage', 'a known language name, like Telugu']);
    if (r.labelPath !== undefined && !(typeof r.labelPath === 'string' && PATH.test(r.labelPath))) out.push(['.labelPath', 'a field path of the answer item ({linkLabel} when the link has none)']);
    return out;
}
const shortText = (v) => typeof v === 'string' && v.length <= TEXT_MAX;
const wordsOk = (w) => isObj(w) && Object.keys(w).every((k) => ['several', 'none', 'stated'].includes(k))
    && ['several', 'none'].every((k) => w[k] === undefined || shortText(w[k]))
    && (w.stated === undefined || (isObj(w.stated) && Object.values(w.stated).every(shortText)));

function templateProblem(t) {
    if (!shortText(t)) return `text of at most ${TEXT_MAX} characters`;
    const bad = [...t.matchAll(VALUE)].map((m) => m[1]).find((n) => !VALUES.includes(n));
    if (bad) return `unknown value {${bad}}; values: ${VALUES.join(', ')}`;
    const left = t.replace(VALUE, '').replace(PART, '');
    return /[{}<>]/.test(left) ? 'unmatched brace or angle bracket' : null;
}

const usesFilm = (r) => [r.name, r.title].some((t) => typeof t === 'string' && /\{film[|}]/.test(t));

/** The title line `<title>[ SxxEyy][ (year)]` from a details answer, or ''. */
function filmLine(details, title) {
    const name = isObj(details) ? details.title || details.name || '' : '';
    if (!name) return '';
    const year = String(details.release_date || details.first_air_date || '').slice(0, 4);
    const pad = (n) => String(n || 1).padStart(2, '0');
    const ep = title && title.type === 'tv' ? ` S${pad(title.season)}E${pad(title.episode)}` : '';
    return `${name}${ep}${year ? ` (${year})` : ''}`;
}

/** The title line, once per title (ctx.title.film keeps it for the sync points). */
function filmOf(s, ctx) {
    const t = ctx.title;
    if (!t.filmP) {
        const ask = s.d && typeof s.d.titleDetails === 'function' ? s.d.titleDetails(s.title.type, s.title.tmdbId) : Promise.resolve(null);
        t.filmP = Promise.resolve(ask).catch(() => null).then((d) => { t.film = filmLine(d, s.title); return t.film; });
    }
    return t.filmP;
}

const realCode = (c) => Boolean(c) && !/^(und|unk|mul|zxx)$/i.test(c);
const unique = (list) => [...new Set(list.filter(Boolean))];

/**
 * The language words a row's text shows. `codesAsWritten`: each audio track's code as the master writes it
 * (else its language), when any; else the row's languages. `firstLanguage`: that language's words go first.
 */
function wordsOf(row, rule) {
    let list = unique(row.languages || []);
    if (rule.codesAsWritten) {
        const own = unique((row.audio || []).map((a) => (realCode(String(a.languageCode || '').trim()) ? String(a.languageCode).trim() : a.language)));
        if (own.length) list = own;
    }
    if (!rule.firstLanguage) return list;
    const first = (l) => knownLanguage(l) === rule.firstLanguage;
    return [...list.filter(first), ...list.filter((l) => !first(l))];
}

/** The audio word: several tracks, else the first language, else the stated word's text, else none. */
function wordOf(langs, facts, words, count) {
    const w = words || {};
    if (count > 1) return w.several || 'Multi Audio';
    const stated = isObj(w.stated) ? Object.keys(w.stated).find((k) => k.toLowerCase() === String(facts.stated || '').trim().toLowerCase()) : null;
    if (stated && !langs.some((l) => knownLanguage(l))) return w.stated[stated];
    return langs[0] || w.none || 'Unknown';
}

/** The plan's drop note: the plan dropped a stated language that the row's words do not carry. */
function noteOf(langs, facts, notes) {
    if (!facts.drop || !facts.listed || langs.includes(facts.listed) || !isObj(notes)) return '';
    return notes[facts.reason] !== undefined ? notes[facts.reason] : notes.else || '';
}

function render(t, values) {
    const one = (text) => text.replace(VALUE, (m, n, dflt) => (values[n] ? values[n] : dflt || ''));
    const parts = t.replace(PART, (m, inner) => ([...inner.matchAll(VALUE)].every((v) => values[v[1]] || v[2]) ? one(inner) : ''));
    return one(parts);
}

/**
 * The row with its name and title from the rule. `facts`: what the row's link said { stated, listed, drop, reason,
 * size, sized, linkLabel }; `byLanguages`: count languages for the word (a later relabel), else audio tracks.
 */
function withText(rule, s, row, facts, film, byLanguages) {
    const f = facts || {};
    const langs = wordsOf(row, rule);
    const count = byLanguages ? langs.length : (row.audio || []).length;
    const values = {
        label: s.label, id: s.rec.id, quality: row.quality || '', size: f.sized ? sizeText(f.size) : '',
        word: wordOf(langs, f, rule.words, count), langs: langs.join(', '), 'langs/': langs.join('/'),
        note: noteOf(langs, f, rule.notes), film: film || '', linkLabel: f.linkLabel || '',
    };
    const out = { ...row, title: render(rule.title, values) };
    if (rule.name === '') delete out.name;
    else if (typeof rule.name === 'string') out.name = render(rule.name, values);
    if (typeof rule.provider === 'string') out.provider = render(rule.provider, values) || out.provider;
    return out;
}

module.exports = { rowTextProblems, usesFilm, filmLine, filmOf, wordsOf, wordOf, noteOf, render, withText, VALUES };
