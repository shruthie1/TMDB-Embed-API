// vidrock: the server-only heal facts of the Vidrock record. Its rows come from the json-source engine
// (lib/providers/records.json, providers/types/json-source.js); this file keeps only what
// providers/registry.js healFactsOf reads:
//   - UPSTREAM: the host heal (utils/upstreamBase.js).
//   - keyHeal: the key heal (lib/selfheal/keys.js) when the stream key stops decrypting.
const upstream = require('../utils/upstreamBase');
const selfheal = require('../lib/selfheal/config');

const API_BASE = 'https://vidrock.net';
const STREAM_KEY = Buffer.from('7f3e9c2a8b5d1f4e6a9c3b7d2e5f8a1c4b6d9e2f5a8c1b4d7e9f2a5c8b1d4e7f', 'hex');
const HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) '
        + 'Chrome/137.0.0.0 Safari/537.36',
    Referer: 'https://vidrock.net/',
    Origin: 'https://vidrock.net',
};
const CONFIG_DEFAULTS = { bases: [API_BASE], key: STREAM_KEY.toString('hex') };
const vidrockSeed = () => selfheal.cfg('vidrock', 'bases', CONFIG_DEFAULTS.bases)[0].replace(/\/+$/, '');
const UPSTREAM = { name: 'vidrock', get seed() { return vidrockSeed(); }, get extra() { return selfheal.cfg('vidrock', 'bases', CONFIG_DEFAULTS.bases).slice(1); }, verifyTitle: { tmdbId: '579974', mediaType: 'movie' } };
function apiBase() { return upstream.getBase('vidrock', vidrockSeed()); }
function headers() {
    const b = apiBase();
    return { ...HEADERS, Referer: `${b}/`, Origin: b };
}
function streamKey() {
    // A key under test in a heal run (lib/selfheal/keys.js withTrial) first.
    const hex = require('../lib/selfheal/keys').trial('vidrock', 'key') || selfheal.cfg('vidrock', 'key', CONFIG_DEFAULTS.key);
    return /^[0-9a-f]{64}$/i.test(hex) ? Buffer.from(hex, 'hex') : STREAM_KEY;
}
const API_TIMEOUT_MS = 10000;

// Task 6: what the key heal run needs from vidrock. One API GET for a fresh
// ciphertext, then lib/selfheal/keys.js reads the page and its bundle (2 GETs).
// The registry adds the verify (own resolve + title proof) and the trigger.
function keyHeal(fetchFn) {
    const keys = require('../lib/selfheal/keys');
    return {
        current: () => ({ key: streamKey().toString('hex') }),
        extract: async () => {
            const r = await fetchFn(`${apiBase()}/api/movie/${UPSTREAM.verifyTitle.tmdbId}`, { headers: headers(), signal: AbortSignal.timeout(API_TIMEOUT_MS) });
            if (!r || !r.ok) throw new Error(`api HTTP ${r && r.status}`);
            const body = await r.json().catch(() => null);
            const sample = Object.values(body || {}).map((e) => e && typeof e === 'object' && e.url).find(Boolean);
            if (!sample) { console.warn('[heal] vidrock key none: no ciphertext in the api answer'); return null; }
            return keys.bundleGcmKey({ fetch: fetchFn, base: apiBase(), sample, headers: headers(), label: 'vidrock' });
        },
    };
}

module.exports = { UPSTREAM, keyHeal, HEADERS, CONFIG_DEFAULTS, _internal: { apiBase, headers, streamKey } };
