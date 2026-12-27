'use strict';
// Shared provider part: which server a link belongs to, from one table of
// { name (pattern), hosts, extractor } entries (the mmhub `servers` setting).
// Replaces the two tables in lib/mmhub/page.js classifyServer and
// lib/mmhub/linkedResolver.js serviceFor (2026-12-26). Host first, then name.

function safeRe(src, flags = '') { try { return new RegExp(src, flags); } catch { return null; } }

/** { entry, byHost } for `host` (lower case) or `name`; entry null when none. */
function matchServer(list, host, name) {
    const entries = (Array.isArray(list) ? list : []).filter(Boolean);
    const h = host == null ? null : String(host).toLowerCase();
    const byHost = h ? entries.find((e) => Array.isArray(e.hosts) && e.hosts.map((x) => String(x).toLowerCase()).includes(h)) : undefined;
    if (byHost) return { entry: byHost, byHost: true };
    const byName = entries.find((e) => e.name && (safeRe(e.name, 'i') || { test: () => false }).test(name));
    return { entry: byName || null, byHost: false };
}

/**
 * The extractor a link resolves with, limited to `extractors`, from `list`
 * plus `fallback` (entries whose hosts are always known). Host by hostname,
 * then the link's stated platform name. null when none.
 */
function extractorFor(url, platform, { list, fallback = [], extractors }) {
    let host;
    try { host = new URL(url).hostname; } catch { return null; }
    const allowed = new Set(extractors);
    const pool = [...(Array.isArray(list) ? list : []), ...fallback].filter((e) => e && allowed.has(e.extractor));
    const hit = matchServer(pool, host, platform || '');
    return hit.entry ? hit.entry.extractor : null;
}

module.exports = { matchServer, extractorFor };
