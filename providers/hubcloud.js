'use strict';
const page = require('../lib/mmhub/page');
const player = require('../lib/mmhub/hubcloudPage');
const { fetchPublic, publicBase } = require('../lib/mmhub/publishedSources');
const { quotaError } = require('../lib/mmhub/upstreamFailure');
const { rowFromMaster, runtimeCheck } = require('../lib/media/taggedHlsRow');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
// sealSecrets: the v2 seal secret, first is current, the rest are fallbacks
// (contract shared with the APK and the self-heal job; lib/mmhub/hubcloudV2.js).
const CONFIG_DEFAULTS = Object.freeze({ enabled: true, base: 'https://hdplay4u.tv', budgetMs: 12000,
    sealSecrets: Object.freeze(['f7329be5140bfa12d1865b74cb5b39a310bf83344e86a977dce89065d549f926']) });
const MAX_BUDGET_MS = 16000;
const _deps = { catalog: page.read, read: fetchPublic,
    runtimeMinutes: id => require('../lib/selfheal/proof').runtimeMinutes(id), now: Date.now,
    config: () => {
        const settings = require('../lib/selfheal/config');
        return Object.fromEntries(Object.entries(CONFIG_DEFAULTS).map(([key, fallback]) => [key, settings.cfg('hubcloud', key, fallback)]));
    } };
const limitedUntil = new Map();
// Master hosts: a title lists a primary host and up to 3 relays (`rv`) that
// serve the same path. Like player.js (pa_q), a host that failed is skipped
// for 12 h and the last host that worked goes first when a title lists it.
// Hosts are only reordered or skipped, never added.
const BAD_HOST_MS = 12 * 3600 * 1000;
const BAD_HOST_MAX = 64;
const badHosts = new Map();
let goodHost = null;
function markBad(host, ms = BAD_HOST_MS) {
    if (!badHosts.has(host) && badHosts.size >= BAD_HOST_MAX) badHosts.delete(badHosts.keys().next().value);
    badHosts.set(host, Math.max(badHosts.get(host) || 0, _deps.now() + ms));
    if (goodHost === host) goodHost = null;
}
function hostOrder(url, relays) {
    const primary = new URL(url).origin;
    const all = [primary, ...relays.filter(h => h !== primary)];
    const now = _deps.now();
    for (const [host, until] of badHosts) if (until <= now) badHosts.delete(host);
    let order = all.filter(h => !badHosts.has(h));
    // Every listed host failed lately: try them all in page order instead of
    // giving up on the title for 12 h.
    if (!order.length) order = all;
    if (goodHost && order.includes(goodHost)) order = [goodHost, ...order.filter(h => h !== goodHost)];
    return order;
}
const isPlaylist = text => typeof text === 'string' && text.replace(/^\uFEFF/, '').trimStart().startsWith('#EXTM3U');

function active(signal) { if (signal.aborted) throw signal.reason || new Error('HubCloud cancelled'); }
function notListed() { return Object.assign([], { notListed: true }); }
async function bounded(promise, signal) {
    active(signal);
    let cancelled;
    const abort = new Promise((_, reject) => { cancelled = () => reject(signal.reason); signal.addEventListener('abort', cancelled, { once: true }); });
    try { return await Promise.race([promise, abort]); }
    finally { signal.removeEventListener('abort', cancelled); }
}

// Fetch a master from its own host, then the same path and query on each relay.
// A 429 keeps its cooldown meaning and stops here; a cancel is not a host fault.
// The returned url is the host that worked, so relative URIs resolve to it.
async function readMaster(url, relays, read, signal) {
    let last;
    for (const host of hostOrder(url, relays)) {
        active(signal);
        const target = new URL(url);
        const candidate = host + target.pathname + target.search;
        try {
            const master = await read(candidate);
            if (!isPlaylist(master.text)) throw new Error('HubCloud master is not a playlist');
            badHosts.delete(host);
            goodHost = new URL(master.url).origin === host ? host : goodHost;
            return master;
        } catch (error) {
            active(signal);
            if (error.status === 429) throw error;
            markBad(host);
            last = error;
        }
    }
    throw last || new Error('HubCloud master unavailable');
}

