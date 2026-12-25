const { createDecipheriv } = require('crypto');
const { getDetails } = require('../utils/tmdb');
const { searchSpellings, findTitleMatch, findTitleMatches, compactTitle, otherNames, matchByOtherNames: sharedMatchByOtherNames, findExactTitleMatches } = require('../utils/titleMatch');
const filmIdentity = require('../lib/media/filmIdentity');
const { canonicalLanguage } = require('../utils/streamSchema');

const upstream = require('../utils/upstreamBase');
const hls = require('../lib/media/hlsManifest');
const tsLang = require('../lib/media/tsLanguages');
const languagesLater = require('../lib/media/languagesLater');
const rowLength = require('../lib/media/rowLength');
const { fetchText } = require('../lib/media/taggedHlsRow');
const { knownLanguage } = require('../utils/streamSchema');

// Seed only; castleBase() is the live host (utils/upstreamBase.js).
const CASTLE_BASE = 'https://api.hlowb.com';
const UPSTREAM = { name: 'castletv', get extra() { return selfheal.cfg('castletv', 'bases', CONFIG_DEFAULTS.bases).slice(1); } };
// Today's values; routes/resolve-config.json carries the same (provider
// self-heal Task 3). Remote config or a heal may replace them per call.
const CONFIG_DEFAULTS = {
    bases: [CASTLE_BASE],
    keySuffix: 'T!BgJB',
    apiVersions: { search: 'v1.1.0', details: 'v1.9.9', video: 'v2.0.1' },
};
const selfheal = require('../lib/selfheal/config');
// Read per call: a remote config edit or a heal applies without a restart.
const castleSeed = () => selfheal.cfg('castletv', 'bases', CONFIG_DEFAULTS.bases)[0];
Object.defineProperty(UPSTREAM, 'seed', { get: castleSeed, enumerable: true });
function castleBase() { return upstream.getBase('castletv', castleSeed()); }
function apiVersion(kind) {
    const v = selfheal.cfg('castletv', 'apiVersions', CONFIG_DEFAULTS.apiVersions);
    return typeof v[kind] === 'string' && /^v[\d.]+$/.test(v[kind]) ? v[kind] : CONFIG_DEFAULTS.apiVersions[kind];
}
const PKG = 'com.external.castle';
const CHANNEL = 'IndiaA';
const CLIENT = '1';
const LANG = 'en-US';

const API_HEADERS = {
    'User-Agent': 'okhttp/4.9.3',
    'Accept': 'application/json',
    'Accept-Language': 'en-US,en;q=0.9',
    'Connection': 'Keep-Alive'
};

const PLAYBACK_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36',
    'Accept': 'video/webm,video/ogg,video/*;q=0.9,application/ogg;q=0.7,audio/*;q=0.6,*/*;q=0.5',
    'Accept-Language': 'en-US,en;q=0.9',
    'Accept-Encoding': 'identity',
    'Connection': 'keep-alive',
    'Sec-Fetch-Dest': 'video',
    'Sec-Fetch-Mode': 'no-cors',
    'Sec-Fetch-Site': 'cross-site',
    'DNT': '1'
};

