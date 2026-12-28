'use strict';
// Part B helper (not a part): which answer items become rows. Pure.
// Codec drops, gated answers, one row per real file, and the file list of one answer.

const { sourceKey } = require('../../../lib/providers/shared/sourceKey');

/**
 * `pick.dropCodecs { codecs, path, allDroppedRow: sourceUrl }`: listed qualities
 * whose codec is listed are dropped and counted. When the list is empty the one
 * stream url stays (`single`); when every listed quality was dropped, one 'Auto'
 * row from that url stays. Returns { files: [{ url, quality }], dropped }.
 */
function dropCodecs(listed, single, rule) {
    const codecs = new Set((rule && rule.codecs) || []);
    const path = (rule && rule.path) || 'codec';
    const withUrl = (Array.isArray(listed) ? listed : []).filter((q) => q && q.url);
    const dropped = withUrl.filter((q) => codecs.has(q[path])).length;
    const files = withUrl.length
        ? withUrl.filter((q) => !codecs.has(q[path])).map((q) => ({ url: q.url, quality: q.quality || 'Auto' }))
        : [{ url: single.url, quality: single.quality }];
    if (!files.length && rule && rule.allDroppedRow === 'sourceUrl') files.push({ url: single.url, quality: 'Auto' });
    return { files, dropped };
}

/**
 * `pick.dropWhen` gated reasons: the first reason that holds, or null.
 * `rule`: { flags: [field names whose true value gates], urlPattern, urls: [paths] }.
 * Order as given: flags first, then every url matching the pattern.
 */
function gateOf(answer, rule) {
    const a = answer || {};
    for (const f of (rule && rule.flags) || []) if (a[f] === true) return f;
    if (rule && rule.urlPattern) {
        const re = new RegExp(rule.urlPattern, 'i');
        const urls = urlsOf(a, rule.urls || []);
        if (urls.length > 0 && urls.every((u) => re.test(String(u)))) return 'preview-url';
    }
    return null;
}

/** Values at simple paths: 'videoUrl' or 'videos[].url'. Blanks left out. */
function urlsOf(a, paths) {
    const out = [];
    for (const p of paths) {
        const m = /^([A-Za-z0-9_]+)\[\]\.([A-Za-z0-9_]+)$/.exec(p);
        if (m) for (const e of Array.isArray(a[m[1]]) ? a[m[1]] : []) { if (e && e[m[2]]) out.push(e[m[2]]); }
        else if (a[p]) out.push(a[p]);
    }
    return out;
}

/** `notListedWhenAll`: no rows, at least one drop, and every drop reason in `reasons`. */
function allGated(rowCount, dropReasons, reasons) {
    const set = new Set(reasons || []);
    const keys = [...new Set(dropReasons || [])];
    return rowCount === 0 && keys.length > 0 && keys.every((k) => set.has(k));
}

/**
 * `fields.url { list, else, sameUrl: highest }`: entries with their own url give
 * one row each; the same url twice keeps the entry with the highest `rankOf`
 * (the first on a tie). No entry with a url: the one `else` url, or nothing.
 * Returns [{ entry, url }] in first-seen order (entry null for the else url).
 */
function filesOfAnswer(entries, elseUrl, rankOf = () => 0) {
    const best = new Map();
    for (const e of Array.isArray(entries) ? entries : []) {
        if (!e || !e.url) continue;
        const r = Number(rankOf(e)) || 0;
        const had = best.get(e.url);
        if (had && had.rank >= r) continue;
        best.set(e.url, { entry: e, url: e.url, rank: r });
    }
    if (best.size) return [...best.values()].map(({ entry, url }) => ({ entry, url }));
    return elseUrl ? [{ entry: null, url: elseUrl }] : [];
}

/** `pick.sameFile.key: pathNoQuery`: the path without host and query; `suffixPattern` drops its first group. */
function pathNoQuery(url, suffixPattern) {
    if (!url) return '';
    const path = String(url).split('?')[0].replace(/^https?:\/\/[^/]+/i, '');
    if (!suffixPattern) return path;
    const re = new RegExp(suffixPattern, 'i');
    return path.replace(re, (m, g1) => (g1 === undefined ? m : m.replace(g1, '')));
}

/** The same-file key of a url by rule: { key: 'sourceKey' | 'pathNoQuery', suffixPattern }. */
function sameFileKey(url, rule) {
    const key = (rule && rule.key) || 'sourceKey';
    if (key === 'sourceKey') return sourceKey(url);
    if (key === 'pathNoQuery') return pathNoQuery(url, rule.suffixPattern);
    throw new Error(`rows sameFile: unknown key ${key}`);
}

/**
 * Groups items by their same-file key, in first-seen order. Each group:
 * { key, first, labels } where labels are the distinct `labelOf(item)` values
 * of every item of that file, in order (join: languages).
 */
function groupSameFile(items, keyOf, labelOf = () => null) {
    const groups = new Map();
    for (const it of items || []) {
        const k = keyOf(it);
        const label = labelOf(it);
        const g = groups.get(k);
        if (g) { if (label != null && !g.labels.includes(label)) g.labels.push(label); continue; }
        groups.set(k, { key: k, first: it, labels: label != null ? [label] : [] });
    }
    return [...groups.values()];
}

module.exports = { dropCodecs, gateOf, urlsOf, allGated, filesOfAnswer, pathNoQuery, sameFileKey, groupSameFile };
