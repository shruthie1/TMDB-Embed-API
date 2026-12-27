// One definition of "is this catalogue row the film we asked for?".
//
// WHY THIS EXISTS
// Five providers each grew their own title normaliser, and each was fixed only
// where someone happened to look. Measured 2026-09-21, all on real traffic:
//
//   castletv      "Bahubali" (a-macron) normalised to "b hubali the beginning"
//                 - the macron fell outside [a-z0-9] and became a SPACE - then
//                 a substring fallback matched a DIFFERENT film titled
//                 "Beginning" at rows[0]. We played the wrong movie and
//                 reported the title as Tamil-only.
//   netmirror     same deaccent bug; also needed "Bahubali" ~ "Baahubali".
//   onetouchtv    upstream 404s on the accented spelling, 200 on the plain one.
//   (two more providers, deleted 2026-12-25, had the same bare strip and a
//   title-in-URL-path variant of it.)
//
// A census of 15 real Indic titles found 11 normalised to garbage:
//   "Arya" -> "rya"   "Kantara" -> "k nt r"   "Sita Ramam" -> "s t ramam"
//
// THE RULE
// Matching is fuzzy, so a WRONG match must lose to NO match. A provider that
// cannot identify the title returns nothing and lets another provider win; a
// wrong stream that plays is undetectable downstream and strands the viewer on
// another film. Every helper here is built to fail closed.

// Sequel/part noise a catalogue may omit. Castle lists "Devara" where TMDB
// says "Devara: Part 1" - the same film, and rejecting it cost a real stream.
//
// The part NUMBER is captured, not just skipped: "Ponniyin Selvan" must match
// "Ponniyin Selvan: Part I" but NOT the row sitting beside it in the same
// result set, "Ponniyin Selvan: Part Two" (measured on 660046). A suffix that
// names a different part is a different film.
//
// A subtitle after the part number ("Salaar: Part 1 - Ceasefire", measured on
// 770906 where Castle lists bare "Salaar") is allowed: the part number already
// pins the entry, so trailing words only add detail.
const ORDINALS = {
    i: 1, ii: 2, iii: 3, iv: 4, v: 5,
    one: 1, two: 2, three: 3, four: 4, five: 5,
    first: 1, second: 2, third: 3, fourth: 4, fifth: 5,
};
const SUFFIX_NOISE = /^(?:part|chapter|vol|volume|book|season|pt)?\s*\d*\s*$/;
const PART_SUFFIX = /^(?:part|chapter|vol|volume|book|season|pt)\s*([0-9]+|[a-z]+)\b(.*)$/;

/** The part number a title's trailing suffix names, or null. */
function partNumber(rest) {
    const m = String(rest || '').trim().match(PART_SUFFIX);
    if (!m) return null;
    const tok = m[1];
    if (/^[0-9]+$/.test(tok)) return Number(tok);
    return Object.prototype.hasOwnProperty.call(ORDINALS, tok) ? ORDINALS[tok] : null;
}

// Tags some catalogues append to the title itself, which name an EDITION or a
// dub rather than a different film:
//   "Kalki 2898 AD (Hindi)"                for TMDB's "Kalki 2898-AD"      (801688)
//   "Pushpa 2: The Rule (Reloaded Version)" for "Pushpa 2 - The Rule"       (857598)
// NetMirror models dubs this way too. Stripped for COMPARISON only - the row
// object is returned untouched, so the caller still sees the language/edition.
//
// Deliberately NOT stripped: anything naming a different cut of the STORY
// (a part or chapter number), which is handled by the part-number logic above.
const LANG_WORDS = 'hindi|telugu|tamil|malayalam|kannada|english|bengali|marathi'
    + '|punjabi|gujarati|urdu|odia|assamese|bhojpuri|dubbed|dub';
const EDITION_WORDS = 'reloaded|extended|uncut|remastered|restored|theatrical'
    + '|director\'s|directors|special|deluxe|final';
const LANGUAGE_TAG = new RegExp(
    '\\s*[\\(\\[]\\s*(?:' + LANG_WORDS + '|(?:[a-z\']+\\s+)?(?:' + EDITION_WORDS + ')'
    + '(?:\\s+(?:version|cut|edition))?|(?:' + EDITION_WORDS + ')?\\s*(?:version|cut|edition))'
    + '\\s*[\\)\\]]\\s*$|\\s*\\b(?:' + LANG_WORDS + ')\\s*$', 'i');

