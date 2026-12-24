package com.chitram.app.player

import com.chitram.app.data.Ranking
import com.chitram.app.data.Source

/**
 * A row without the viewer's preferred language started before a row with it
 * existed. 656908 (2026-12-19): the first answer held Russian and Hindi rows
 * only; the Telugu rows came with the full follow-up (followFull) and the
 * playing row was never interrupted. Rule (same as web lib/player/lateTelugu.js):
 * switch ONCE to the best preferred-language row, keeping the position, while
 * the position is under [WINDOW_MS]. Never when the viewer picked a server,
 * language or track by hand, never twice per title.
 */
object LateTelugu {
    /** Position under which a late preferred-language row may still replace the playing one. */
    const val WINDOW_MS = 60_000L

    /**
     * true: the row offers [preferred]. false: the row names its languages and
     * [preferred] is not among them. null: no languages known (an untagged row
     * may be Telugu; it is never switched away from).
     */
    fun preferredState(s: Source?, preferred: String): Boolean? {
        if (s == null) return null
        if (s.hybrid) return true
        val langs = (s.languages + s.audioLanguages.orEmpty()).filter { Ranking.isKnownAudioLanguage(it) }
        if (langs.isEmpty()) return null
        return langs.any { Ranking.sameLanguage(it, preferred) }
    }

    /**
     * The row to switch to, or null. [sources] arrive ranked (Ranking.merge), so the
     * first preferred-language row is the best one. [failed]: rows already tried and
     * failed this play.
     */
    fun target(sources: List<Source>, playing: Source?, positionMs: Long, preferred: String,
               used: Boolean, viewerChose: Boolean, failed: Set<String> = emptySet()): Source? {
        if (used || viewerChose || playing == null) return null
        if (positionMs >= WINDOW_MS) return null
        if (preferredState(playing, preferred) != false) return null
        return sources.firstOrNull { it.id != playing.id && !it.unsupported && !it.lengthSuspect && it.id !in failed && Ranking.tier(it, preferred) <= 2 }
    }

    fun line(from: Source, to: Source, positionMs: Long, preferred: String): String =
        "[lang] late $preferred row ${to.provider}: switching once from ${from.provider} at ${positionMs / 1000}s"
}
