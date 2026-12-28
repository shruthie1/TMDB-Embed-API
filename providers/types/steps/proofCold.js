'use strict';
// Part C (proof) helper: a file's own audio tags label its row now when cached; a cold file is probed in the
// background and its row is labelled in place later (the next read carries it). The answer never waits.
//   coldFiles(rows, { cached(url), probe(url, headers), later(work), shape(tracks) }) -> number of cold files
//   cached: undefined = never probed (cold), null = probed, nothing usable. shape: tracks -> { audio, languages } or null.
//   tsHeadReader(fetch, bytes) -> (url, headers, timeoutMs) => first bytes of a TS segment (guarded fetch).
function label(row, f, source) {
    if (!f) return false;
    row.audio = f.audio;
    if (f.languages.length) { row.languages = f.languages; row.languageSource = source; }
    return true;
}

function coldFiles(rows, o) {
    const cold = [];
    for (const row of rows || []) {
        const tracks = o.cached(row.url);
        if (tracks === undefined) cold.push(row);
        else label(row, o.shape(tracks), o.source || 'mp4-tag');
    }
    if (!cold.length) return 0;
    o.later(async () => {
        const changed = [];
        await Promise.all(cold.map(async (row) => {
            const tracks = await Promise.resolve().then(() => o.probe(row.url, row.headers || {})).catch(() => null);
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

module.exports = { coldFiles, tsHeadReader, labelOf };