function stripLanguageTag(value) {
    let out = String(value || '');
    let prev;
    do { prev = out; out = out.replace(LANGUAGE_TAG, '').trim(); } while (out !== prev);
    return out;
}

// A trailing bracket some catalogues use for an alternate title:
// "O.M Operation Mole (Udhiram: The Blood Wood)" for TMDB "O.M: Operation
// Mole" (castletv 1384528, review 2026-12-20). Removed for comparison only,
// and only in exact passes. A bracket that holds a year is kept: it dates the
// film. Nothing left outside the bracket: unchanged.
function stripTrailingAltTitle(value) {
    const v = String(value || '');
    const m = v.match(/^(.*?)\s*[\(\[]([^\(\)\[\]]*)[\)\]]\s*$/);
    if (!m || !m[1].trim() || /\b(?:19|20)\d{2}\b/.test(m[2])) return v;
    return m[1].trim();
}

// Leading articles differ between catalogues far more often than they mean
// anything ("The Beginning" vs "Beginning").
const LEADING_ARTICLE = /^(?:the|a|an)\s+/;

/** Strip combining marks: "Bāhubali" -> "Bahubali". Always run FIRST. */
function deaccent(value) {
    return String(value == null ? '' : value).normalize('NFD').replace(/[̀-ͯ]/g, '');
}

/**
 * Canonical comparison form: deaccented, lowercased, punctuation to spaces.
 * "Bāhubali: The Beginning" -> "bahubali the beginning"
 */
function normalizeTitle(value) {
    return deaccent(value)
        .toLowerCase()
        .replace(/&/g, ' and ')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
}

/**
 * Looser form for transliteration spelling drift. Indic romanisation doubles
 * vowels inconsistently: TMDB writes "Bahubali", Castle writes "Baahubali".
 * Collapsing vowel runs makes the two comparable without loosening anything
 * else. Applied to BOTH sides, so it never widens one side alone.
 */
function looseTitle(value) {
    return normalizeTitle(value).replace(/([aeiou])\1+/g, '$1');
}

/**
 * Title with every space gone: Telugu joins words freely, so TMDB "Aakasamlo
 * Oka Tara" is Castle's "Aakasam Lo Oka Tara". App twin: TitleMatch.kt compact.
 */
function compactTitle(value) {
    return normalizeTitle(stripLanguageTag(value)).replace(/ /g, '');
}

/** Same letters once spaces are ignored; under 4 letters never matches. */
function sameJoined(a, b) {
    const want = compactTitle(b);
    return want.length >= 4 && compactTitle(a) === want;
}

// Other Latin-script names of a non-English film (TMDB original and alternative
// titles, see slimAlternatives in utils/tmdb.js), at most OTHER_NAMES_MAX.
// Under 6 letters is an abbreviation ("AOT"). TMDB can hold only an English
// title ("A STAR IN THE SKY", 1322273 on 2026-12-25) while catalogues list the
// romanised name ("Aakasam Lo Oka Tara").
// Ordered by likelihood before the cap, so foreign translations cannot push the
// romanised name out: the original title, then alternative titles of the film's
// own production or origin countries ("IN" for a Telugu film), then titles with
// no country, then every other country. TMDB order breaks ties.
const OTHER_NAMES_MAX = 3;
function otherNames(details) {
    const d = details || {};
    if (!d.original_language || d.original_language === 'en') return [];
    const home = new Set([...(d.production_countries || []).map((c) => c && c.iso_3166_1), ...(d.origin_country || [])]
        .filter(Boolean).map((c) => String(c).toUpperCase()));
    const alts = ((d.alternative_titles || {}).titles || []).filter(Boolean).map((t, i) => {
        const cc = String(t.iso_3166_1 || '').toUpperCase();
        return { name: t.title, rank: cc && home.has(cc) ? 1 : cc ? 3 : 2, i };
    });
    const ranked = [{ name: d.original_title || d.original_name, rank: 0, i: -1 }, ...alts]
        .sort((a, b) => a.rank - b.rank || a.i - b.i);
    const seen = new Set([compactTitle(d.title || d.name || '')]);
    const out = [];
    for (const { name } of ranked) {
        const key = compactTitle(name || '');
        if (key.length < 6 || /[^\u0000-\u024f\u1e00-\u1eff\u2010-\u2019]/.test(name) || seen.has(key)) continue;
        seen.add(key);
        out.push(String(name).trim());
    }
    return out.slice(0, OTHER_NAMES_MAX);
}

