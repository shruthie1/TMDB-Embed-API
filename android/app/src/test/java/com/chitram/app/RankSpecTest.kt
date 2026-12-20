package com.chitram.app

import com.chitram.app.ui.common.Rank
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Top 10 rank badge (2026-12-20): a small "#" beside a large numeral, ranks 1
 * to 10 on the home `top10` row only. [Rank] mirrors web tokens.css --rank-*
 * (web test/rankTokens.test.js checks the same pairs from the web side) and
 * the web rule in components/Card.jsx (rankFor, rankLabel).
 */
class RankSpecTest {
    private fun read(vararg paths: String) = paths.map(::File).first { it.exists() }.readText()
    private val tokens by lazy { read("../../web/app/tokens.css", "../web/app/tokens.css").replace(Regex("/\\*[\\s\\S]*?\\*/"), "") }
    private val card by lazy { read("../../web/components/Card.jsx", "../web/components/Card.jsx") }
    private val common by lazy { read("src/main/java/com/chitram/app/ui/common/Common.kt", "app/src/main/java/com/chitram/app/ui/common/Common.kt") }
    private val tvApp by lazy { read("src/main/java/com/chitram/app/ui/tv/TvApp.kt", "app/src/main/java/com/chitram/app/ui/tv/TvApp.kt") }
    private val phoneApp by lazy { read("src/main/java/com/chitram/app/ui/phone/PhoneApp.kt", "app/src/main/java/com/chitram/app/ui/phone/PhoneApp.kt") }

    private fun css(name: String) = Regex("$name:([^;]+);").find(tokens)!!.groupValues[1].trim()
    private fun num(name: String) = Regex("^-?[0-9.]+").find(css(name))!!.value.toFloat()
    private fun weight(name: String): Int {
        val v = css(name)
        val ref = Regex("var\\((--[\\w-]+)\\)").find(v)?.groupValues?.get(1)
        return (if (ref != null) css(ref) else v).toFloat().toInt()
    }

    @Test fun ranksOneToTenOnTop10Only() {
        assertEquals("top10", Rank.KIND)
        assertEquals(10, Rank.MAX)
        assertEquals(1, Rank.of("top10", 0))
        assertEquals(10, Rank.of("top10", 9))
        assertNull(Rank.of("top10", 10))
        assertNull(Rank.of("top10", -1))
        for (k in listOf("recent", "series", "continue", "list", "genre-28", "te", "series-te", "rec-1")) assertNull(k, Rank.of(k, 0))
        assertEquals((1..10).toList(), (0 until 27).mapNotNull { Rank.of("top10", it) })
    }

    @Test fun screenReaderTextMatchesWeb() {
        assertEquals("Rank 1", Rank.label(1))
        assertEquals("Rank 10", Rank.label(10))
        assertTrue(card.contains("rankLabel = (rank) => `Rank \${rank}`"))
        assertTrue(card.contains("RANK_KIND = '${Rank.KIND}'"))
        assertTrue(card.contains("RANK_MAX = ${Rank.MAX}"))
    }

    @Test fun tokensMatchWeb() {
        assertEquals(num("--rank-num-ratio"), Rank.NUM_RATIO, 0.0001f)
        assertEquals(num("--rank-hash-ratio"), Rank.HASH_RATIO, 0.0001f)
        assertEquals(num("--rank-inset-ratio"), Rank.INSET_RATIO, 0.0001f)
        assertEquals(num("--rank-scrim-h-ratio"), Rank.SCRIM_H_RATIO, 0.0001f)
        assertEquals(weight("--rank-num-weight"), Rank.NUM_WEIGHT)
        assertEquals(weight("--rank-hash-weight"), Rank.HASH_WEIGHT)
        assertEquals(num("--rank-tracking"), Rank.TRACKING_EM, 0.0001f)
        assertEquals(num("--rank-hash-gap"), Rank.HASH_GAP_EM, 0.0001f)
        assertEquals(num("--rank-hash-alpha"), Rank.HASH_ALPHA, 0.0001f)
        val sh = Regex("0 ([0-9.]+)px ([0-9.]+)px rgb\\(var\\(--rgb-black\\) / ([0-9.]+)\\)").find(css("--rank-shadow"))!!.groupValues
        assertEquals(sh[1].toFloat(), Rank.SHADOW_Y, 0.0001f)
        assertEquals(sh[2].toFloat(), Rank.SHADOW_BLUR, 0.0001f)
        assertEquals(sh[3].toFloat(), Rank.SHADOW_ALPHA, 0.0001f)
        val stops = Regex("rgb\\(var\\(--rgb-bg\\) / ([0-9.]+)\\) ([0-9.]+)%").findAll(css("--rank-scrim")).toList()
        assertEquals(stops.map { it.groupValues[1].toFloat() }, Rank.SCRIM_ALPHAS)
        assertEquals(stops.map { it.groupValues[2].toFloat() / 100f }, Rank.SCRIM_STOPS)
        assertTrue(css("--rank-scrim").startsWith("radial-gradient(farthest-corner at 0% 100%"))
    }

    @Test fun hashSmallerAndBadgeClearOfCentre() {
        assertTrue(Rank.HASH_RATIO in 0.3f..0.6f)
        // Numeral under a third of the poster width; the scrim covers at most
        // the bottom third of a 2:3 poster (SCRIM_H_RATIO of width / 1.5).
        assertTrue(Rank.NUM_RATIO <= 0.33f)
        assertTrue(Rank.SCRIM_H_RATIO / 1.5f <= 0.34f)
    }

    @Test fun bothSurfacesUseTheSharedBadge() {
        // The home row passes Rank.of(kind, index), never the old row.ranked + 1.
        assertTrue(phoneApp.contains("rank = Rank.of(row.kind, i)"))
        assertTrue(tvApp.contains("rank = Rank.of(row.kind, i)"))
        assertFalse(phoneApp.contains("if (row.ranked) i + 1"))
        assertFalse(tvApp.contains("if (row.ranked) i + 1"))
        assertTrue(phoneApp.contains("if (rank != null) RankBadge(rank)"))
        assertTrue(tvApp.contains("if (rank != null) RankBadge(rank)"))
        // One badge, with a content description and no outline.
        val badge = common.substringAfter("fun androidx.compose.foundation.layout.BoxScope.RankBadge").substringBefore("\n}\n")
        assertTrue(badge.contains("contentDescription = Rank.label(rank)"))
        assertFalse(badge.contains("border("))
        assertTrue(badge.contains("tnum"))
    }
}
