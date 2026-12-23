package com.chitram.app

import com.chitram.app.data.Api
import com.chitram.app.data.CodecSupport
import com.chitram.app.data.Ranking
import com.chitram.app.data.StreamsResponse
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Srimathi 1737773 (2026-12-23): the server labels a failed Telugu GUESS
 * "guess-failed" and the working untagged rows it goes below "untagged-ok"
 * (lib/media/guessDemotion.js). Same order as web backend.js sourceTier:
 * Telugu, untagged-ok, guess-failed, then every other row. Nothing dropped.
 */
class GuessDemotionTest {
    private val codecs = CodecSupport { _, _ -> null }

    private fun row(provider: String, langs: String, extra: String = "") =
        """{"url":"https://cdn.example/$provider.m3u8","provider":"$provider","container":"hls","quality":"1080p","languages":[$langs]$extra}"""

    private fun answer(vararg rows: String) =
        Api.json.decodeFromString(StreamsResponse.serializer(), """{"streams":[${rows.joinToString(",")}]}""")

    private val vm = answer(
        row("castletv", "\"Telugu\""),
        row("vidout", "", ""","langRank":"untagged-ok""""),
        row("multimovies", "\"Telugu\"", ""","langRank":"guess-failed""""),
        // A Hindi row with an audio menu is tier 3 on its own: it must stay below the guess.
        row("vidrock", "\"Hindi\"", ""","selectableAudio":true,"audio":[{"language":"Hindi"},{"language":"English"}]"""),
        row("ott", "\"Hindi\""),
    )

    @Test fun keepsServerOrderAcrossTiers() {
        val rows = Ranking.fromResponse(vm, "Telugu", codecs)
        assertEquals(listOf("castletv", "vidout", "multimovies", "vidrock", "ott"), rows.map { it.provider })
        assertEquals(5, rows.size)
    }

    @Test fun guessLeavesTheTeluguTiersButKeepsItsLabel() {
        val guess = Ranking.fromResponse(vm, "Telugu", codecs).first { it.provider == "multimovies" }
        assertEquals(Ranking.GUESS_FAILED, guess.langRank)
        assertEquals(listOf("Telugu"), guess.languages)
        assertTrue(Ranking.tier(guess, "Telugu") > 2)
    }

    @Test fun pinNeverLiftsHindiOrTheGuessOverUntaggedOk() {
        val rows = Ranking.fromResponse(answer(*vm.streams.drop(1).map { Api.json.encodeToString(com.chitram.app.data.RawStream.serializer(), it) }.toTypedArray()),
            "Telugu", codecs, pin = "multimovies")
        assertEquals(listOf("vidout", "multimovies", "vidrock", "ott"), rows.map { it.provider })
        val pinnedHindi = Ranking.fromResponse(answer(*vm.streams.drop(1).map { Api.json.encodeToString(com.chitram.app.data.RawStream.serializer(), it) }.toTypedArray()),
            "Telugu", codecs, pin = "vidrock")
        assertEquals(listOf("vidout", "multimovies", "vidrock", "ott"), pinnedHindi.map { it.provider })
    }

    @Test fun guessIsNotAStartRowInTelugu() {
        val rows = Ranking.fromResponse(vm, "Telugu", codecs)
        // LastPlayed counts tiers 0-2 as the language: the failed guess is not one.
        assertTrue(rows.filter { Ranking.tier(it, "Telugu") <= 2 }.none { it.provider == "multimovies" })
    }

    @Test fun unknownLabelIsIgnored() {
        val s = Ranking.fromResponse(answer(row("a", "\"Telugu\"", ""","langRank":"boom"""")), "Telugu", codecs).single()
        assertNull(s.langRank)
        assertEquals(2, Ranking.tier(s, "Telugu"))
    }

    @Test fun failoverPrefersUntaggedOkThenGuessThenPlainUntagged() {
        val rows = Ranking.fromResponse(answer(
            row("castletv", "\"Telugu\""),
            row("plain", ""),
            row("multimovies", "\"Telugu\"", ""","langRank":"guess-failed""""),
            row("vidout", "", ""","langRank":"untagged-ok""""),
            row("ott", "\"Hindi\""),
        ), "Telugu", codecs)
        val dead = rows.filter { it.provider == "castletv" }.map { it.id }.toSet()
        val order = com.chitram.app.player.PlayPolicy.ordered(rows, dead, "Telugu", null).map { it.provider }
        assertEquals(listOf("vidout", "multimovies", "plain", "ott"), order)
    }
}
