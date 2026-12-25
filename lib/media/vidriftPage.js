'use strict';
// VidRift page readers, pure. Used by the provider (providers/vidrift.js,
// which re-exports them) and by its heal (lib/selfheal/vidrift.js), so both
// read the page the same way.

// `var embedMeta = {...};` -> object, or null when the page has none.
function parseEmbedMeta(html) {
    const s = String(html || '');
    const at = s.search(/embedMeta\s*=\s*\{/);
    if (at < 0) return null;
    const start = s.indexOf('{', at);
    let depth = 0; let inStr = false; let esc = false;
    for (let i = start; i < s.length; i++) {
        const c = s[i];
        if (inStr) {
            if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false;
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

// embedMeta.bigbangUrl then bigbangFallback (same master, another CDN):
// absolute https URLs only. Measured RRR 2026-12-19: one master, AUDIO
// renditions NAME="Russian" and NAME="Telugu", no LANGUAGE, no EXT-X-KEY.
function bigbangUrls(meta) {
    const out = [];
    for (const u of [meta && meta.bigbangUrl, meta && meta.bigbangFallback]) {
        if (typeof u === 'string' && /^https:\/\//.test(u) && !out.includes(u)) out.push(u);
    }
    return out;
}

module.exports = { parseEmbedMeta, bigbangUrls };
