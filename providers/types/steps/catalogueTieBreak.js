'use strict';
// pageProof.tieBreak of step part "catalogue" (DESIGN 2.2). Several rows match the title
// equally: read up to `max` candidates' details and score them on runtime, country and
// original language against TMDB (lib/media/filmIdentity pickCandidate, reused). A tie keeps
// catalogue order. With requireEvidence (an other-name hit) the pick must score 1 or more
// with a runtime or language reason, else null.
const filmIdentity = require('../../../lib/media/filmIdentity');
const { at } = require('./catalogueMatch');

/** Facts of one candidate from its details (paths from the record) and its row. */
function factsOf(details, row, { durationPath, countriesPath, languagePath }) {
    const d = details || {};
    const countries = at(d, countriesPath) || at(row, countriesPath) || [];
    return { durationSec: Number(at(d, durationPath)) || null, countries, language: at(d, languagePath) || null };
}

/**
 * { row, details, line } or null. detailsOf(row) gives the candidate's details (a read);
 * want: TMDB details; info: filmIdentity.peek for the title, or null.
 */
async function pickSameTitle(rows, { detailsOf, want, info = null, canonicalLanguage = null, max = 4, paths, requireEvidence = false }) {
    const cands = rows.slice(0, max);
    let failed = null;
    const got = await Promise.all(cands.map((r) => Promise.resolve().then(() => detailsOf(r)).catch((e) => { failed = e; return null; })));
    const facts = cands.map((r, i) => factsOf(got[i], r, paths));
    const { best, scores, tie } = filmIdentity.pickCandidate(facts, want, info, canonicalLanguage);
    const i = tie ? 0 : best;
    const line = cands.map((r, n) => `${r.id}:${facts[n].durationSec || '?'}s/${(facts[n].countries || []).join('+') || '?'}`
        + ` score=${scores[n].score}[${scores[n].why.join(',')}]`).join(' | ')
        + ` -> ${tie ? `tie, kept catalogue order (${cands[0].id})` : `picked ${cands[best].id}`}`;
    if (requireEvidence && !(scores[i].score >= 1 && scores[i].why.some((w) => w === 'runtime' || w === 'language'))) {
        if (failed) throw failed; // evidence not read is not "not listed"
        return null;
    }
    return { row: cands[i], details: got[i] || null, line };
}

module.exports = { pickSameTitle, factsOf };
