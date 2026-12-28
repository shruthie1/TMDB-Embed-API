'use strict';
// Part C (proof) helper: the language plan for one title from every answer's sources and each source's own
// evidence (a manifest or file header tag). Pure. The claim language, the code table and the source shape come
// from the record through `o`; no server is named here.
//   lists: each answer's sources, in answer order.
//   evidence: Map key -> { ok: true, lang, header? } | { ok: false, error }; no entry = no evidence read.
//     header 'file' = a file header read: a tag that does not prove the claim leaves the title on the fallback.
//   o: { language, codes: { code: language }, keyOf(src), statedOf(src), isFile(src), qualityOf(src), twins }
// Returns { fallback, why, claims, proven, fixed, winner, sources: Map key -> { listed, language, drop, reason, tag } }.
const { lastClaimWins } = require('../../../lib/providers/shared/claimWinner');

const tagLanguage = (o, e) => (e && e.ok && o.codes[e.lang]) || null;
const proves = (o, e) => tagLanguage(o, e) === o.language;
const contradicts = (o, e) => { const l = tagLanguage(o, e); return Boolean(l && l !== o.language); };

function sourcesOf(lists, o) {
    const out = new Map();
    for (const src of (lists || []).flat()) {
        if (!src) continue;
        const k = o.keyOf(src);
        if (k == null || out.has(k)) continue;
        const listed = o.statedOf(src);
        out.set(k, { listed, language: listed, drop: false, reason: null, tag: null });
    }
    return out;
}

// The winner's quality twins: when the winning claim is a file, the other claiming files of the same answer at
// another quality are the same listing and keep the claim. Manifest claims are untouched.
function qualityTwins(lists, winner, o) {
    const out = new Set();
    if (!winner) return out;
    for (const list of lists || []) {
        const w = (list || []).find((x) => x && o.keyOf(x) === winner);
        if (!w || !o.isFile(w)) continue;
        for (const x of list) {
            if (x && o.keyOf(x) != null && o.isFile(x) && o.statedOf(x) === o.language && o.qualityOf(x) !== o.qualityOf(w)) out.add(o.keyOf(x));
        }
    }
    return out;
}

// Some evidence failed or a claim has none: last listed wins, except a proven claim never drops and a
// contradicted claim never wins (it drops when another claim exists).
function fallbackPlan(lists, evidence, o, sources, why) {
    const claimed = (k) => sources.get(k).listed === o.language;
    const contradicted = (k) => claimed(k) && contradicts(o, evidence.get(k));
    const isClaim = (x) => Boolean(x && o.keyOf(x) != null && o.statedOf(x) === o.language);
    const winner = lastClaimWins(lists, { isClaim, keyOf: (x) => o.keyOf(x), out: contradicted });
    const open = (lists || []).map((l) => (l || []).filter((x) => !(x && o.keyOf(x) != null && contradicted(o.keyOf(x)))));
    const twins = o.twins ? qualityTwins(open, winner, o) : new Set();
    const others = [...sources.keys()].filter((k) => claimed(k) && !contradicted(k)).length;
    for (const [k, d] of sources) {
        if (!claimed(k) || proves(o, evidence.get(k))) continue;
        if (contradicted(k) && others > 0) Object.assign(d, { language: null, drop: true, reason: 'tag', tag: evidence.get(k).lang });
        else if (!contradicted(k) && winner !== null && winner !== k && !twins.has(k)) Object.assign(d, { language: null, drop: true, reason: 'duplicate' });
    }
    return { fallback: true, why, claims: countClaims(sources, o), proven: 0, fixed: 0, winner, sources };
}

const countClaims = (sources, o) => [...sources.values()].filter((d) => d.listed === o.language).length;

// Every claim has a readable tag: the tags label every source from the code table.
function tagPlan(evidence, o, sources) {
    let proven = 0;
    let fixed = 0;
    for (const [k, d] of sources) {
        const code = evidence.has(k) ? evidence.get(k).lang : null;
        d.tag = code;
        const said = code ? o.codes[code] || null : null;
        if (said === o.language) {
            proven += 1;
            if (d.listed !== o.language) { d.language = o.language; fixed += 1; }
        } else if (d.listed === o.language) {
            Object.assign(d, { language: null, drop: true, reason: 'tag' });
            fixed += 1;
        } else if (said && d.listed && said !== d.listed) {
            d.language = said;
            fixed += 1;
        }
    }
    return { fallback: false, why: null, claims: countClaims(sources, o), proven, fixed, winner: null, sources };
}

function claimPlan(lists, evidence, o) {
    const sources = sourcesOf(lists, o);
    const keys = [...sources.keys()];
    const failed = keys.filter((k) => evidence.has(k) && !evidence.get(k).ok);
    const bare = keys.filter((k) => sources.get(k).listed === o.language
        && (!evidence.has(k) || (evidence.get(k).header === 'file' && !proves(o, evidence.get(k)))));
    if (!failed.length && !bare.length) return tagPlan(evidence, o, sources);
    const why = [failed.length ? `tag failed ${failed.map((k) => `${k}(${evidence.get(k).error})`).join(',')}` : '',
        bare.length ? `no tag for claim ${bare.join(',')}` : ''].filter(Boolean).join('; ');
    return fallbackPlan(lists, evidence, o, sources, why);
}

module.exports = { claimPlan, qualityTwins, proves, contradicts };
