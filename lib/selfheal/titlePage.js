'use strict';
// The MultiMovies title page names the live host of BOTH VidBolt (multimovies
// provider) and Vidrift: watchConfig.initialServers lists each server with its
// embed URL (measured 2026-11-21 on the saved Inception page: 6 servers,
// "Vidrift" https://embed.vidrift.net/embed/movie/27205, "Vidbolt"
// https://vidbolt.xyz/movie/27205).
//
// One run = 3 GETs: landing page (current site), search, title page. The
// parsed result is memoised for 30 min, so a heal of the other provider in that
// window makes no title-page GET. The memo only OFFERS hosts; each provider
// validates on its own before anything is adopted.
//
// Spec: docs/superpowers/specs/2026-11-21-provider-selfheal-design.md
// section 5, "multimovies (VidBolt) and vidrift: shared discovery chain".

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 '
    + '(KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36';
const MEMO_MS = 30 * 60 * 1000;
const PROBE_QUERY = 'inception';
const PROBE_TMDB = '27205';

/** Most frequent `https://<x>.multimovies.<tld>` origin on the page, or null. */
function currentSite(html) {
    const counts = new Map();
    for (const m of String(html || '').matchAll(/https?:\/\/[a-z0-9-]+\.multimovies\.[a-z]{2,}/gi)) {
        const o = m[0].toLowerCase();
        counts.set(o, (counts.get(o) || 0) + 1);
    }
    let best = null;
    for (const [o, n] of counts) if (!best || n > best[1]) best = [o, n];
    return best ? best[0] : null;
}

/** `/movie/inception-<n>` from the search page, or null. */
function titlePath(html) {
    const m = /href="(\/movie\/inception-\d+)"/i.exec(String(html || ''));
    return m ? m[1] : null;
}

// The object literal after `const watchConfig =`, by brace matching (strings
// respected). JSON only; never evaluated.
function watchConfig(html) {
    const s = String(html || '');
    const at = s.search(/const\s+watchConfig\s*=\s*\{/);
    if (at < 0) return null;
    const start = s.indexOf('{', at);
    let depth = 0; let inStr = false; let esc = false;
    for (let i = start; i < s.length; i++) {
        const c = s[i];
        if (inStr) {
            if (esc) esc = false;
            else if (c === '\\') esc = true;
            else if (c === '"') inStr = false;
            continue;
        }
        if (c === '"') inStr = true;
        else if (c === '{') depth++;
        else if (c === '}' && --depth === 0) {
            try { return JSON.parse(s.slice(start, i + 1)); } catch { return null; }
        }
    }
    return null;
}

/** URL of the initialServers entry whose name matches nameRe, or null. */
function serverUrl(html, nameRe) {
    const wc = watchConfig(html);
    const list = wc && Array.isArray(wc.initialServers) ? wc.initialServers : [];
    const hit = list.find((x) => x && typeof x.name === 'string' && nameRe.test(x.name.trim()) && typeof x.url === 'string');
    return hit ? hit.url : null;
}

/**
 * `{ origin, path }` from a full embed URL, with the path segment equal to
 * tmdbId replaced by `{id}`. null when no segment equals the id (an IMDb id or
 * a hash gives no path template).
 */
function pathFromUrl(url, tmdbId) {
    let u;
    try { u = new URL(url); } catch { return null; }
    const segs = u.pathname.split('/');
    const i = segs.findIndex((x) => x === String(tmdbId));
    if (i < 0) return null;
    segs[i] = '{id}';
    return segs.join('/') + (u.search || '');
}

const originOf = (url) => { try { const u = new URL(url); return `${u.protocol}//${u.host}`; } catch { return null; } };

// VidBolt's server button, anchored on its label; used when watchConfig is
// missing. Never a host match on the string "vidbolt".
const VIDBOLT_BUTTON_RE = /<button[^>]*data-url="(https?:\/\/[^\/"]+)\/movie\/\d+"[^>]*>(?:(?!<\/button>)[\s\S])*?server-name">\s*vidbolt\s*</i;

/** { origin, url } of the server named "Vidbolt", or null. */
function vidboltFromTitle(html) {
    const url = serverUrl(html, /^vidbolt$/i);
    if (url && originOf(url)) return { origin: originOf(url), url };
    const m = VIDBOLT_BUTTON_RE.exec(String(html || ''));
    return m ? { origin: m[1], url: null } : null;
}

/** { origin, url } of the server named "Vidrift", or null. Name match only. */
function vidriftFromTitle(html) {
    const url = serverUrl(html, /^vidrift$/i);
    return url && originOf(url) ? { origin: originOf(url), url } : null;
}

function parse(html) {
    return { vidbolt: vidboltFromTitle(html), vidrift: vidriftFromTitle(html) };
}

// ---- shared memo and offers ----

