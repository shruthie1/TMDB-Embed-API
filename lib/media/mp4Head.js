'use strict';
// The audio language and length of an mp4 file from its header, read with byte ranges only (never the whole
// file). Reuses lib/mmhub/mp4AudioLang.js (mp4InfoOf). A server that ignores Range and answers 200 is cut to the
// asked bytes. Any error or timeout gives { lang: null, durationSec: null }: no evidence, never a guess.
//   mp4Head(url, { fetch, headers, timeoutMs }) -> { lang, durationSec }
const { mp4InfoOf } = require('../mmhub/mp4AudioLang');

function rangeReader(url, { fetch, headers = {}, signal }) {
    return async (start, end) => {
        const r = await fetch(url, { headers: { ...headers, Range: `bytes=${start}-${end}` }, signal });
        if (r.status !== 206 && r.status !== 200) {
            if (r.body && r.body.cancel) r.body.cancel().catch(() => {});
            throw new Error(`HTTP ${r.status}`);
        }
        const buf = Buffer.from(await r.arrayBuffer());
        return r.status === 200 ? buf.subarray(start, end + 1) : buf.subarray(0, end - start + 1);
    };
}

async function mp4Head(url, o) {
    const signal = AbortSignal.timeout(Math.max(1, Number(o.timeoutMs) || 1));
    try { return await mp4InfoOf(rangeReader(url, { ...o, signal })); } catch { return { lang: null, durationSec: null }; }
}

module.exports = { mp4Head, rangeReader };
