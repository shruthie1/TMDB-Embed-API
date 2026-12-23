'use strict';
// A 301/302/307/308 from a configured base as a move CANDIDATE, never as an
// answer. 2026-12-23 12:20-15:31 UTC: m1.multimovies.bar and hdplay4u.tv began
// answering 301 to m1.multimovies.living and hdplay4u.net (same path). Nothing
// healed: the publisher page multimovies.wtf no longer resolves, and every
// redirect was refused or read as parser drift.
//
// A candidate must be: a 301/302/307/308 Location, https, a public origin (no
// port, no credentials), the SAME path and query as the request (a login,
// captcha, parking or ad page lands elsewhere), and the same registrable brand
// label under a different single-label ICANN suffix or subdomain
// (m1.multimovies.bar -> m1.multimovies.living, hdplay4u.tv -> hdplay4u.net).
// A private suffix (pages.dev, workers.dev) or a multi-label suffix (co.uk)
// is refused: there a "sibling" is anyone's name. One hop only: the caller
// never follows a candidate's own redirect.
//
// The caller adopts a candidate only after that provider's own title/ID/byte
// proof passes on it, and stores it with upstreamBase (lease + repair history).
// Any other redirect is refused and described as "moved to <host>, needs
// approval" (lib/selfheal/classify.js rule moved, lib/selfheal/needs.js).

const { parse } = require('tldts');
const { publicBase } = require('../mmhub/publishedSources');

const MOVE_STATUS = new Set([301, 302, 307, 308]);

function brandOf(host) {
    const p = parse(String(host || ''), { allowPrivateDomains: true });
    if (!p.domain || !p.domainWithoutSuffix) return null;
    return { brand: p.domainWithoutSuffix.toLowerCase(), suffix: String(p.publicSuffix || '').toLowerCase(), icann: p.isIcann === true };
}

/**
 * The move this redirect proposes.
 *   null                      not a 301/302/307/308 with a Location, or same host
 *   { origin, to, status }    a candidate: prove it before adopting it
 *   { refused, to, status }   never follow it; `refused` says why
 */
function candidate(requestUrl, status, location) {
    if (!MOVE_STATUS.has(Number(status)) || !location) return null;
    let from; let to;
    try { from = new URL(requestUrl); to = new URL(String(location), from); } catch { return null; }
    if (to.host.toLowerCase() === from.host.toLowerCase()) return null;
    const out = { to: to.hostname.toLowerCase(), status: Number(status) };
    if (to.protocol !== 'https:') return { ...out, refused: 'not https' };
    if (to.username || to.password || to.hostname.endsWith('.') || !publicBase(to.origin)) return { ...out, refused: 'not a public origin' };
    if (to.pathname !== from.pathname || to.search !== from.search) return { ...out, refused: 'different path' };
    const a = brandOf(from.hostname); const b = brandOf(to.hostname);
    if (!a || !b || a.brand !== b.brand) return { ...out, refused: 'different brand' };
    if (!a.icann || !b.icann || a.suffix.includes('.') || b.suffix.includes('.')) return { ...out, refused: 'shared or multi-label suffix' };
    return { ...out, origin: to.origin };
}

// Review 2026-12-24: a proven redirect move is stored with the normal heal
// TTL (upstreamBase TTL_MS, 7 days), not the 6 h publisher lease, so an
// installed APK is not sent back to the dead host when a lease lapses.
// Returns true when the value is live after the write (false: an admin undid
// it, lib/selfheal/history.js blocks it).
function store(name, field, value, evidence) {
    const up = require('../../utils/upstreamBase');
    up.setField(name, field, value, 'redirect', undefined, { ttlMs: up.TTL_MS, ...(evidence ? { evidence } : {}) });
    const h = up.getField(name, field);
    return Boolean(h && h.value === value);
}

// A successful read on a stored redirect move renews it once under half its
// life is left. Same value: no new history row (upstreamBase.setField).
function renew(name, field, value, now = Date.now()) {
    const up = require('../../utils/upstreamBase');
    const h = up.getField(name, field);
    if (!h || h.how !== 'redirect' || h.value !== value) return false;
    const left = Number(h.expiresAt || Number(h.verifiedAt) + up.TTL_MS) - now;
    if (left >= up.TTL_MS / 2) return false;
    up.setField(name, field, value, 'redirect', h.over, { ttlMs: up.TTL_MS, ...(h.evidence ? { evidence: h.evidence } : {}) });
    return true;
}

/** One line for logs and stored errors; classify.js reads it as rule `moved`. */
function describe(fromBase, c) {
    if (!c) return null;
    return `HTTP ${c.status} moved to ${c.to}${c.refused ? `, needs approval (${c.refused})` : ''}`;
}

// How a move of each configured base is handled (guard test:
// test/redirectMove.test.js). path:
//   rediscover  providers/registry.js -> utils/upstreamBase.rediscover: the
//               base's redirect is a candidate, adopted only after the
//               provider's own resolve + title proof (makeVerify).
//   mmhub       lib/mmhub/page.js read(): title-ID proof on the catalog page.
//   hubcloud    providers/hubcloud.js: player page TMDB/IMDb identity proof.
//   catalog     no base of its own; its host comes from the MultiMovies page.
//   none        not covered; `why` says why.
const COVERAGE = Object.freeze({
    mmhub: { path: 'mmhub', proof: 'watchConfig server URLs name the TMDB/IMDb id' },
    hubcloud: { path: 'hubcloud', proof: 'player page item.tmdb_id / imdb_id' },
    cineverse: { path: 'catalog' },
    gdmirror: { path: 'catalog' },
    mapple: { path: 'rediscover', proof: 'own resolve + title proof' },
    vaplayer: { path: 'rediscover', proof: 'own resolve + title proof' },
    castletv: { path: 'rediscover', proof: 'own resolve + title proof' },
    multimovies: { path: 'rediscover', proof: 'own resolve + title proof (VidBolt bases)' },
    vidrock: { path: 'rediscover', proof: 'own resolve + title proof' },
    vidrift: { path: 'rediscover', proof: 'own resolve + title proof' },
    onetouchtv: { path: 'rediscover', proof: 'own resolve + title proof' },
    showsst: { path: 'rediscover', proof: 'own resolve + title proof' },
    nexus: { path: 'rediscover', proof: 'candidates: title proof + media byte check' },
    insertunit: { path: 'none', why: 'no heal path and no candidate list; a move shows on the admin page only' },
    vidout: { path: 'none', why: 'base on a private suffix (pages.dev): a sibling is anyone\'s name' },
    netmirror: { path: 'none', why: 'redirect:error by design; no live test allowed (CLAUDE.md rule 5)' },
});

module.exports = { store, renew, candidate, describe, brandOf, COVERAGE, MOVE_STATUS };