/**
 * Rows naming `title` in an exact form only: equal, vowel-loose, or with spaces
 * ignored. An other name is weaker evidence than the title, so the article and
 * sequel-suffix passes of findTitleMatch never apply ("The Warden" must not
 * find "Warden", "Pushpa Raj" must not find "Pushpa Raj 2").
 */
function findExactTitleMatches(rows, title, { getTitle } = {}) {
    const list = Array.isArray(rows) ? rows.filter(Boolean) : [];
    const want = normalizeTitle(title);
    if (!list.length || !want) return [];
    const readTitle = getTitle || ((r) => (typeof r === 'string' ? r : (r.title || r.name || '')));
    const wantLoose = looseTitle(title);
    const passes = [
        (r) => normalizeTitle(stripLanguageTag(readTitle(r))) === want,
        (r) => looseTitle(stripLanguageTag(readTitle(r))) === wantLoose,
        (r) => sameJoined(readTitle(r), title),
    ];
    for (const pass of passes) {
        const hits = list.filter(pass);
        if (hits.length) return hits;
    }
    return [];
}

/**
 * First other name with a match: { name, matches } or null. Call it only after
 * the main title found nothing. An other name is weaker evidence than the
 * title, so there is no lookup without a TMDB year, and `match(rows, name)`
 * must demand a stated year near it.
 *
 * `sequential` asks one name at a time (rate-limited upstreams) and stops at the
 * first failure. Otherwise every name is asked at once. Either way a failed
 * search with no match throws: a failed search is not "not listed".
 */
async function matchByOtherNames(names, year, search, match, { sequential = false } = {}) {
    if (!names || !names.length || !Number(year)) return null;
    if (sequential) {
        for (const name of names) {
            const matches = match((await search(name)) || [], name) || [];
            if (matches.length) return { name, matches };
        }
        return null;
    }
    let failed = null;
    const found = await Promise.all(names.map((n) => Promise.resolve().then(() => search(n)).catch((e) => { failed = e; return []; })));
    for (let i = 0; i < names.length; i += 1) {
        const matches = match(found[i] || [], names[i]) || [];
        if (matches.length) return { name: names[i], matches };
    }
    if (failed) throw failed;
    return null;
}

/** Drop a leading article for comparison only. */
function withoutArticle(value) {
    return String(value || '').replace(LEADING_ARTICLE, '').trim();
}

/**
 * Does `row` name the same film as `want`, allowing only a missing sequel
 * suffix?
 *
 * A plain substring test is what let "Beginning" match "Bahubali The
 * Beginning". A pure length ratio then rejected "Devara" against "Devara:
 * Part 1". Neither is about length - it is about WHERE the shorter title sits
 * and whether the words it drops carry meaning:
 *
 *   "Devara"    is a PREFIX of "devara part 1"; the remainder is sequel noise.
 *   "Beginning" is a SUFFIX; the words it drops ("bahubali") are the
 *               distinctive ones, so it must NOT match.
 */
function isPrefixWithSuffixNoise(row, want) {
    if (!row || !want) return false;
    const [short, long] = row.length <= want.length ? [row, want] : [want, row];
    if (short.length < 4) return false;          // "RRR" must match exactly
    if (short === long) return true;
    if (!long.startsWith(short + ' ')) return false;
    const rest = long.slice(short.length).trim();
    // Bare noise: "Devara" vs "devara part 1", or a trailing number.
    if (SUFFIX_NOISE.test(rest)) return true;
    // "part 1 ceasefire" - a numbered part with a subtitle after it. The part
    // number pins the entry, so the extra words are detail, not a new film.
    return partNumber(rest) !== null;
}

