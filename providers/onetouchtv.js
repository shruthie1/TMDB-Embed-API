// onetouchtv: the server-only heal facts of the OneTouchTV record. Its rows come from the json-source
// engine (lib/providers/records.json, providers/types/json-source.js); this file keeps only what
// providers/registry.js healFactsOf reads:
//   - UPSTREAM: the host heal (utils/upstreamBase.js); its healRun validator (lib/selfheal/onetouchtv.js)
//     asks a candidate host for RRR and its detail, so the decrypt and the title match stay here.
//   - keyHeal: the key heal (lib/selfheal/keys.js) when the AES key stops decrypting.
const { createDecipheriv } = require('crypto');
const { findBestMatch } = require('../utils/titleMatch');

const MAIN_URL = 'https://api3.devcorp.me';
const AES_KEY = Buffer.from('im72charPasswordofdInitVectorStm', 'utf8');
const AES_IV = Buffer.from('im72charPassword', 'utf8');
const FETCH_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    'Referer': 'https://onetouchtv.xyz/'
};
// Today's values; routes/resolve-config.json carries the same (provider
// self-heal Task 3).
const CONFIG_DEFAULTS = {
    bases: [MAIN_URL], front: 'https://onetouchtv.xyz',
    key: AES_KEY.toString('utf8'), iv: AES_IV.toString('utf8'),
};
const upstream = require('../utils/upstreamBase');
const selfheal = require('../lib/selfheal/config');
// Read per call: a remote config edit or a heal applies without a restart.
const ottSeed = () => selfheal.cfg('onetouchtv', 'bases', CONFIG_DEFAULTS.bases)[0].replace(/\/+$/, '');
const ottFront = () => selfheal.cfg('onetouchtv', 'front', CONFIG_DEFAULTS.front).replace(/\/+$/, '');
// player: the front page whose main.dart.js names the api host (Task 6 scans it).
// verifyTitle: RRR 579974 (onetouchtv has no Inception; review I3/M8).
// healRun: the candidate must find RRR and its detail itself (lib/selfheal/onetouchtv.js).
const UPSTREAM = {
    name: 'onetouchtv', get seed() { return ottSeed(); }, player: () => ottFront(),
    verifyTitle: { tmdbId: '579974', mediaType: 'movie' },
    healRun: () => require('../lib/selfheal/onetouchtv').createRun({
        fetchOnce: (url) => fetchEncryptedOnce(url),
        findBestOttMatch: (...a) => findBestOttMatch(...a),
        bases: () => selfheal.cfg('onetouchtv', 'bases', CONFIG_DEFAULTS.bases),
        front: () => ottFront(),
    }),
};
function mainUrl() { return upstream.getBase('onetouchtv', ottSeed()); }
function fetchHeaders() { return { ...FETCH_HEADERS, Referer: `${ottFront()}/` }; }
function aesKeyIv() {
    // A key under test in a heal run (lib/selfheal/keys.js withTrial) first.
    const keys = require('../lib/selfheal/keys');
    const k = keys.trial('onetouchtv', 'key') || selfheal.cfg('onetouchtv', 'key', CONFIG_DEFAULTS.key);
    const iv = keys.trial('onetouchtv', 'iv') || selfheal.cfg('onetouchtv', 'iv', CONFIG_DEFAULTS.iv);
    if (Buffer.byteLength(k) !== 32 || Buffer.byteLength(iv) !== 16) return [AES_KEY, AES_IV];
    return [Buffer.from(k, 'utf8'), Buffer.from(iv, 'utf8')];
}
const FETCH_TIMEOUT_MS = 15000;

