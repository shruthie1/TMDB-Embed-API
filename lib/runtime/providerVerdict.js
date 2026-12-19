'use strict';
// Current failures take precedence over accumulated historical successes.
function providerVerdict(h, heal, now = Date.now()) {
    // Heal ledger quarantine (lib/selfheal/ledger.js): out of the fan-out.
    if (heal && heal.quarantined) return 'quarantined';
    if (h && Number(h.trippedUntil) > now) return 'failing';
    if (heal && heal.state !== 'ok' && heal.lastRunAt && Number(heal.lastRunAt) > (Number(heal.lastOkAt) || 0)) {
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
