package com.chitram.app.resolve.shared

/**
 * Shared provider part (resolve/shared; server twin lib/providers/shared/claimWinner.js):
 * used by provider resolvers only, never by the engine. When several sources claim one language, only the LAST
 * claim in the first list holding two or more keeps it. Moved from the two
 * teluguClaimWinner copies (MultiMoviesResolver, VidriftResolver), 2026-12-26.
 *
 * Returns the winning key; null with one distinct claim or none (nothing to
 * drop); [noneTogether] when claims were never listed together.
 * [out]: a claim its own header contradicts. It never wins and does not count,
 * but keeps its place in the listing: a list holding it beside another claim
 * still orders them, and the last claim in it that is not out wins (review of
 * app 1.2.110, fault 3).
 */
object ClaimWinner {
    fun <T, K> lastClaimWins(
        lists: List<List<T>>, isClaim: (T) -> Boolean, keyOf: (T, Int) -> K, noneTogether: K?,
        out: (K) -> Boolean = { false },
    ): K? {
        fun claims(list: List<T>) = list.withIndex().filter { isClaim(it.value) }.map { keyOf(it.value, it.index) }.distinct()
        if (lists.flatMap { claims(it) }.distinct().count { !out(it) } < 2) return null
        for (l in lists) claims(l).let { keys ->
            val open = keys.filter { !out(it) }
            if (keys.size >= 2 && open.isNotEmpty()) return open.last()
        }
        return noneTogether
    }
}