function castleSafeParse(text) {
    const safe = text.replace(/([:{[,]\s*)(\d{16,})/g, '$1"$2"');
    return JSON.parse(safe);
}

function deriveKey(securityKey) {
    const keyBytes = Buffer.from(securityKey, 'base64');
    const suffix = Buffer.from(selfheal.cfg('castletv', 'keySuffix', CONFIG_DEFAULTS.keySuffix), 'utf8');
    const combined = Buffer.concat([keyBytes, suffix]);
    if (combined.length < 16) {
        return Buffer.concat([combined, Buffer.alloc(16 - combined.length, 0)]);
    }
    return combined.subarray(0, 16);
}

function decryptCastle(cipherText, securityKey) {
    const key = deriveKey(securityKey);
    const decipher = createDecipheriv('aes-128-cbc', key, key);
    decipher.setAutoPadding(true);
    const decrypted = Buffer.concat([
        decipher.update(Buffer.from(cipherText, 'base64')),
        decipher.final()
    ]);
    return decrypted.toString('utf8');
}

async function castleRequest(url, options = {}) {
    const res = await fetch(url, {
        ...options,
        headers: { ...API_HEADERS, Referer: castleBase(), ...(options.headers || {}) },
        signal: AbortSignal.timeout(12000)
    });
    if (!res.ok) {
        throw new Error(`[CastleTV] HTTP ${res.status}: ${res.statusText}`);
    }
    return res;
}

async function extractCipher(res) {
    const text = await res.text();
    const trimmed = text.trim();
    if (!trimmed) throw new Error('[CastleTV] Empty response body');
    try {
        const parsed = JSON.parse(trimmed);
        if (parsed.data && typeof parsed.data === 'string') {
            return parsed.data.trim();
        }
    } catch {
        // Not JSON — raw cipher text
    }
    return trimmed;
}

function unwrap(obj) {
    if (obj && obj.data && typeof obj.data === 'object' && !Array.isArray(obj.data)) {
        return obj.data;
    }
    return obj;
}

async function getSecurityKey() {
    const url = `${castleBase()}/v0.1/system/getSecurityKey/1?channel=${CHANNEL}&clientType=${CLIENT}&lang=${LANG}`;
    const res = await castleRequest(url);
    const json = await res.json();
    if (json.code !== 200 || !json.data) {
        throw new Error(`[CastleTV] Security key error: ${JSON.stringify(json)}`);
    }
    return json.data;
}

async function searchCastle(secKey, keyword) {
    const params = new URLSearchParams({
        channel: CHANNEL,
        clientType: CLIENT,
        keyword,
        lang: LANG,
        mode: '1',
        packageName: PKG,
        page: '1',
        size: '30'
    });
    const res = await castleRequest(`${castleBase()}/film-api/${apiVersion('search')}/movie/searchByKeyword?${params}`);
    const cipher = await extractCipher(res);
    return castleSafeParse(decryptCastle(cipher, secKey));
}

async function getCastleDetails(secKey, movieId) {
    const url = `${castleBase()}/film-api/${apiVersion('details')}/movie?channel=${CHANNEL}&clientType=${CLIENT}&lang=${LANG}&movieId=${movieId}&packageName=${PKG}`;
    const res = await castleRequest(url);
    const cipher = await extractCipher(res);
    return castleSafeParse(decryptCastle(cipher, secKey));
}

async function getVideoByLanguage(secKey, movieId, episodeId, languageId, resolution) {
    const body = {
        mode: '1',
        appMarket: 'GuanWang',
        clientType: CLIENT,
        woolUser: 'false',
        apkSignKey: 'ED0955EB04E67A1D9F3305B95454FED485261475',
        androidVersion: '13',
        movieId,
        episodeId,
        languageId,
        isNewUser: 'true',
        resolution: resolution.toString(),
        packageName: PKG
    };
    const url = `${castleBase()}/film-api/${apiVersion('video')}/movie/getVideo2?clientType=${CLIENT}&packageName=${PKG}&channel=${CHANNEL}&lang=${LANG}`;
    const res = await castleRequest(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
    });
    const cipher = await extractCipher(res);
    return castleSafeParse(decryptCastle(cipher, secKey));
}

async function getVideoShared(secKey, movieId, episodeId, resolution) {
    const body = {
        mode: '1',
        appMarket: 'GuanWang',
        clientType: CLIENT,
        woolUser: 'false',
        apkSignKey: 'ED0955EB04E67A1D9F3305B95454FED485261475',
        androidVersion: '13',
        movieId,
        episodeId,
        isNewUser: 'true',
        resolution: resolution.toString(),
        packageName: PKG
    };
    const url = `${castleBase()}/film-api/${apiVersion('video')}/movie/getVideo2?clientType=${CLIENT}&packageName=${PKG}&channel=${CHANNEL}&lang=${LANG}`;
    const res = await castleRequest(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
    });
    const cipher = await extractCipher(res);
    return castleSafeParse(decryptCastle(cipher, secKey));
}

function resolutionLabel(res) {
    const map = { 1: '480p', 2: '720p', 3: '1080p' };
    return map[res] || `${res}p`;
}

const KNOWN_HEIGHTS = new Set([240, 360, 480, 540, 576, 720, 1080, 1440, 2160]);

function knownHeight(value) {
    const n = Number(value);
    return Number.isFinite(n) && KNOWN_HEIGHTS.has(n);
}

function resolutionNumToLabel(num) {
    const map = { 1: '480p', 2: '720p', 3: '1080p', 4: '4K' };
    return map[num] || null;
}

function streamQuality(url, description, resolutionNum, defaultQual) {
    if (description) {
        const m = /(?:SD|HD|FHD|UHD|4K)?\s*(\d{3,4})\s*p?/i.exec(String(description).trim());
        if (m && knownHeight(m[1])) {
            return `${m[1]}p`;
        }
        if (/4k|uhd/i.test(String(description))) return '4K';
    }
    // Castle's hls_mps paths embed the true height (.../<hash>/480/index...).
    // It requested 1080p but serves 480p, so the path beats the requested
    // resolution number - otherwise every variant is mislabelled 1080p.
    if (url) {
        const pathHeight = /\/(\d{3,4})\/[^/]*$/.exec(String(url).split('?')[0]);
        if (pathHeight && knownHeight(pathHeight[1])) return `${pathHeight[1]}p`;
    }
    const numLabel = resolutionNumToLabel(Number(resolutionNum));
    if (numLabel) return numLabel;
    if (url) {
        const tokens = url.match(/[^/a-z](?:(\d{3,4})\s*p?)[^a-z]/gi);
        if (tokens) {
            for (const t of tokens) {
                const m = /(\d{3,4})/i.exec(t);
                if (m && knownHeight(m[1])) return `${m[1]}p`;
            }
        }
    }
    return defaultQual;
}

function formatSize(bytes) {
    if (typeof bytes !== 'number' || bytes <= 0) return 'Unknown';
    if (bytes > 1000000000) return `${(bytes / 1000000000).toFixed(2)} GB`;
    return `${(bytes / 1000000).toFixed(0)} MB`;
}

// A preview clip betrays itself in the path even when the API flag does not.
function isPreviewUrl(url) {
    return /\/index_preview_\d+\.m3u8/i.test(String(url || ''));
}

function looksLikePreviewPayload(data) {
    const urls = [data.videoUrl, ...(data.videos || []).map((v) => v && v.url)].filter(Boolean);
    return urls.length > 0 && urls.every(isPreviewUrl);
}