async function getHubcloudStreams(tmdbId, mediaType = 'movie', season = null, episode = null, options = {}) {
    if (options.signal?.aborted) throw options.signal.reason || new Error('HubCloud cancelled');
    // Read one configuration snapshot for this call; a later call gets the new approved base.
    const config = _deps.config();
    if (config.enabled === false) return notListed();
    const origin = publicBase(config.base);
    if (!origin) throw new Error('HubCloud configured base is not a public HTTPS origin');
    const budget = Number(config.budgetMs);
    const budgetMs = Number.isFinite(budget) ? Math.max(1000, Math.min(MAX_BUDGET_MS, budget)) : CONFIG_DEFAULTS.budgetMs;
    if (mediaType !== 'movie' && !(Number(season) > 0 && Number(episode) > 0)) return notListed();
    const until = limitedUntil.get(origin) || 0;
    // The cooldown is this provider's whole upstream limiting us: a provider
    // throttle (lib/mmhub/upstreamFailure throttleSeconds), not a breaker miss.
    if (_deps.now() < until) throw Object.assign(new Error('HubCloud upstream cooldown'), {
        status: 429, retryAfter: Math.ceil((until - _deps.now()) / 1000), throttleScope: 'provider',
    });
    limitedUntil.delete(origin);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(new DOMException('HubCloud budget spent', 'TimeoutError')), budgetMs);
    timeout.unref?.();
    const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
    const ctx = { tmdbId: String(tmdbId), type: mediaType === 'movie' ? 'movie' : 'tv', season, episode };
    const rows = [];
    let partial = false;
    let mismatched = 0;
    try {
        active(signal);
        const catalog = await _deps.catalog(ctx, { signal });
        active(signal);
        if (!catalog) throw new Error('HubCloud catalog lookup unavailable');
        if (catalog.notListed) return notListed();
        const server = catalog.servers?.find(s => /^hubcloud$/i.test(s.name));
        if (!server) return notListed();
        // A catalog label cannot approve a host. It must match this call's configured base.
        if (new URL(server.url).origin !== origin) throw new Error('HubCloud player host not supported');
        const headers = { 'User-Agent': UA, Referer: `${origin}/`, Origin: origin };
        const read = async (url, sameOrigin = false) => {
            const visited = new Set();
            for (let redirects = 0; redirects <= 2; redirects++) {
                active(signal);
                const target = player.publicUrl(url);
                if (!target || (sameOrigin && new URL(target).origin !== origin)) throw new Error('HubCloud untrusted redirect');
                const parsedUrl = new URL(target); parsedUrl.hash = ''; url = parsedUrl.href;
                if (visited.has(url)) throw new Error('HubCloud redirect cycle');
                visited.add(url);
                const response = await _deps.read(url, { signal, headers, maxBytes: 1024 * 1024 });
                active(signal);
                const quota = quotaError(response, 'HubCloud');
                if (quota) {
                    // Only the configured origin's own 429 starts the provider
                    // cooldown (provider-scope throttle). A relay or CDN 429 is
                    // that host's: it is skipped like a failed host (badHosts),
                    // and HubCloud keeps serving (review 2026-12-19 finding 3).
                    const from = new URL(url).origin;
                    if (from === origin) {
                        if (!limitedUntil.has(origin) && limitedUntil.size >= 32) limitedUntil.delete(limitedUntil.keys().next().value);
                        limitedUntil.set(origin, Math.max(limitedUntil.get(origin) || 0, _deps.now() + Math.min(86400, quota.retryAfter) * 1000));
                        quota.throttleScope = 'provider';
                    } else {
                        markBad(from, Math.min(86400, quota.retryAfter) * 1000);
                        quota.host = from;
                    }
                    throw quota;
                }
                if (response.status >= 300 && response.status < 400 && response.location) {
                    if (redirects === 2) throw new Error('HubCloud redirect limit');
                    url = new URL(response.location, url).href;
                    continue;
                }
                // Review 2026-12-20: a 404 on the player page (sameOrigin: the
                // configured origin, reached from a catalogue that lists the
                // title) means the host answered and this title's page is gone.
                // A title miss, not a provider fail (registry noteUpstream,
                // apiServer breaker). A master or relay 404 is not this path.
                if (response.status !== 200) throw Object.assign(new Error(`HubCloud upstream HTTP ${response.status}`),
                    { status: response.status, ...(sameOrigin && response.status === 404 ? { titleEmpty: true } : {}) });
                return { ...response, url };
            }
            throw new Error('HubCloud redirect limit');
        };
        const body = await read(server.url, true);
        const parsed = player.parse(body.text, ctx, { secrets: config.sealSecrets, signal, deadline: Date.now() + budgetMs });
        partial = parsed.incomplete;
        let runtime = parsed.runtimeMinutes;
        if (ctx.type === 'movie') {
            // Keep the existing TMDB runtime guard; page runtime is a conservative fallback.
            try { runtime = await bounded(_deps.runtimeMinutes(ctx.tmdbId), signal) || runtime; }
            catch (error) { active(signal); }
        }
        // Review 2 2026-12-19 N7: a relay or CDN 429 is that host's. Later
        // sources on other hosts are still tried; a source whose every host
        // answered 429 in this call is skipped. Only the configured origin's
        // 429 (throttleScope 'provider') stops the loop.
        const throttled = new Set();
        let hostQuota = null;
        for (const source of parsed.sources) {
            active(signal);
            let hosts = [];
            try { hosts = [new URL(source.url).origin, ...(parsed.relays || [])]; } catch { /* readMaster rejects it */ }
            if (hosts.length && hosts.every((h) => throttled.has(h))) { partial = true; continue; }
            try {
                const master = await readMaster(source.url, parsed.relays || [], read, signal);
                const row = rowFromMaster(master.text, master.url, { provider: 'hubcloud', display: 'HubCloud', headers });
                if (!row) throw new Error('HubCloud master has no variants');
                const check = await runtimeCheck(master.text, master.url, runtime, read);
                active(signal);
                if (check.verdict === 'mismatch') { mismatched++; continue; }
                rows.push({ ...row, providerGroup: 'MultiMovies', serverLabel: source.label ? `HubCloud / ${source.label}` : 'HubCloud',
                    // Seek thumbnails: URLs only, never fetched here (off the playback path).
                    // Same Referer as the master: without it the host answers 302 to google.com.
                    ...(source.thumbs ? { thumbnails: { ...source.thumbs, headers } } : {}) });
            } catch (error) {
                active(signal);
                partial = true;
                if (error.status === 429 && error.throttleScope === 'provider') { if (!rows.length) throw error; break; }
                if (error.status === 429) { if (error.host) throttled.add(error.host); hostQuota = error; }
            }
        }
        // Every source hit a host 429: the caller still sees a (host-scope) 429.
        if (!rows.length && hostQuota) throw hostQuota;
        if (!rows.length && mismatched && !partial) return notListed();
        if (!rows.length) throw new Error('HubCloud has no verified playable source');
        if (partial) rows.upstreamError = 'Some HubCloud streams were unavailable';
        return rows;
    } catch (error) {
        // An owner cancellation always wins. A deadline can retain rows already verified.
        if (options.signal?.aborted) throw options.signal.reason || error;
        if (rows.length && controller.signal.aborted) return Object.assign(rows, { upstreamError: 'HubCloud lookup incomplete' });
        throw error;
    } finally { clearTimeout(timeout); }
}

module.exports = { getHubcloudStreams, CONFIG_DEFAULTS, _deps, _reset: () => { limitedUntil.clear(); badHosts.clear(); goodHost = null; },
    _hosts: () => ({ bad: [...badHosts.keys()], good: goodHost }),
    CANARY_TITLE: { tmdbId: '1709391', mediaType: 'movie' } };