let catalogReader=null;
let memo = null; // { vidbolt, vidrift, site, at }
// Heal offers: provider -> Map(origin -> at). Review 2026-12-19 finding 2:
// device offers come from an open endpoint, so each provider keeps at most
// MAX_OFFERS (newest wins) for OFFER_TTL_MS, only public https origins on 443
// (or an origin the provider already knows), and a heal run tries them after
// its own candidates (vidrift.js / vidbolt.js), outside the validation cap.
//
// Review 2 2026-12-19 N4: a device offer is anonymous and its proof is content
// the candidate serves itself. So a device offer is handed to a heal run only
// once OFFER_MIN_REPORTERS distinct reporters (IPv4 /24, IPv6 /64, memory
// only) named it inside the TTL. A single anonymous offer is logged, kept for
// confirmation, and never checked. Server-read offers (the title page) need
// no second reporter.
const offers = new Map(); // provider -> Map(origin -> { at, trusted, reporters:Set })
const MAX_OFFERS = 5;
const OFFER_TTL_MS = 6 * 60 * 60 * 1000;
const OFFER_MIN_REPORTERS = 2;
const MAX_REPORTERS = 8;
let lookup = (host) => require('node:dns').promises.lookup(host, { all: true });

function fresh(now = Date.now()) { return memo && now - memo.at < MEMO_MS ? memo : null; }

/**
 * Fetch (or reuse) the title page. ctx.fetch is a counted fetch; ctx.site the
 * MultiMovies site to start from. Returns { site, html, vidbolt, vidrift,
 * memo:bool } or null when the chain broke ({ failedAt }).
 */