// Which gate below empties this payload; null when it is playable. Logged
// once per title when Castle answers but nothing is playable (soak 1: RRR
// logged "Got 0 stream(s)" 23 times with no reason).
function dropReason(raw) {
    const data = unwrap(raw) || {};
    if (data.permissionDenied === true) return 'permissionDenied';
    if (data.isPreview === true) return 'isPreview';
    if (looksLikePreviewPayload(data)) return 'preview-url';
    if (!data.videoUrl && !((data.videos || []).some((v) => v && v.url))) return 'no-url';
    return null;
}

// "Not in this catalogue" (search miss, no confident match, no such
// season/episode, preview-only or VIP-gated). The fan-out keeps such an empty
// out of the breaker count (apiServer.js fetchProviderShared).
const GATED_DROPS = new Set(['isPreview', 'permissionDenied', 'preview-url']);
function notListed() { return Object.assign([], { notListed: true }); }

function buildCastleStreams(raw, langLabel, titleLine, resolution) {
    const data = unwrap(raw);
    // Castle gates real playback behind a signed-in VIP session. Anonymously we
    // get either permissionDenied (no url at all) or isPreview (a ~480p preview
    // reel of .jpg segments served under the title's own hash). Both used to be
    // emitted as if they were the film, which is where "every language sounds
    // the same" came from - it was one preview reel wearing N language labels.
    if (data.permissionDenied === true) return [];
    if (data.isPreview === true) return [];
    // isPreview is Castle's own flag and it is not always set: some titles come
    // back with it absent (or false) while every returned URL is still an
    // `index_preview_*` clip under a `/480/` path, labelled 1080p. Measured on
    // one such title, all five "languages" were the same 10.02 minute, 191
    // segment reel. Trust the URL shape as well as the flag.
    if (looksLikePreviewPayload(data)) return [];
    if (!data.videoUrl && !((data.videos || []).length)) return [];

    const defaultQual = resolutionLabel(resolution);

    const subtitles = (data.subtitles || [])
        .filter((s) => typeof s.url === 'string' && s.url.length > 0)
        .map((s, i) => ({
            url: s.url.replace(/ /g, '%20'),
            lang: s.abbreviate || s.title || 'Unknown',
            id: `castle-${s.languageId || s.abbreviate || i}`
        }));

    const streams = [];

    if (data.videos && data.videos.length > 0) {
        const bestByUrl = new Map();
        for (const v of data.videos) {
            // Entries without their own url are metadata-only rows (size and
            // resolutionDescription). Falling back to data.videoUrl here minted
            // one fake stream per advertised resolution, all the same file.
            const videoUrl = v.url;
            if (!videoUrl) continue;
            const resNum = Number(v.resolution) || 0;
            const qual = streamQuality(
                videoUrl,
                v.resolutionDescription,
                resNum,
                defaultQual
            );
            const existing = bestByUrl.get(videoUrl);
            if (existing && existing.resNum >= resNum) continue;
            const nameTag = langLabel ? `CastleTV ${langLabel}` : 'CastleTV';
            bestByUrl.set(videoUrl, {
                resNum,
                stream: {
                    name: `${nameTag} | ${qual}`,
                    title: `${titleLine}\n${qual} | ${formatSize(v.size)} | Castle`,
                    url: videoUrl,
                    quality: qual,
                    provider: 'CastleTV',
                    headers: PLAYBACK_HEADERS,
                    ...(subtitles.length ? { subtitles } : {})
                }
            });
        }
        for (const { stream } of bestByUrl.values()) {
            streams.push(stream);
        }
    }

    // videos[] present but every entry was metadata-only: fall back to the one
    // real url on the payload rather than dropping the stream entirely.
    if (streams.length === 0) {
        const videoUrl = data.videoUrl;
        if (!videoUrl) return [];
        const qual = streamQuality(videoUrl, data.resolutionDescription, 0, defaultQual);
        const nameTag = langLabel ? `CastleTV ${langLabel}` : 'CastleTV';
        streams.push({
            name: `${nameTag} | ${qual}`,
            title: `${titleLine}\n${qual} | ${formatSize(data.size)} | Castle`,
            url: videoUrl,
            quality: qual,
            provider: 'CastleTV',
            headers: PLAYBACK_HEADERS,
            ...(subtitles.length ? { subtitles } : {})
        });
    }

    return streams;
}

// Castle signs every playback URL and rotates an `index_preview_<NNN>` suffix,
// so the same physical media comes back under a different URL on each call.
// Identity is the CDN path with the query and that suffix removed - this is
// what lets us tell "a real second language" apart from "the same file again".
function mediaIdentity(url) {
    if (!url) return '';
    const noQuery = String(url).split('?')[0];
    const pathOnly = noQuery.replace(/^https?:\/\/[^/]+/i, '');
    return pathOnly.replace(/_(\d+)(\.m3u8)$/i, '$2');
}

// Every track is queried, never just the existIndividualVideo ones.
//
// This used to keep only eiv===true tracks when any existed. But eiv is
// ADVISORY and Castle sets it false on tracks that do serve their own file -
// the comment at the call site already says so for Kantara's Hindi track.
// Measured 2026-09-21 on Devara: Part 1 (811941), a TELUGU original:
//   [{1037 Telugu eiv:false}, {1018 Hindi eiv:true}, {1033 Tamil eiv:false},
//    {1039 Malayalam eiv:false}, {1035 Kannada eiv:false}]
// Exactly one track was flagged, so the filter discarded Telugu, Tamil,
// Malayalam and Kannada and the film came back Hindi-only. Trusting a flag the
// code elsewhere calls unreliable is what cost the original language.
//
// Querying all of them is safe: the caller already collapses results by media
// identity, so languages that share one file emit a single stream naming each,
// and a track with no distinct file simply resolves to the same URL.
function pickPreferredTracks(tracks) {
    return tracks || [];
}