/**
 * True when two titles name DIFFERENT parts of the same series.
 *
 * "Ponniyin Selvan: Part I" and "Ponniyin Selvan: Part Two" share a prefix and
 * differ only in a suffix that isPrefixWithSuffixNoise would wave through.
 * Both appeared in one Castle result set (660046), so this has to be checked
 * before any loose pass can be trusted.
 */
/**
 * True when two titles name the SAME part of the same series in different
 * notation: "Ponniyin Selvan Part II" vs "Ponniyin Selvan Part Two".
 */
function samePart(a, b) {
    if (!a || !b) return false;
    const sa = splitPart(a);
    const sb = splitPart(b);
    if (sa.part === null || sb.part === null) return false;
    if (sa.part !== sb.part) return false;
    if (!sa.base || sa.base.length < 4) return false;
    return sa.base === sb.base;
}

/**
 * Split "ponniyin selvan part two" into {base: 'ponniyin selvan', part: 2}.
 *
 * Done on the WHOLE title rather than on the remainder after a shared prefix:
 * a shared prefix of "...part two" and "...part ii" consumes the word "part" itself,
 * leaving "two" and "ii" with no keyword left for partNumber to anchor on.
 */
function splitPart(value) {
    const v = String(value || '').trim();
    const m = v.match(/^(.*?)\s+((?:part|chapter|vol|volume|book|season|pt)\s+(?:[0-9]+|[a-z]+))(?:\s+.*)?$/);
    if (!m) return { base: v, part: null };
    const part = partNumber(m[2]);
    return part === null ? { base: v, part: null } : { base: m[1].trim(), part };
}

function conflictingParts(a, b) {
    const shorter = a.length <= b.length ? a : b;
    const longer = a.length <= b.length ? b : a;
    const pa = partNumber(a.startsWith(shorter) ? a.slice(shorter.length).trim() : '');
    const pb = partNumber(b.startsWith(shorter) ? b.slice(shorter.length).trim() : '');
    void longer;
    if (pa === null || pb === null) return false;
    return pa !== pb;
}

/**
 * Search spellings to ASK a provider for, best first.
 *
 * Deaccenting only helps if the PLAIN spelling also reaches the provider's own
 * search: comparing locally while querying in the accented spelling still
 * returns zero rows when the upstream index is ASCII-only, and zero rows is
 * indistinguishable from "this provider has no copy".
 *
 * Measured on movie/256040 against NetMirror: "Bāhubali" returned 1 unrelated
 * row, "Bahubali" returned 1 unrelated row, and "Baahubali" returned the real
 * "Baahubali - The Beginning". So neither deaccenting NOR the accented spelling
 * alone can find the film - the doubled-vowel spelling has to be queried too.
 *
 * Ordered most-faithful first; the caller stops at the first spelling that
 * returns rows, so an ASCII title that works as-is still costs exactly one
 * request. findTitleMatch still verifies whatever comes back, so a speculative
 * spelling can never pull in a wrong film.
 *
 * @param {string} title
 * @param {{year?: string|number|null, head?: boolean}} [opts]
 *   `year` prepends year-qualified spellings (some search endpoints rank
 *   better with it). `head` (default true) adds the text before the first
 *   colon/dash - "Kantara" for "Kantara: A Legend" - which some catalogues
 *   index without the subtitle.
 */
function searchSpellings(title, { year = null, head = true } = {}) {
    const raw = String(title || '').trim();
    if (!raw) return [];
    const out = [];
    const add = (v) => { const t = String(v || '').trim(); if (t && !out.includes(t)) out.push(t); };

    const plain = deaccent(raw);
    // Punctuation between the same two words differs by catalogue:
    // "Kantara - A Legend: Chapter 1" vs "Kantara A Legend Chapter 1".
    const depunct = (v) => String(v).replace(/[-\u2013\u2014:]/g, ' ').replace(/\s+/g, ' ').trim();

    if (year) { add(`${raw} ${year}`); add(`${plain} ${year}`); }
    add(raw);
    add(plain);
    add(depunct(raw));
    add(depunct(plain));

    if (head) {
        const headRaw = raw.split(/[:\u2013\u2014]/)[0].trim();
        const headPlain = deaccent(headRaw);
        add(depunct(headRaw));
        add(headRaw);
        add(headPlain);
        // Doubled first vowel: "Bahubali" -> "Baahubali". Only for a single
        // alphabetic word, so it never mangles a sentence-like title.
        if (headPlain && /^[a-z]+$/i.test(headPlain)) {
            const m = headPlain.match(/^([b-df-hj-np-tv-z]*)([aeiou])(.*)$/i);
            if (m) add(`${m[1]}${m[2]}${m[2]}${m[3]}`);
        }
    }
    return out;
}

