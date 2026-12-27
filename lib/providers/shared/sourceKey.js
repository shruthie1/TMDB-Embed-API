'use strict';
// Shared provider part: one link's stable identity across servers and
// re-resolves. Moved from providers/multimovies.js masterKey (2026-12-26).
// `?<unwrapQuery>=` wrappers are unwrapped up to `depth` deep; then the first
// capture of `pattern` (an encode id), else the inner host + path (the query
// holds rotating signatures). Defaults are the MultiMovies rule. The APK
// twin is engine/parts/SourceKey.kt (it hashes the host + path fallback).

const ENCODE_ID = /\/(\d{10,})_/;

function unwrap(url, { unwrapQuery = 'url', depth = 3 } = {}) {
    let u = String(url || '');
    for (let i = 0; i < depth; i++) {
        let inner = null;
        try { inner = new URL(u).searchParams.get(unwrapQuery); } catch { break; }
        if (!inner || !/^https?:/i.test(inner)) break;
        u = inner;
    }
    return u;
}

function sourceKey(url, { pattern = ENCODE_ID, unwrapQuery = 'url', depth = 3 } = {}) {
    const u = unwrap(url, { unwrapQuery, depth });
    const id = pattern ? pattern.exec(u) : null;
    if (id) return id[1];
    try { const p = new URL(u); return p.host + p.pathname; } catch { return u.split('?')[0]; }
}

module.exports = { sourceKey, unwrap, ENCODE_ID };
