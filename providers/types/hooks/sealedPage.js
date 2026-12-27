'use strict';
// Engine 3 decode block hook "sealedPage" (engine3 SPEC 2.7). Reads a player
// page whose stream list is published plain (v1) or sealed in payload.k (v2,
// lib/mmhub/hubcloudV2.js), and whose URLs may be XOR-sealed with a page key.
// The work is the general sealed-page reader, lib/media/sealedPage.js.
//
// root: { play, sealKey } (script extract names). ctx: { secret(ref),
// secretNames, maxIterations, signal, deadline }. Only names listed in the
// record's decode.secrets are read, and only when a stream needs the seal.
// Returns a promise of { value: { sources: [{ url, label, thumbs }], relays, runtimeMinutes }, partial }.
// Error texts start with ctx.label, the record label (SPEC 10 R11); the proof of
// work yields to the event loop and stops on ctx.signal (R12).
const page = require('../../../lib/media/sealedPage');

async function sealedPage(root, ctx = {}) {
    const payload = root && typeof root === 'object' ? root.play : null;
    if (!payload || typeof payload !== 'object' || !payload.item) throw new Error('player data unavailable');
    const key = typeof root.sealKey === 'string' ? root.sealKey : null;
    const names = Array.isArray(ctx.secretNames) ? ctx.secretNames : [];
    // The same test sealedSources uses before it decodes: read secrets only then.
    const list = Array.isArray(payload.streams) && payload.streams.length ? payload.streams : [{ m3u8_url: payload.item.video_url }];
    const needsSeal = payload.k != null && list.slice(0, 8).some((s) => !(typeof s?.m3u8_url === 'string' && s.m3u8_url.length));
    const secrets = [];
    if (needsSeal) {
        for (const n of names) {
            try { const v = ctx.secret(n); if (typeof v === 'string' && v) secrets.push(v); } catch { /* a missing secret is skipped */ }
        }
    }
    const { sources, incomplete, relays } = await page.sealedSourcesYielding(payload, key, {
        secrets, cap: ctx.maxIterations, signal: ctx.signal, deadline: ctx.deadline, label: typeof ctx.label === 'string' && ctx.label ? ctx.label : 'sealedPage',
    });
    const runtime = Number(payload.item.runtime_minutes || payload.movie?.runtime_minutes);
    return {
        value: {
            sources: sources.map((s) => ({ url: s.url, label: s.label, thumbs: s.thumbs || null })),
            relays: Array.isArray(relays) ? relays : [],
            runtimeMinutes: runtime > 0 && runtime < 1440 ? runtime : null,
        },
        partial: !!incomplete,
    };
}

module.exports = { sealedPage };