/**
 * Pick the row that names `title`, or NULL.
 *
 * Passes run strictest first and stop at the first hit. There is deliberately
 * no "best guess" fallback: returning rows[0] is what made castletv serve a
 * different film. `getTitle` reads the title off a row (default: r.title or
 * r.name), and `year`/`getYear` gate the match when both sides know a year.
 */
function findTitleMatch(rows, title, { getTitle, year = null, getYear = null, all = false, joined = true } = {}) {
    const list = Array.isArray(rows) ? rows.filter(Boolean) : [];
    if (!list.length || !title) return all ? [] : null;

    const readTitle = getTitle || ((r) => (typeof r === 'string' ? r : (r.title || r.name || '')));
    const want = normalizeTitle(title);
    const wantLoose = looseTitle(title);
    const wantBare = withoutArticle(want);
    if (!want) return all ? [] : null;

    // A year mismatch is a hard reject when BOTH sides state one: it is the
    // cheapest way to separate a remake from the original.
    const yearOk = (row) => {
        if (!year || !getYear) return true;
        const y = getYear(row);
        if (!y) return true;                      // unknown year never rejects
        return String(y) === String(year);
    };
    const candidates = list.filter(yearOk);
    const pool = candidates.length ? candidates : list;

    // A language tag in the row title ("Kalki 2898 AD (Hindi)") is stripped for
    // comparison only; the row itself is returned untouched.
    const rowNorm = (r) => normalizeTitle(stripLanguageTag(readTitle(r)));
    const rowLoose = (r) => looseTitle(stripLanguageTag(readTitle(r)));

    const passes = [
        (r) => rowNorm(r) === want,
        (r) => rowLoose(r) === wantLoose,
        (r) => withoutArticle(rowNorm(r)) === wantBare,
        // Same base title, same part, spelled differently: "Part II" vs
        // "Part Two". Strict - the numbers must be EQUAL and both present.
        (r) => samePart(rowNorm(r), want),
        // Looser passes only from here. Each is guarded by conflictingParts so
        // "Ponniyin Selvan: Part Two" can never answer a request for Part I.
        (r) => !conflictingParts(rowNorm(r), want) && isPrefixWithSuffixNoise(rowNorm(r), want),
        (r) => !conflictingParts(rowLoose(r), wantLoose)
            && isPrefixWithSuffixNoise(rowLoose(r), wantLoose),
        // Last: the row title without a trailing alternate title in brackets.
        // Exact forms only, so the bracket can never widen a fuzzy match.
        (r) => normalizeTitle(stripTrailingAltTitle(stripLanguageTag(readTitle(r)))) === want,
        (r) => looseTitle(stripTrailingAltTitle(stripLanguageTag(readTitle(r)))) === wantLoose,
        (r) => withoutArticle(normalizeTitle(stripTrailingAltTitle(stripLanguageTag(readTitle(r))))) === wantBare,
        // Same title with its spaces ignored ("Aakasamlo" = "Aakasam Lo"):
        // Telugu joins words freely. Exact letters only; under 4 never matches.
        // `joined: false` leaves it to a caller that orders it itself (castletv).
        // The pool falls back to every row when none has the year; this pass
        // must not: a stated year on both sides has to be equal.
        ...(joined ? [(r) => sameJoined(readTitle(r), title) && (!year || !getYear || !getYear(r) || String(getYear(r)) === String(year))] : []),
    ];
    for (let n = 0; n < passes.length; n++) {
        const hits = pool.filter(passes[n]);
        // all: the 1-based pass number rides on the list, not enumerable (engine3 SPEC 10 R14 log).
        if (hits.length) return all ? Object.defineProperty(hits, 'pass', { value: n + 1 }) : hits[0];
    }
    return all ? [] : null;
}

