'use strict';
// A short, remotely configurable candidate host list for providers without a
// trail of their own (nexus, vidout, insertunit).
//
// A provider exports `UPSTREAM.healRun = candidateRun(name, { seed })`. The
// registry calls the run only inside a rediscover, which starts on real
// failure evidence (request-path streak, canary, proxy 404 streak). The
// candidates come from resolve-config `<name>.candidates` (https only, at
// most MAX_CANDIDATES, seed and duplicates dropped).
//
// Adoption needs, on the candidate itself:
//   1. the provider's own resolve of its validation title (registry);
//   2. titleProven: the HLS or MP4 duration of one row against the TMDB
//      runtime (proof.titleProof), and then
//   3. a real media byte check of that row (segmentVerify.verifyOne).
// Both GET counts come out of the run's one budget.

const selfheal = require('./config');
const proof = require('./proof');

const MAX_CANDIDATES = 5;
// Master, variant, one segment.
const BYTE_GETS = 3;
const DEFAULT_TMDB = '27205';

const origin = (u) => {
    try {
        const x = new URL(String(u));
        return x.protocol === 'https:' ? x.origin : null;
    } catch { return null; }
};

function candidateRun(name, { seed, tmdbId } = {}, deps = {}) {
    const cfg = deps.cfg || selfheal.cfg;
    const titleProof = deps.titleProof || proof.titleProof;
    const verifyOne = deps.verifyOne || ((row, o) => require('../media/segmentVerify').verifyOne(row, o));
    return () => {
        const budget = proof.createBudget();
        const raw = cfg(name, 'candidates', []);
        const seen = new Set([origin(seed)]);
        const extra = [];
        for (const u of Array.isArray(raw) ? raw : []) {
            const o = origin(u);
            if (!o || seen.has(o)) continue;
            seen.add(o);
            extra.push(o);
            if (extra.length >= MAX_CANDIDATES) break;
        }
        const titleProven = async (cand, ctx, rows) => {
            const row = (rows || []).find((r) => r && typeof r.url === 'string' && /^https?:\/\//i.test(r.url));
            if (!row) {
                console.warn(`[heal] ${name} reject ${cand} no-playable-row`);
                return false;
            }
            const fetchFn = budget.wrap(proof.proofFetch());
            if (!(await titleProof(name, cand, rows, tmdbId || DEFAULT_TMDB, fetchFn))) return false;
            if (budget.gets + BYTE_GETS > budget.max) {
                console.warn(`[heal] ${name} reject ${cand} byte-check no budget ${budget.gets}/${budget.max}`);
                return false;
            }
            const v = await verifyOne(row, { fetchImpl: fetchFn });
            if (!(v && v.ok === true)) {
                console.warn(`[heal] ${name} reject ${cand} byte-check ${(v && v.reason) || 'failed'}`);
                return false;
            }
            console.warn(`[heal] ${name} byte-check ${cand} ok`);
            return true;
        };
        return { budget, extra, titleProven };
    };
}

module.exports = { candidateRun, MAX_CANDIDATES, BYTE_GETS };