async function read(ctx, site) {
    if (catalogReader) {
        const configured = require('./config').cfg('mmhub','site',require('../mmhub/page').DEFAULTS.site);
        const kept=fresh();
        if(kept?.site===configured&&kept.html)return {...kept,memo:true};
        const result=await catalogReader({tmdbId:PROBE_TMDB,type:'movie'}, {site:configured,fetch:ctx.fetch,observe:false,details:async()=>({title:'Inception'})});
        if(!result)return {failedAt:'catalog'};
        const html='const watchConfig = '+JSON.stringify({initialServers:result.servers})+';';
        memo={...parse(html),site:result.site,html,at:Date.now()};
        return {...memo,memo:false};
    }
    const m = fresh();
    if (m && m.html) {
        console.warn(`[heal] titlepage memo-hit site=${m.site}`);
        return { ...m, memo: true };
    }
    const get = async (url, referer) => {
        const res = await ctx.fetch(url, { headers: { 'user-agent': UA, ...(referer ? { referer } : {}) } });
        if (!res || res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res && res.status} from ${url}`);
        return res.text();
    };
    const origin = String(site).replace(/\/+$/, '');
    let landing;
    try { landing = await get(`${origin}/`); } catch (e) {
        console.warn(`[heal] titlepage landing-failed ${origin}: ${e.message}`);
        return { failedAt: 'landing' };
    }
    const current = currentSite(landing) || origin;
    let search;
    try { search = await get(`${current}/search?q=${PROBE_QUERY}`, `${current}/`); } catch (e) {
        console.warn(`[heal] titlepage search-failed ${current}: ${e.message}`);
        return { failedAt: 'search' };
    }
    const p = titlePath(search);
    if (!p) {
        console.warn(`[heal] titlepage no-title-path ${current}`);
        return { failedAt: 'search' };
    }
    let html;
    try { html = await get(`${current}${p}`, `${current}/`); } catch (e) {
        console.warn(`[heal] titlepage title-failed ${current}${p}: ${e.message}`);
        return { failedAt: 'title' };
    }
    const parsed = parse(html);
    memo = { ...parsed, site: current, html, at: Date.now() };
    console.warn(`[heal] titlepage read site=${current} vidbolt=${(parsed.vidbolt && parsed.vidbolt.origin) || '-'} vidrift=${(parsed.vidrift && parsed.vidrift.origin) || '-'}`);
    return { ...memo, memo: false };
}

// A public https origin, or null. A non-443 port only when `known` (the
// provider's own configured origins) already lists it.
function acceptOrigin(host, known = []) {
    const { publicBase } = require('../mmhub/publishedSources');
    let u;
    try { u = new URL(String(host)); } catch { return null; }
    const origin = u.origin;
    if (publicBase(`${origin}/`)) return origin;
    const net = require('node:net');
    const known1 = (known || []).map((k) => { try { return new URL(String(k)).origin; } catch { return null; } });
    if (u.protocol === 'https:' && u.port && known1.includes(origin) && !net.isIP(u.hostname.replace(/^\[|\]$/g, ''))
        && !u.username && !u.password) return origin;
    return null;
}

/**
 * Offer `host` to `provider`'s next heal run as a titlepage candidate.
 * opts.from: 'device' | 'titlepage'; opts.known: origins the provider already
 * uses (a non-443 port is accepted only for those); opts.now: test seam.
 */
// The network a reporter is in: IPv4 /24, IPv6 /64. Two addresses in one
// network are one reporter.
function reporterNet(ip) {
    let v = String(ip || '').trim().toLowerCase();
    if (v.startsWith('::ffff:') && v.includes('.')) v = v.slice(7);
    if (/^\d+\.\d+\.\d+\.\d+$/.test(v)) return v.split('.').slice(0, 3).join('.');
    if (v.includes(':')) {
        const [head, tail = ''] = v.split('::');
        const h = head ? head.split(':') : [];
        const t = tail ? tail.split(':') : [];
        const full = [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t];
        return full.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, '')).join(':');
    }
    return v || 'unknown';
}

/**
 * opts.reporter: the device's IP (device offers only); memory only.
 */
function offer(provider, host, { from = 'titlepage', known = [], now = Date.now(), reporter = null } = {}) {
    if (!host) return;
    const origin = acceptOrigin(host, known);
    if (!origin) {
        console.warn(`[heal] titlepage offer ${provider} ${String(host).slice(0, 120)} rejected (not a public https origin)`);
        return;
    }
    if (!offers.has(provider)) offers.set(provider, new Map());
    const m = offers.get(provider);
    const prev = m.get(origin);
    const fresh1 = prev && now - prev.at <= OFFER_TTL_MS ? prev : null;
    const e = { at: now, trusted: Boolean(fresh1 && fresh1.trusted) || from !== 'device',
        reporters: new Set(fresh1 ? fresh1.reporters : []) };
    if (from === 'device' && e.reporters.size < MAX_REPORTERS) e.reporters.add(reporterNet(reporter));
    m.delete(origin);
    m.set(origin, e);
    while (m.size > MAX_OFFERS) m.delete(m.keys().next().value);
    const ready = e.trusted || e.reporters.size >= OFFER_MIN_REPORTERS;
    console.warn(`[heal] titlepage offer ${provider} ${origin} from=${from}`
        + (e.trusted ? '' : ` reporters=${e.reporters.size}/${OFFER_MIN_REPORTERS}${ready ? '' : ' (held: needs a second reporter)'}`));
}

/**
 * Live, confirmed offers for `provider`, newest last; those are cleared.
 * Unconfirmed device offers stay (until their TTL) for a second reporter.
 * Sync, no DNS.
 */
function takeOffers(provider, { now = Date.now() } = {}) {
    const m = offers.get(provider);
    if (!m) return [];
    const out = [];
    for (const [origin, e] of [...m]) {
        if (now - e.at > OFFER_TTL_MS) { m.delete(origin); continue; }
        if (e.trusted || e.reporters.size >= OFFER_MIN_REPORTERS) { out.push(origin); m.delete(origin); continue; }
        console.warn(`[heal] titlepage offer ${provider} ${origin} held: ${e.reporters.size} reporter(s), not checked`);
    }
    if (!m.size) offers.delete(provider);
    return out;
}

/** True when `hostname` resolves only to public addresses (the offer DNS check). */
async function publicHost(hostname) {
    const { publicAddress } = require('../mmhub/publishedSources');
    let addrs = [];
    try { addrs = await lookup(hostname); } catch { return false; }
    return addrs.length > 0 && addrs.every((a) => publicAddress(a.address));
}

/**
 * takeOffers, then drop any origin whose name does not resolve only to public
 * addresses (private, loopback, link-local: publishedSources.publicAddress).
 */
async function takePublicOffers(provider, opts = {}) {
    const { publicAddress } = require('../mmhub/publishedSources');
    const out = [];
    for (const origin of takeOffers(provider, opts)) {
        let addrs = [];
        try { addrs = await lookup(new URL(origin).hostname); } catch (e) {
            console.warn(`[heal] titlepage offer ${provider} ${origin} dropped: dns ${e.code || e.message}`);
            continue;
        }
        if (!addrs.length || addrs.some((a) => !publicAddress(a.address))) {
            console.warn(`[heal] titlepage offer ${provider} ${origin} dropped: non-public address`);
            continue;
        }
        out.push(origin);
    }
    return out;
}

function _setLookup(fn) { lookup = fn; }
function _reset() { memo = null; offers.clear(); lookup = (host) => require('node:dns').promises.lookup(host, { all: true }); }

module.exports = {
    useCatalogReader(reader) { catalogReader=reader;memo=null; },
    currentSite, titlePath, watchConfig, serverUrl, pathFromUrl,
    vidboltFromTitle, vidriftFromTitle, parse, originOf,
    read, offer, takeOffers, takePublicOffers, publicHost, reporterNet, fresh, _reset, _setLookup, MEMO_MS, PROBE_TMDB, UA,
    MAX_OFFERS, OFFER_TTL_MS, OFFER_MIN_REPORTERS,
};