// Castle changed the track schema from languageId/languageName to id/name.
// Normalize both shapes before requesting playback; otherwise an undefined
// languageId makes the API return its default Hindi stream for every label.
function normalizeLanguageTrack(track) {
    if (!track || typeof track !== 'object') return track;
    return {
        ...track,
        languageId: track.languageId ?? track.id,
        languageName: track.languageName ?? track.name ?? track.abbreviate
    };
}

// The file's own tags decide a row's languages. Castle labels each file with
// the API track name it was asked for. Measured 2026-11-24 (Inception 27205):
// three distinct files labelled English / Tamil / "Ost"; their first segments'
// PMT tags are eng / und / und. "Ost" is not a language. Jailer 937020's muxed
// file is listed in API order and tagged hin/tam/tel/mal/kan.
//   - tags in the file: they replace the API labels (file order);
//   - untagged / unreadable: API labels that name a real language stay
//     (no file says otherwise; dropping them would hide a Telugu file), any
//     other word ("Ost") is removed.
function listedLanguages(stream) {
    if (stream.language) return String(stream.language).split('/').map((l) => l.trim()).filter(Boolean);
    const m = /^CastleTV \[([^\]]*)\]/.exec(stream.name || '');
    return m ? m[1].split('/').map((l) => l.trim()).filter(Boolean) : [];
}

function relabel(stream, langs) {
    const tag = langs.length ? `CastleTV [${langs.join('/')}]` : 'CastleTV';
    stream.name = /^CastleTV \[[^\]]*\]/.test(stream.name || '')
        ? stream.name.replace(/^CastleTV \[[^\]]*\]/, tag) : stream.name;
    if (langs.length) stream.language = langs.join('/');
    else delete stream.language;
}

// One file's verdict, kept 30 min by url path (the query is a signature):
// { languages } from PMT tags, or { languages: [] } for a readable untagged
// file. An unreadable file is no verdict and is not kept.
const FILE_TTL_MS = 30 * 60 * 1000;
// Upper bound on kept verdicts. Expired entries were only dropped when the same
// file was read again, so every distinct file stayed resident.
const FILE_VERDICTS_MAX = 500;
const fileVerdicts = new Map();
function rememberVerdict(url, value) {
    const key = fileKey(url);
    fileVerdicts.delete(key);
    fileVerdicts.set(key, { value, expiresAt: Date.now() + FILE_TTL_MS });
    if (fileVerdicts.size <= FILE_VERDICTS_MAX) return;
    const now = Date.now();
    for (const [k, v] of fileVerdicts) if (v.expiresAt < now) fileVerdicts.delete(k);
    while (fileVerdicts.size > FILE_VERDICTS_MAX) fileVerdicts.delete(fileVerdicts.keys().next().value);
}
function fileKey(url) { try { const u = new URL(url); return `${u.hostname}${u.pathname}`; } catch { return String(url); } }
function cachedVerdict(url) {
    const hit = fileVerdicts.get(fileKey(url));
    if (!hit) return undefined;
    if (hit.expiresAt < Date.now()) { fileVerdicts.delete(fileKey(url)); return undefined; }
    return hit.value;
}

// One tag repeated on distinct files that Castle lists as DIFFERENT languages
// is the packager's default, not the audio's language. Adipurush 734253 (live
// 2026-12-23): files .../Adipurush_Telugu/, .../Adipurush_Tamil/, _Kannada,
// _Malayalam each carry ONE AAC PID tagged `eng`, and the per-file rule shipped
// the Telugu file as "English" (VM 12-19; Mansion 24 the same on 12-20). Such
// a verdict is treated as "untagged": the listed real languages stay, as for
// any untagged file. Needs two or more different listed languages that the tag
// contradicts; a single disagreeing file (Inception's English/Tamil/"Ost",
// tags eng/und/und) still takes its tag. `pairs` is [{ s, found }]; returns
// the set of rows whose verdict is a default. Pure.
function defaultTagRows(pairs) {
    const byTag = new Map();
    for (const p of pairs) {
        if (!p.found || !p.found.languages || p.found.languages.length !== 1) continue;
        const tag = p.found.languages[0];
        const listed = listedLanguages(p.s).map((l) => knownLanguage(l)).filter(Boolean);
        if (!listed.length || listed.includes(tag)) continue;
        if (!byTag.has(tag)) byTag.set(tag, []);
        byTag.get(tag).push({ s: p.s, listed: listed.join('/'), file: fileKey(p.s.url) });
    }
    const out = new Set();
    for (const [tag, rows] of byTag) {
        const langs = new Set(rows.map((r) => r.listed));
        const files = new Set(rows.map((r) => r.file));
        if (langs.size < 2 || files.size < 2) continue;
        console.log(`[CastleTV] file tag ${tag} on ${files.size} files listed ${[...langs].join(', ')}: packager default, listed languages kept`);
        for (const r of rows) out.add(r.s);
    }
    return out;
}

