const axios = require('axios');
const hls = require('../lib/media/hlsManifest');
const { rowFromMaster } = require('../lib/media/taggedHlsRow');
const { canonicalLanguage } = require('../utils/streamSchema');

const BASE_URL = 'https://vixsrc.to';
const VIXSRC_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150 Safari/537.36',
    'Accept': 'application/json, text/javascript, */*; q=0.01',
    'Accept-Language': 'en-US,en;q=0.9',
    'Referer': BASE_URL,
    'Origin': BASE_URL
};

// Step 1: GET /api/movie/{id} or /api/tv/{id}/{s}/{e} → { src: "/embed/..." }
async function fetchApi(url) {
    try {
        const response = await axios.get(url, { headers: VIXSRC_HEADERS, timeout: 10000 });
        if (response.status !== 200 || !response.data) return null;
        return response.data;
    } catch {
        return null;
    }
}

// Step 2: GET BASE_URL + sublink.src → HTML embed page
async function fetchEmbedPage(suburl) {
    try {
        const response = await axios.get(BASE_URL + suburl, {
            headers: { ...VIXSRC_HEADERS, Accept: 'text/html,application/xhtml+xml,*/*' },
            timeout: 10000,
            responseType: 'text'
        });
        if (response.status !== 200) return null;
        return response.data;
    } catch {
        return null;
    }
}

// Step 3: Extract token, expires, playlist URL from embed HTML
function extractTokenData(html) {
    const token = html.match(/token["']\s*:\s*["']([^"']+)/)?.[1];
    const expires = html.match(/expires["']\s*:\s*["']([^"']+)/)?.[1];
    // The page has other `url:` keys (player config, window.streams); only the
    // one inside window.masterPlaylist is the master. Same anchor as public
    // scrapers (split on "masterPlaylist = {" then "url: '").
    const block = html.split(/masterPlaylist\s*=\s*\{/)[1];
    const playlist = (block ?? html).match(/url\s*:\s*["']([^"']+)/)?.[1];

    if (!token || !expires || !playlist) return null;

    // Reject expired tokens (with 60s grace period)
    if (parseInt(expires, 10) * 1000 - 60_000 < Date.now()) {
        console.log('[Vixsrc] Token is expired');
        return null;
    }

    return { token, expires, playlist };
}

// Step 4: Append token params to master URL
function buildMasterUrl(tokenData) {
    const { token, expires, playlist } = tokenData;
    const sep = playlist.includes('?') ? '&' : '?';
    return `${playlist}${sep}token=${token}&expires=${expires}&h=1`;
}

// Step 5: Fetch the master HLS playlist
async function fetchPlaylist(masterUrl, pageApiUrl) {
    try {
        const response = await axios.get(masterUrl, {
            headers: { ...VIXSRC_HEADERS, Referer: pageApiUrl },
            timeout: 10000,
            responseType: 'text'
        });
        if (response.status !== 200) return null;
        return response.data;
    } catch {
        return null;
    }
}

// Step 6: one row per master. Audio languages come only from the master's own
// #EXT-X-MEDIA:TYPE=AUDIO LANGUAGE tags (untagged stays unknown, CLAUDE.md #1);
// Subtitle renditions are HLS media playlists, not .vtt files, and the player
// already sees them through the master's SUBTITLES group. They are kept as
// renditionSubtitles (language + url), and `subtitles` stays [] like the other
// tagged-HLS providers, so a caption loader never fetches an m3u8 as vtt.
function parsePlaylist(content, masterUrl, pageApiUrl) {
    const row = rowFromMaster(content, masterUrl, {
        provider: 'Vixsrc',
        display: 'Vixsrc',
        headers: { 'Referer': pageApiUrl, 'User-Agent': VIXSRC_HEADERS['User-Agent'] },
    });
    if (!row) return { sources: [], subtitles: [] };

    const subtitles = hls.parseMedia(content, masterUrl, 'SUBTITLES')
        .filter((m) => m.url)
        .map((m) => ({
            url: m.url,
            label: m.name || 'unknown',
            language: canonicalLanguage(m.languageCode) || null,
            languageCode: m.languageCode || null,
            forced: m.forced,
            format: 'hls',
        }));
    row.renditionSubtitles = subtitles;
    return { sources: [row], subtitles };
}

async function getVixsrcStreams(tmdbId, mediaType = 'movie', seasonNum = null, episodeNum = null) {
    console.log(`[Vixsrc] Fetching streams for TMDB ID: ${tmdbId}, Type: ${mediaType}`);

    // Build API URL
    let apiUrl;
    if (mediaType === 'movie') {
        apiUrl = `${BASE_URL}/api/movie/${tmdbId}`;
    } else {
        apiUrl = `${BASE_URL}/api/tv/${tmdbId}/${seasonNum}/${episodeNum}`;
    }

    console.log(`[Vixsrc] Step 1 - Calling API: ${apiUrl}`);
    const apiData = await fetchApi(apiUrl);
    if (!apiData || !apiData.src) {
        console.log('[Vixsrc] No src returned from API');
        return [];
    }
    console.log(`[Vixsrc] Step 2 - Fetching embed page: ${BASE_URL}${apiData.src}`);

    const html = await fetchEmbedPage(apiData.src);
    if (!html) {
        console.log('[Vixsrc] Failed to fetch embed page');
        return [];
    }
    console.log(`[Vixsrc] Embed HTML length: ${html.length} characters`);

    const tokenData = extractTokenData(html);
    if (!tokenData) {
        console.log('[Vixsrc] Could not extract token/expires/playlist from embed HTML');
        return [];
    }

    const masterUrl = buildMasterUrl(tokenData);
    console.log(`[Vixsrc] Step 3 - Master URL: ${masterUrl}`);

    const playlistContent = await fetchPlaylist(masterUrl, apiUrl);
    if (!playlistContent) {
        console.log('[Vixsrc] Failed to fetch HLS playlist');
        return [];
    }

    const { sources, subtitles } = parsePlaylist(playlistContent, masterUrl, apiUrl);

    if (sources.length === 0) {
        console.log('[Vixsrc] No streams found in HLS playlist');
        return [];
    }

    console.log(`[Vixsrc] Successfully extracted ${sources.length} stream(s). Subtitles: ${subtitles.length}`);
    return sources;
}

module.exports = { getVixsrcStreams, _internals: { extractTokenData, buildMasterUrl, parsePlaylist } };
