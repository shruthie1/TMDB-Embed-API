'use strict';
// Current failures take precedence over accumulated historical successes.
function providerVerdict(h, heal, now = Date.now()) {
    // Heal ledger quarantine (lib/selfheal/ledger.js): out of the fan-out.
    if (heal && heal.quarantined) return 'quarantined';
    if (h && Number(h.trippedUntil) > now) return 'failing';
    // Canary state 'dropped-all' (lib/selfheal/dropAccount.js): the upstream
    // listed candidates and OUR filter kept no usable row, or a variant the
    // main path skipped plays. Our side to fix, not a dead provider. Rows
    // served since that run decide by the request metrics below.
    if (heal && heal.state === 'dropped-all' && !(Number(h?.lastOkAt) > Number(heal.lastRunAt))) return 'dropped-all';
    // Canary state 'empty' (rule upstream-empty, lib/selfheal/canary.js): the
    // upstream answered JSON with no source for both test titles. Not a fault
    // of ours, so not 'failing'. Rows served since that run, or current
    // request failures, are decided by the request metrics below.
    if (heal && heal.state === 'empty' && heal.lastRunAt && Number(heal.lastRunAt) > (Number(heal.lastOkAt) || 0)) {
        const servedSince = Number(h?.lastOkAt) > Number(heal.lastRunAt);
        const failingNow = h && h.lastErr && h.consecutiveMisses >= 5;
        if (!servedSince && !failingNow) return 'upstream-empty';
    }
    if (heal && heal.state !== 'ok' && heal.state !== 'empty' && heal.state !== 'dropped-all' && heal.lastRunAt && Number(heal.lastRunAt) > (Number(heal.lastOkAt) || 0)) {
        return Number(h?.lastOkAt) > Number(heal.lastRunAt) ? 'degraded' : 'failing';
    }
    if (!h) return 'unknown';
    if (h.lastErr && h.consecutiveMisses > 0) return h.consecutiveMisses >= 5 ? 'failing' : 'degraded';
    const calls = h.hit + h.empty + h.error + h.timeout;
    if (!calls) return 'unknown';
    if (!h.hit) return h.error + h.timeout > 0 ? 'failing' : 'dead';
    return h.hit / calls < 0.5 ? 'degraded' : 'healthy';
}
module.exports = { providerVerdict };