function decrypt(encoded) {
    let s = encoded
        .replace(/-_\./g, '/')
        .replace(/@/g, '+')
        .replace(/\s+/g, '');
    const pad = s.length % 4;
    if (pad !== 0) s += '='.repeat(4 - pad);

    const buf = Buffer.from(s, 'base64');
    // Review I1: a moved host often answers 200 with HTML (parked page, SPA
    // catch-all). That is not a key failure: throw a plain error the
    // classifier calls `drift`, so the host streak counts and a rediscover
    // can run. Ciphertext = base64 alphabet only, AES blocks after decode.
    if (!/^[A-Za-z0-9+/=_.@-]+$/.test(s) || buf.length === 0 || buf.length % 16 !== 0) {
        const head = String(encoded).trim().slice(0, 1) === '<' ? 'html' : 'other';
        const err = new Error(`onetouchtv: upstream body is not ciphertext (${head}, ${String(encoded).length} chars)`);
        err.notCiphertext = true;
        throw err;
    }
    const [key, iv] = aesKeyIv();
    // A wrong key gives bad padding or garbage: one message the classifier
    // calls `key` (Task 6), and no retry (the same key fails again).
    try {
        const decipher = createDecipheriv('aes-256-cbc', key, iv);
        const dec = Buffer.concat([decipher.update(buf), decipher.final()]);
        return JSON.parse(dec.toString('utf8'));
    } catch (e) {
        const err = new Error(`onetouchtv: decrypt to JSON failed: ${e.message}`);
        err.keyError = true;
        throw err;
    }
}

async function fetchEncryptedOnce(url) {
    const res = await fetch(url, {
        headers: fetchHeaders(),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
    });
    if (!res.ok) {
        const err = new Error(`HTTP ${res.status} from ${url}`);
        err.status = res.status;
        throw err;
    }
    const text = await res.text();
    const parsed = decrypt(text);
    return parsed.result;
}

// Retry only what can change on a second try: network errors, timeouts and
// 5xx. A 4xx is the origin's answer; asking again three times only added

const TYPE_MAP = {
    movie: new Set(['movie']),
    series: new Set(['drama', 'variety', 'anime'])
};

function isTypeCompatible(stremioType, onetouchType) {
    const allowed = TYPE_MAP[stremioType];
    if (!allowed) return true;
    return allowed.has(onetouchType.toLowerCase());
}

/** "RRR (2022)" -> { title: 'RRR', year: 2022 }; no trailing "(YYYY)" -> { title, year: null }. */
function splitTitleYear(value) {
    const t = String(value || '');
    const m = /^(.*\S)\s+\((\d{4})\)\s*$/.exec(t);
    return m ? { title: m[1], year: parseInt(m[2], 10) } : { title: t, year: null };
}

function findBestOttMatch(results, title, year, stremioType, targetSeason) {
    if (results.length === 0) return null;

    const filtered = results.filter((r) => isTypeCompatible(stremioType, r.type));

    if (filtered.length === 0) return null;

    // "RRR (2022)": the trailing year is not part of the title (a title under
    // four letters must match exactly). It is stripped for comparison, and a
    // stated year more than one off the wanted year rejects the row.
    const candidates = filtered.map((r) => ({ r, split: splitTitleYear(r.title) }))
        .filter(({ split }) => !split.year || !year || Math.abs(split.year - Number(year)) <= 1)
        .map(({ r, split }) => ({
        title: split.title,
        year: parseInt(r.year, 10) || undefined,
        type: stremioType,
        season: targetSeason ?? undefined,
        raw: r
    }));

    const { best } = findBestMatch(
        {
            title,
            year: year ?? undefined,
            type: stremioType,
            season: targetSeason ?? undefined
        },
        candidates,
        { provider: 'OneTouchTV' }
    );

    return best ? best.raw : null;
}


// Task 6: what the key heal run needs from onetouchtv. One api GET for a
// fresh ciphertext (search "RRR"), then lib/selfheal/keys.js reads
// <front>/main.dart.js (1 GET). The registry adds verify and the trigger.
function keyHeal(fetchFn) {
    const keys = require('../lib/selfheal/keys');
    return {
        current: () => { const [k, iv] = aesKeyIv(); return { key: k.toString('utf8'), iv: iv.toString('utf8') }; },
        extract: async () => {
            const r = await fetchFn(`${mainUrl()}/vod/search?keyword=RRR`, { headers: fetchHeaders(), signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
            if (!r || !r.ok) throw new Error(`api HTTP ${r && r.status}`);
            const sample = (await r.text()).trim();
            const out = await keys.bundleCbcKey({ fetch: fetchFn, front: ottFront(), sample, headers: fetchHeaders(), label: 'onetouchtv' });
            return out && out.key ? { key: out.key, iv: out.iv } : null;
        },
    };
}

module.exports = { UPSTREAM, keyHeal, CONFIG_DEFAULTS, _internal: { mainUrl, decrypt, fetchHeaders, aesKeyIv, fetchEncryptedOnce, findBestOttMatch, splitTitleYear } };