/**
 * Every row that matches as well as the best one (the first pass with any
 * hit), in catalogue order. Two same-named films of one year both come back
 * (Leo 2023: Vijay's and Netflix's animated one), so a caller can decide on
 * evidence instead of taking the first (lib/media/filmIdentity.js).
 */
function findTitleMatches(rows, title, opts = {}) {
    return findTitleMatch(rows, title, { ...opts, all: true });
}

// Adapter for the older call shape still used by onetouchtv.js and
// tmdbTitleToImdb.js: (query, candidates) -> { best }.
// Candidates are { title, year?, raw }. The shared module dropped this name,
// and those callers then threw "findBestMatch is not a function" on every
// title (prod 2026-11-15, OneTouchTV 0 streams on all 14 bench titles).
function findBestMatch(query, candidates) {
    const q = query || {};
    const best = findTitleMatch(candidates, q.title, {
        getTitle: (c) => c.title || '',
        year: q.year || null,
        getYear: (c) => c.year || null,
    });
    return { best: best || null };
}

// Engine 3 find.titleSearch + pageProof.sameTitle (engine3 SPEC 2.6): the
// CastleTV row rule for any catalogue (providers/castletv.js matchCastleRows calls it).
// Pass A = findTitleMatches with joined false (9 passes), pass B = the same
// compact title (4 letters or more); each with year gate d = 0, then d = 1 when
// yearSlack is 1. A row passes the gate when TMDB has no year, the row has no
// year, or they differ by d at most. getYear gives a year number or null
// (catalogueYear). App twin: engine/SameTitle.kt.
function matchCatalogueRows(rows, title, { year = null, yearSlack = 0, getTitle, getYear = null } = {}) {
    const list = Array.isArray(rows) ? rows.filter(Boolean) : [];
    const readTitle = getTitle || ((r) => (typeof r === 'string' ? r : (r.title || r.name || '')));
    const want = Number(year) || null;
    const within = (d) => (r) => {
        if (!want || !getYear) return true;
        const y = getYear(r);
        return y == null || Math.abs(y - want) <= d;
    };
    const joined = compactTitle(title);
    const sameCompact = (l) => (joined.length < 4 ? [] : l.filter((r) => compactTitle(String(readTitle(r) || '')) === joined));
    const passes = [(l) => findTitleMatches(l, title, { getTitle: (r) => String(readTitle(r) || ''), joined: false }), sameCompact];
    for (const match of passes) {
        for (const d of want && yearSlack === 1 ? [0, 1] : [0]) {
            const hits = match(list.filter(within(d)));
            // The pass that matched: 1 to 9 (pass A), 10 (pass B), not enumerable.
            if (hits.length) return match === sameCompact ? Object.defineProperty(hits, 'pass', { value: 10 }) : hits;
        }
    }
    return [];
}

// A catalogue year (engine3 SPEC 2.6): a 4-digit string or number; another
// number is epoch seconds (below 1e11) or milliseconds, UTC year; a string
// starting YYYY-MM-DD gives YYYY; anything else is unknown. A year outside
// 1900..(UTC year of now) + 2 is unknown. castletv keeps its own castleYear.
function catalogueYear(value, now = Date.now()) {
    let y = null;
    if (typeof value === 'number' && Number.isFinite(value)) {
        if (Number.isInteger(value) && value >= 1000 && value <= 9999) y = value;
        else if (value > 0) y = new Date(value < 1e11 ? value * 1000 : value).getUTCFullYear();
    } else if (typeof value === 'string') {
        const t = value.trim();
        if (/^\d{4}$/.test(t)) y = Number(t);
        else if (/^\d{4}-\d{2}-\d{2}/.test(t)) y = Number(t.slice(0, 4));
    }
    return y != null && y >= 1900 && y <= new Date(now).getUTCFullYear() + 2 ? y : null;
}

module.exports = {
    findBestMatch,
    SUFFIX_NOISE,
    deaccent, normalizeTitle, looseTitle, compactTitle, sameJoined, otherNames, matchByOtherNames, findExactTitleMatches, OTHER_NAMES_MAX, withoutArticle, stripLanguageTag, stripTrailingAltTitle,
    partNumber, conflictingParts, samePart, splitPart,
    isPrefixWithSuffixNoise, searchSpellings, findTitleMatch, findTitleMatches,
    matchCatalogueRows, catalogueYear,
};
