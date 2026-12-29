'use strict';
// Part C (proof) helper: a file's own audio tags label its row now when cached; a cold file is probed in the
// background and its row is labelled in place later (the next read carries it). The answer never waits.
//   startProbe(early, url, headers, probe): one probe per file, started when the source's rows are built.
//   coldFiles(rows, { cached(url), probe(url, headers), later(work), shape(tracks), early }) -> number of cold files
//   early: the probes startProbe began, keyed by fileKey; one that has landed labels its row now, one in flight is not asked twice.
//   cached: undefined = never probed (cold), null = probed, nothing usable. shape: tracks -> { audio, languages } or null.
//   tsHeadReader(fetch, bytes) -> (url, headers, timeoutMs) => first bytes of a TS segment (guarded fetch).
function label(row, f, source) {
    if (!f) return false;
    row.audio = f.audio;
    if (f.languages.length) { row.languages = f.languages; row.languageSource = source; }
    return true;
}

/** The tag probe of one file, begun now (before the subtitle wait), so a tag that lands in time labels the answer. */
// One key per file for the early probes: the address without its fragment (a row's url may gain `#.mp4` after the
// probe began, rows.fileUrlSuffix); the fragment never reaches the server, so both name one file.
const fileKey = (url) => String(url || '').split('#')[0];

function startProbe(early, url, headers, probe) {
    if (!early || early.has(fileKey(url)) || typeof probe !== 'function') return;
    const e = { done: false, tracks: undefined };
    e.p = Promise.resolve().then(() => probe(url, headers || {})).catch(() => null).then((t) => { e.done = true; e.tracks = t; return t; });
    early.set(fileKey(url), e);
}

function coldFiles(rows, o) {
    const cold = [];
    const early = o.early || new Map();
    for (const row of rows || []) {
        const tracks = o.cached(row.url);
        const e = early.get(fileKey(row.url));
        if (tracks === undefined && e && e.done) label(row, o.shape(e.tracks), o.source || 'mp4-tag');
        else if (tracks === undefined) cold.push(row);
        else label(row, o.shape(tracks), o.source || 'mp4-tag');
    }
    if (!cold.length) return 0;
    o.later(async () => {
        const changed = [];
        await Promise.all(cold.map(async (row) => {
            const e = early.get(fileKey(row.url));
            const tracks = e ? await e.p : await Promise.resolve().then(() => o.probe(row.url, row.headers || {})).catch(() => null);
            if (label(row, o.shape(tracks), o.source || 'mp4-tag')) changed.push(row);
        }));
        return changed;
    });
    return cold.length;
}

// A TS segment's first bytes through the given fetch (deps.fetch: https only, address guard on every hop), for
// lib/media/tsLanguages probeSegmentLanguages (its fetchHeadFn). Only 200 or 206; the body is cut at `bytes`.
function tsHeadReader(fetch, bytes) {
    return async (url, headers, timeoutMs) => {
        const r = await fetch(url, { headers: { ...headers, Range: `bytes=0-${bytes - 1}` }, signal: AbortSignal.timeout(timeoutMs) });
        if (r.status !== 200 && r.status !== 206) {
            if (r.body && r.body.cancel) r.body.cancel().catch(() => {});
            throw new Error(`HTTP ${r.status}`);
        }
        const chunks = [];
        let got = 0;
        const reader = r.body.getReader();
        try {
            while (got < bytes) {
                const { done, value } = await reader.read();
                if (done) break;
                chunks.push(Buffer.from(value)); got += value.length;
            }
        } finally { reader.cancel().catch(() => {}); }
        return Buffer.concat(chunks).subarray(0, bytes);
    };
}

// The label of a row, to see what a background step changed.
const labelOf = (r) => JSON.stringify([r.languages, r.languageSource || null]);

module.exports = { coldFiles, startProbe, tsHeadReader, labelOf };
