'use strict';
// Part C (proof) helper: which AUDIO rendition playlists are dead. An error answer or a failed request takes the
// rendition out; no answer within timeoutMs keeps it (slow is not dead: dropping it loses its language).
//   urls: rendition playlist urls. o: { fetch(url, { headers, signal }), headers, timeoutMs, log(msg) }.
// Returns a Set of dead urls.
async function deadRenditions(urls, o) {
    const dead = new Set();
    const cap = Math.max(1, Number(o.timeoutMs) || 1);
    await Promise.all([...new Set(urls || [])].filter(Boolean).map(async (url) => {
        const t0 = Date.now();
        try {
            const r = await o.fetch(url, { headers: o.headers || {}, signal: AbortSignal.timeout(cap) });
            if (r.body && r.body.cancel) r.body.cancel().catch(() => {});
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
        } catch (e) {
            const slow = e && (e.name === 'TimeoutError' || (e.cause && e.cause.name === 'TimeoutError'));
            if (!slow) dead.add(url);
            if (o.log) o.log(`audio rendition ${slow ? 'kept' : 'dropped'}: ${slow ? `no answer in ${cap}ms` : e.message} (${Date.now() - t0}ms)`);
        }
    }));
    return dead;
}

module.exports = { deadRenditions };
