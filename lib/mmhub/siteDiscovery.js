'use strict';

const { publicBase, fetchPublic } = require('./publishedSources');
const { boundedText, discard } = require('./boundedText');
const cheerio = require('cheerio');
const PUBLISHER = 'https://multimovies.wtf/';
const LEASE_MS = 6 * 60 * 60 * 1000;
const leases = new Map();

function active(seed, now = Date.now()) {
    const lease = leases.get(seed);
    if (!lease || now >= lease.until) { leases.delete(seed); return seed; }
    return lease.site;
}

async function published({ fetch, signal, ua } = {}) {
    if (signal?.aborted) throw signal.reason;
    const options = {
        redirect: 'error', headers: { 'User-Agent': ua || 'Mozilla/5.0' },
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000),
    };
    const response = await (fetch ? fetch(PUBLISHER, options) : fetchPublic(PUBLISHER, options));
    if (!(response.status >= 200 && response.status < 300)) { await discard(response); return null; }
    const html = fetch ? await boundedText(response, options.signal) : response.text;
    if (signal?.aborted) throw signal.reason;
    if (html.length > 1024 * 1024) return null;
    const $ = cheerio.load(html);
    const counts = new Map();
    $('a[href]').each((_i, link) => {
        const site = publicBase($(link).attr('href'));
        if (site && /^https:\/\/[a-z0-9-]+\.multimovies\.[a-z]{2,}$/i.test(site))
            counts.set(site, (counts.get(site) || 0) + 1);
    });
    return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
}

// Called only after the catalog's normal title-ID proof has accepted the candidate.
// ms: the lease length; a proven redirect move passes the stored heal's TTL
// so the in-memory lease and the stored one agree (review 2026-12-24).
function accept(seed, site, now = Date.now(), ms = LEASE_MS) {
    if (!publicBase(site)) return;
    if (leases.size >= 16) leases.delete(leases.keys().next().value);
    leases.set(seed, { site, until: now + ms });
}

module.exports = { active, published, accept, PUBLISHER, LEASE_MS, _reset: () => leases.clear() };