// Applies verdicts to a batch of rows of one title. Returns the changed rows.
function applyVerdicts(pairs) {
    const ignore = defaultTagRows(pairs);
    return pairs.filter((p) => applyVerdict(p.s, ignore.has(p.s) ? null : p.found)).map((p) => p.s);
}

// Relabel one row from a verdict (null = no verdict). Returns true when the row changed.
function applyVerdict(s, found) {
    const listed = listedLanguages(s);
    const before = `${s.name}|${s.language || ''}|${s.languageSource || ''}`;
    if (found && found.languages.length) {
        const same = found.languages.length === listed.length
            && found.languages.every((l) => listed.some((x) => knownLanguage(x) === l));
        if (!same) console.log(`[CastleTV] file tags ${found.languages.join('/')} replace listed ${listed.join('/') || '-'}`);
        relabel(s, found.languages);
        s.languageSource = 'ts-pmt';
    } else {
        const known = listed.filter((l) => knownLanguage(l));
        if (known.length !== listed.length) {
            console.log(`[CastleTV] untagged file: listed ${listed.join('/')} -> ${known.join('/') || 'unknown'}`);
            relabel(s, known);
        }
    }
    return `${s.name}|${s.language || ''}|${s.languageSource || ''}` !== before;
}

async function readVerdict(s, get, probe) {
    try {
        const r = await get(s.url, s.headers || {}, 5000);
        if (r.status === 200 && hls.isMedia(r.text)) {
            // The playlist is read anyway: its own length, no extra request.
            if (/^#EXT-X-ENDLIST\s*$/m.test(r.text)) rowLength.note(s.url, hls.parseDuration(r.text));
            const found = await probe(r.text, s.url, s.headers || {});
            if (found) rememberVerdict(s.url, found);
            return found;
        }
    } catch (e) { /* unreadable: no verdict */ }
    return null;
}

// Blocking form (tests, background): read every file, then relabel.
async function withFileLanguages(streams, { get = fetchText, probe = tsLang.probeSegmentLanguages } = {}) {
    const found = await Promise.all(streams.map((s) => readVerdict(s, get, probe)));
    applyVerdicts(streams.map((s, i) => ({ s, found: found[i] })));
    return streams;
}

// Answer-time form: never waits on a file (owner 2026-11-24, no language
// delay). A cached verdict relabels now. Otherwise labels that are not
// languages go now ("Ost"), the real ones stay until the file is read in the
// background (lib/media/languagesLater.js); the next read carries the tags.
// Returns the rows still to read.
function fileLanguagesNow(streams) {
    const cold = [];
    const pairs = [];
    for (const s of streams) {
        const v = cachedVerdict(s.url);
        pairs.push({ s, found: v || null });
        if (v === undefined) cold.push(s);
    }
    applyVerdicts(pairs);
    return cold;
}

function readColdFiles(cold, { get = fetchText, probe = tsLang.probeSegmentLanguages } = {}) {
    return async () => {
        const raws = cold.map((s) => ({ ...s, headers: s.headers }));
        const found = await Promise.all(raws.map((s) => readVerdict(s, get, probe)));
        // No verdict = nothing new to apply (the answer-time labels stand).
        return applyVerdicts(raws.map((s, i) => ({ s, found: found[i] })).filter((p) => p.found));
    };
}

async function getCastletvStreams(tmdbId, mediaType = 'movie', seasonNum = null, episodeNum = null) {
    console.log(`[CastleTV] Fetching streams for TMDB ID: ${tmdbId}, Type: ${mediaType}`);

    try {
        const type = mediaType === 'tv' ? 'series' : 'movie';
        const tmdbType = mediaType === 'tv' ? 'tv' : 'movie';
        const details = await getDetails(tmdbType, tmdbId);
        const title = (details && (details.title || details.name)) || '';
        const year = (details && (details.release_date || details.first_air_date || '').slice(0, 4)) || null;
        if (!title) {
            console.log(`[CastleTV] No TMDB title resolved for ${tmdbId}`);
            return [];
        }

        const season = seasonNum || 1;
        const episode = episodeNum || 1;
        const titleLine = type === 'series'
            ? `${title} S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}${year ? ` (${year})` : ''}`
            : `${title}${year ? ` (${year})` : ''}`;

        const secKey = await getSecurityKey();

        // Ask in every plausible spelling, best first. Deaccenting locally is
        // not enough on its own: if Castle's index is ASCII-only, querying in
        // the accented spelling returns zero rows, and zero rows is
        // indistinguishable downstream from "Castle has no copy".
        // searchSpellings collapses to one entry for an ASCII title, so nothing
        // is fetched twice.
        const keywords = searchSpellings(title, { year });

        let rows = [];
        let keyword = keywords[0];
        for (const candidate of keywords) {
            keyword = candidate;
            const searchResult = await searchCastle(secKey, candidate);
            rows = (unwrap(searchResult).rows || []);
            if (rows.length) break;
            console.log(`[CastleTV] No search results for "${candidate}"`);
        }

        // Title matching lives in utils/titleMatch.js, shared by every
        // title-based provider. It deaccents FIRST (a macron used to fall
        // outside [a-z0-9] and become a SPACE, so "Bahubali" normalised to
        // "b hubali the beginning"), tolerates Indic doubled vowels
        // ("Bahubali" ~ "Baahubali") and allows a catalogue to omit a sequel
        // suffix ("Devara" for TMDB's "Devara: Part 1").
        //
        // It never falls back to rows[0]. Guessing produced a confidently wrong
        // film with a plausible-looking stream - we served "Beginning" instead
        // of "Bahubali: The Beginning" and reported the film as Tamil-only.
        // Returning nothing lets another provider win instead.
        let matches = matchCastleRows(rows, title, { year, series: type === 'series' });
        // The title found nothing: ask by the film's other romanised names. An
        // other name is weaker evidence, so even one row must prove itself on
        // runtime or original language (pickSameTitle requireEvidence).
        let picked = null;
        if (!matches.length && type !== 'series') {
            const byName = await matchByOtherNames(otherNames(details), year, async (name) => unwrap(await searchCastle(secKey, name)).rows || []);
            if (byName) {
                picked = await pickSameTitle(secKey, byName.matches, details, tmdbId, { requireEvidence: true });
                if (picked) {
                    console.log(`[CastleTV] "${title}" found by its other name "${byName.name}"`);
                    matches = [picked.row];
                } else {
                    console.log(`[CastleTV] "${title}": other name "${byName.name}" matched, but no runtime or language evidence - skipping`);
                    return notListed();
                }
            }
        }
        if (!matches.length && rows.length === 0) return notListed();
        if (!picked) picked = matches.length > 1 && type !== 'series' ? await pickSameTitle(secKey, matches, details, tmdbId) : null;
        const match = picked ? picked.row : matches[0] || null;
        if (!match) {
            // Log what WAS on offer. A bare "no match" is indistinguishable
            // from a matcher that is too strict, and telling those two apart
            // by hand is what cost a day on Bahubali.
            const offered = rows.slice(0, 6).map((r) => r.title || r.name).join(' | ');
            console.log(`[CastleTV] No confident match for "${title}" among ${rows.length} rows - skipping (saw: ${offered})`);
            return notListed();
        }
        const castleId = (match.id || match.redirectId || match.redirectIdStr || '').toString();
        if (!castleId) return notListed();

        let castleDetails = picked && picked.details ? picked.details : await getCastleDetails(secKey, castleId);
        let activeId = castleId;

        if (type === 'series') {
            const seasons = (unwrap(castleDetails).seasons || []);
            const seasonEntry = seasons.find((s) => s.number === season);
            // Castle lists the title's seasons and the one asked for is not
            // among them. Falling through used to read episode N from
            // whichever season the search row was, and serve it as a hit.
            if (seasons.length && !seasonEntry) {
                console.log(`[CastleTV] season-missing ${tmdbId} S${season} (has ${seasons.map((s) => s.number).join(',')})`);
                return notListed();
            }
            if (seasonEntry && seasonEntry.movieId && seasonEntry.movieId.toString() !== castleId) {
                castleDetails = await getCastleDetails(secKey, seasonEntry.movieId.toString());
                activeId = seasonEntry.movieId.toString();
            }
        }

        const episodes = (unwrap(castleDetails).episodes || []);
        let episodeId = null;

        if (type === 'series') {
            const ep = episodes.find((e) => e.number === episode);
            episodeId = ep && ep.id ? ep.id.toString() : null;
        } else {
            episodeId = episodes[0] && episodes[0].id ? episodes[0].id.toString() : null;
        }

        if (!episodeId) {
            console.log(`[CastleTV] No episode found (${season}/${episode})`);
            return notListed();
        }

        const epEntry = episodes.find((e) => e.id && e.id.toString() === episodeId);
        const allTracks = ((epEntry && epEntry.tracks) || []).map(normalizeLanguageTrack);
        const tracks = pickPreferredTracks(allTracks);

        // existIndividualVideo is advisory only - Castle sets it false on tracks
        // that still return their own per-language file (Kantara Chapter 1's
        // Hindi track is eiv=false yet serves .../Kantara/hin_720/). So always
        // fan out, and decide what is genuinely distinct from the media path
        // that comes back rather than from this flag.
        const streams = [];
        const seenUrls = new Set();
        // Keyed by media identity, so the [3,2,1] resolution fan-out and the
        // rotating URL suffix collapse into one entry per real file.
        const seenMedia = new Set();
        // Upstream calls that failed (HTTP error, timeout). A language track
        // whose every resolution failed is a language we cannot see, so the
        // answer is incomplete and must not be cached as the whole truth.
        const failedTracks = [];
        let rejected = 0;
        let lastRejection = null;
        const drops = new Map();
        const noteDrop = (raw) => { const k = dropReason(raw) || 'playable'; drops.set(k, (drops.get(k) || 0) + 1); };

        if (tracks.length > 0) {
            const langJobs = tracks.map((track) =>
                Promise.allSettled(
                    [3, 2, 1].map((resolution) =>
                        getVideoByLanguage(secKey, activeId, episodeId, String(track.languageId), resolution)
                            .then((raw) => ({ raw, resolution, track }))
                    )
                )
            );
            const allResults = await Promise.all(langJobs);
            allResults.forEach((trackResults, i) => {
                const bad = trackResults.filter((r) => r.status === 'rejected');
                rejected += bad.length;
                if (bad.length) lastRejection = bad[bad.length - 1].reason;
                if (bad.length === trackResults.length) {
                    failedTracks.push(tracks[i].languageName || tracks[i].abbreviate || String(tracks[i].languageId));
                }
            });

            // One entry per DISTINCT media file. Several languageIds often
            // resolve to the same file (one multi-audio or original-language
            // mix); emitting that once per language is what made every option
            // sound identical. A language with its own file still gets its own
            // entry. Labels are decided after collection so a shared file can
            // name every language it actually serves.
            const byMedia = new Map();
            for (const trackResults of allResults) {
                for (const r of trackResults) {
                    if (r.status !== 'fulfilled') continue;
                    const { raw, resolution, track } = r.value;
                    noteDrop(raw);
                    for (const s of buildCastleStreams(raw, '', titleLine, resolution)) {
                        const identity = mediaIdentity(s.url);
                        const langName = track.languageName || track.abbreviate || 'Unknown';
                        const existing = byMedia.get(identity);
                        if (existing) {
                            if (!existing.langs.includes(langName)) existing.langs.push(langName);
                            continue;
                        }
                        byMedia.set(identity, { stream: s, langs: [langName] });
                    }
                }
            }
            for (const { stream, langs } of byMedia.values()) {
                if (seenUrls.has(stream.url)) continue;
                seenUrls.add(stream.url);
                seenMedia.add(mediaIdentity(stream.url));
                const label = `[${langs.join('/')}]`;
                stream.name = stream.name.replace('CastleTV |', `CastleTV ${label} |`);
                stream.language = langs.join('/');
                streams.push(stream);
            }
        }

        if (streams.length === 0) {
            // One shared file for the title. Castle still tells us which
            // language it is via the default track, so use that rather than
            // leaving it unlabelled - but never claim the other languages.
            const defaultTrack = allTracks.find((t) => t.isDefault) || allTracks[0];
            const defaultName = defaultTrack && (defaultTrack.languageName || defaultTrack.abbreviate);
            const sharedLabel = defaultName ? `[${defaultName}]` : '';
            const sharedResults = await Promise.allSettled(
                [3, 2, 1].map((resolution) =>
                    getVideoShared(secKey, activeId, episodeId, resolution)
                        .then((raw) => ({ raw, resolution }))
                )
            );
            for (const r of sharedResults) {
                if (r.status !== 'fulfilled') { rejected++; lastRejection = r.reason; continue; }
                const { raw, resolution } = r.value;
                noteDrop(raw);
                for (const s of buildCastleStreams(raw, sharedLabel, titleLine, resolution)) {
                    const identity = mediaIdentity(s.url);
                    if (seenUrls.has(s.url) || seenMedia.has(identity)) continue;
                    seenUrls.add(s.url);
                    seenMedia.add(identity);
                    streams.push(s);
                }
            }
        }

        console.log(`[CastleTV] Got ${streams.length} stream(s) for "${title}"`);
        if (!streams.length && drops.size) {
            console.log(`[CastleTV] no-playable ${tmdbId} id=${activeId} ${[...drops].map(([k, n]) => `${k}=${n}`).join(' ')}`);
        }
        const why = lastRejection && (lastRejection.message || String(lastRejection));
        if (!streams.length && rejected) {
            throw new Error(`${rejected} video call(s) failed, none returned a stream: ${why}`);
        }
        // Castle answered, but only with a preview reel or a VIP gate: the
        // title is not playable from this catalogue. That is not a provider
        // outage (11-24: all 4 castletv trips came from these empties).
        if (!streams.length && drops.size && [...drops.keys()].every((k) => GATED_DROPS.has(k))) {
            return notListed();
        }
        if (failedTracks.length) {
            console.log(`[CastleTV] partial ${tmdbId} failed-tracks=${failedTracks.join('/')}: ${why}`);
            streams.upstreamError = `track(s) ${failedTracks.join('/')} failed: ${why}`;
        }
        // The catalogue's episode length is NOT stamped on the rows: each
        // language file is its own cut (Leo Telugu 8125.8 s vs catalogue 9688,
        // Krack Telugu 6150 vs 9051). A row's length comes from its own
        // playlist (readVerdict, demuxCastleRow); pickSameTitle still uses it.
        // The catalogue's original language marks a same-title namesake at
        // answer time (lib/media/rowLength.js languageSuspect; Kalki 610096).
        const firstLanguage = type === 'movie' ? unwrap(castleDetails).firstLanguage : null;
        if (firstLanguage) for (const s of streams) rowLength.noteCatalogueLanguage(s.url, firstLanguage);
        const cold = fileLanguagesNow(streams);
        if (cold.length) languagesLater.later('castletv', tmdbId, readColdFiles(cold));
        return streams;
    } catch (err) {
        console.error(`[CastleTV] Error: ${err.message}`);
        throw err; // an upstream failure is an error, not "no streams"
    }
}

// Castle rows carry publishTime (epoch ms): the release date for a film, the
// LATEST season's date for a series (Game of Thrones row: 2019). Measured
// 2026-12-23: "Jersey 2019" (TMDB 592898, Telugu) lists the 2022 Hindi remake
// first, both titled "Jersey"; title-only matching served the remake.
// Reads epoch ms, epoch seconds, a 4-digit year or an ISO date. A year outside
// 1900..now+2 is unknown (title-only), so a format change upstream can never
// turn every film into 1970 and Castle into "not listed" for everything.
function castleYear(row, now = Date.now()) {
    const v = row && row.publishTime;
    if (v == null || v === '') return null;
    const text = String(v).trim();
    let y = null;
    if (/^\d{4}$/.test(text)) y = Number(text);
    else if (/^\d+(\.\d+)?$/.test(text)) {
        const n = Number(text);
        if (n > 0) y = new Date(n < 1e11 ? n * 1000 : n).getUTCFullYear();
    } else {
        const ms = Date.parse(text);
        if (Number.isFinite(ms)) y = new Date(ms).getUTCFullYear();
    }
    return y != null && y >= 1900 && y <= new Date(now).getUTCFullYear() + 2 ? y : null;
}

// Films: exact year (or no publishTime) first, then one year either side (a
// catalogue date can be off by one). Further off is a different film: no match,
// so another provider wins. Series and unknown TMDB years: title only.
// findTitleMatch's own year option is not used: when nothing has the exact year
// it falls back to every row, which is the remake again.
// Several rows match equally well (two films of one name and year: Leo 2023,
// Vijay's and Netflix's animated one, 2026-12-24 - the animated row came
// first and was served for 949229). Castle rows carry no TMDB or IMDb id, so
// read each candidate's details (at most SAME_TITLE_MAX) and score them on
// runtime, country and original language against TMDB
// (lib/media/filmIdentity.js pickCandidate). A tie is logged and keeps
// catalogue order. Returns { row, details } or null (fall back to the first).
const SAME_TITLE_MAX = 4;
async function pickSameTitle(secKey, matches, want, tmdbId, { detailsOf = getCastleDetails, requireEvidence = false } = {}) {
    const cands = matches.slice(0, SAME_TITLE_MAX);
    let failed = null;
    const got = await Promise.all(cands.map((r) => detailsOf(secKey, String(r.id || r.redirectId || r.redirectIdStr || ''))
        .then((d) => unwrap(d), (e) => { failed = e; return null; })));
    const info = filmIdentity.peek('movie', tmdbId) || null;
    const facts = cands.map((r, i) => {
        const d = got[i] || {};
        const ep = (d.episodes || [])[0] || {};
        return { durationSec: Number(ep.duration) || null, countries: d.countries || r.countries || [], language: d.firstLanguage || null };
    });
    const { best, scores, tie } = filmIdentity.pickCandidate(facts, want, info, canonicalLanguage);
    const line = cands.map((r, i) => `${r.id}:${facts[i].durationSec || '?'}s/${(facts[i].countries || []).join('+') || '?'}`
        + ` score=${scores[i].score}[${scores[i].why.join(',')}]`).join(' | ');
    console.log(`[CastleTV] same-title ${tmdbId} "${cands[0].title || cands[0].name}": ${line}`
        + ` -> ${tie ? `tie, kept catalogue order (${cands[0].id})` : `picked ${cands[best].id}`}`);
    const i = tie ? 0 : best;
    // requireEvidence (other-name hits): the pick must score 1 or more with a
    // runtime or language reason, else null. Country alone is not enough.
    if (requireEvidence && !(scores[i].score >= 1 && scores[i].why.some((w) => w === 'runtime' || w === 'language'))) {
        if (failed) throw failed;                // evidence not read is not "not listed"
        return null;
    }
    return got[i] ? { row: cands[i], details: got[i] } : { row: cands[i], details: null };
}

function matchCastleRows(rows, title, { year = null, series = false } = {}) {
    const want = Number(year) || null;
    const gated = !series && want;
    const within = (d) => (r) => { const y = castleYear(r); return !gated || y == null || Math.abs(y - want) <= d; };
    // The shared passes first (exact year, then one either side), then the same
    // title with its spaces ignored: the app's order (TitleMatch.kt search).
    // Under 4 letters never matches this way.
    const joined = compactTitle(title);
    const sameJoined = (list) => (joined.length < 4 ? [] : list.filter((r) => compactTitle(r.title || r.name || '') === joined));
    for (const match of [(list) => findTitleMatches(list, title, { joined: false }), sameJoined]) {
        for (const d of gated ? [0, 1] : [0]) {
            const hits = match(rows.filter(within(d)));
            if (hits.length) return hits;
        }
    }
    return [];
}

/**
 * First other name with a match, or null (shared: utils/titleMatch.js). The row
 * must state a year, within one of the film's.
 */
function matchByOtherNames(names, year, search) {
    const want = Number(year);
    const near = (d) => (r) => { const y = castleYear(r); return y != null && Math.abs(y - want) <= d; };
    // Exact forms only (findExactTitleMatches): exact year first, then one off.
    return sharedMatchByOtherNames(names, year, search, (rows, name) => {
        const exact = findExactTitleMatches(rows.filter(near(0)), name);
        return exact.length ? exact : findExactTitleMatches(rows.filter(near(1)), name);
    });
}

function matchCastleRow(rows, title, { year = null, series = false } = {}) {
    const want = Number(year) || null;
    const hit = matchCastleRows(rows, title, { year, series })[0] || null;
    if (!hit && !series && want) {
        const far = findTitleMatch(rows, title);
        if (far) console.log(`[CastleTV] year-mismatch "${title}" (${want}): "${far.title || far.name}" is ${castleYear(far)} - skipping`);
    }
    return hit;
}

module.exports = { getCastletvStreams, UPSTREAM, CONFIG_DEFAULTS, _deriveKey: deriveKey, _internal: { matchCastleRow, matchCastleRows, otherNames, matchByOtherNames, pickSameTitle, castleYear, castleBase, apiVersion, dropReason, withFileLanguages, fileLanguagesNow, readColdFiles, _fileVerdicts: fileVerdicts, _rememberVerdict: rememberVerdict, FILE_VERDICTS_MAX } };
