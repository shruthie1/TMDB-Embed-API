'use strict';

// Public embed bootstrap, observed in VidBolt's own player. Never evaluate scripts
// or persist the issued token; each resolver invocation owns its own bootstrap.
function tokenFromHtml(html) {
    const match = /\bwindow\.__vbTok\s*=\s*("(?:[^"\\]|\\.)*")/.exec(String(html || ''));
    if (!match) return null;
    try {
        const token = JSON.parse(match[1]);
        return typeof token === 'string' && token.length > 0 && token.length <= 4096 && !/[\x00-\x20\x7f]/.test(token) ? token : null;
    } catch { return null; }
}

function embedHeaders(ua, page) {
    return { 'User-Agent': ua, Referer: `${new URL(page).origin}/`,
        'Sec-Fetch-Dest': 'iframe', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Site': 'same-origin' };
}

function resolveHeaders(ua, page, token) {
    return { 'User-Agent': ua, Referer: page, Accept: '*/*', 'Accept-Language': 'en-US,en;q=0.9',
        'Sec-Fetch-Dest': 'empty', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Site': 'same-origin',
        ...(token ? { 'X-VB-Token': token } : {}) };
}

async function bootstrap(fetch, page, ua, signal) {
    try {
        const response = await fetch(page, { headers: embedHeaders(ua, page), signal });
        if (!response.ok) return { html: null, token: null, status: response.status };
        const html = await response.text();
        const token = tokenFromHtml(html);
        return { html, token, status: !token && /\bwindow\.__vbTok\s*=/.test(html) ? 502 : response.status };
    } catch (error) {
        if (signal?.aborted) throw signal.reason || error;
        // Legacy embeds can fail independently of a still-working public resolve API.
        return { html: null, token: null, status: 0 };
    }
}

module.exports = { tokenFromHtml, embedHeaders, resolveHeaders, bootstrap };
