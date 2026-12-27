'use strict';
// Shared provider part: when several sources claim one language, only the LAST
// claim in the first list holding two or more keeps it. Moved from the two
// copies of teluguClaimWinner (providers/multimovies.js, providers/vidrift.js),
// 2026-12-26. The APK twin is engine/parts/ClaimWinner.kt.
//
// `lists`: each answer's items, in answer order. `isClaim(item)`: the item
// claims the language. `keyOf(item, index)`: one key per source (claims with
// one key count once). Returns the winning key; null when one distinct claim
// or none (nothing to drop); `noneTogether` (default '') when claims were
// never listed together (none stands: unknown over wrong).
// `out(key)` (default none): a claim its own header contradicts. It never
// wins and does not count, but it keeps its place in the listing: a list
// holding it beside another claim still orders them, and the last claim in it
// that is not out wins (review of app 1.2.110, fault 3). Pure.
function lastClaimWins(lists, { isClaim, keyOf, noneTogether = '', out = () => false }) {
    const claims = (list) => [...new Set((list || []).map((item, i) => (isClaim(item) ? keyOf(item, i) : undefined))
        .filter((k) => k !== undefined))];
    const all = new Set((lists || []).flatMap(claims).filter((k) => !out(k)));
    if (all.size < 2) return null;
    for (const list of lists) {
        const keys = claims(list);
        const open = keys.filter((k) => !out(k));
        if (keys.length >= 2 && open.length) return open[open.length - 1];
    }
    return noneTogether;
}

module.exports = { lastClaimWins };
