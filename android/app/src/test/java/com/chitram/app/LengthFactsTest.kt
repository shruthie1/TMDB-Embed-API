package com.chitram.app

import com.chitram.app.data.Api
import com.chitram.app.data.CodecSupport
import com.chitram.app.data.LastProviderStore
import com.chitram.app.data.Ranking
import com.chitram.app.data.Source
import com.chitram.app.data.StreamsResponse
import com.chitram.app.player.LastPlayed
import com.chitram.app.player.LateTelugu
import com.chitram.app.player.PlayPolicy
import com.chitram.app.player.PlayPolicy.Runtime
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Mirrors web/test/lengthFacts.test.js. Server fields (2026-12-24): top-level
 * sameNameFilm, row durationSec, row lengthSuspect. Leo 949229: TMDB 163 min.
 */
class LengthFactsTest {
    private val codecs = CodecSupport { _, _ -> null }
    private fun parse(body: String): StreamsResponse = Api.json.decodeFromString(StreamsResponse.serializer(), body)
    private fun raw(p: String, lang: String?, extra: String = "") =
        """{"provider":"$p","title":"$p","url":"https://v/$p.m3u8","container":"hls","quality":"720p","languages":[${lang?.let { "\"$it\"" } ?: ""}]$extra}"""
    private fun rows(vararg r: String, top: String = "") = Ranking.fromResponse(parse("""{"success":true$top,"streams":[${r.joinToString(",")}]}"""), "Telugu", codecs)

    @Test fun sameNameFilmMakesTheRuleStrictExceptOnAHandPick() {
        assertEquals(Runtime.SHORTER, PlayPolicy.lengthVerdict(163, 6_407_000L, movie = true))
        assertEquals(Runtime.MISMATCH, PlayPolicy.lengthVerdict(163, 6_407_000L, movie = true, strict = true))
        assertEquals(Runtime.OK, PlayPolicy.lengthVerdict(163, 9_688_000L, movie = true, strict = true))
        assertTrue(PlayPolicy.strictLength(sameNameFilm = true, pickedByHand = false))
        assertFalse(PlayPolicy.strictLength(sameNameFilm = true, pickedByHand = true))
        assertFalse(PlayPolicy.strictLength(sameNameFilm = false, pickedByHand = false))
    }

    @Test fun theAnswerAndRowFieldsParse() {
        assertTrue(parse("""{"success":true,"sameNameFilm":true,"streams":[]}""").sameNameFilm)
        assertFalse(parse("""{"success":true,"streams":[]}""").sameNameFilm)
        val s = rows(raw("gd", "Telugu", ""","durationSec":9688.4,"lengthSuspect":true""")).single()
        assertEquals(9688.4, s.durationSec!!, 0.0)
        assertTrue(s.lengthSuspect)
        val t = rows(raw("mm", "Telugu", ""","durationSec":-3""")).single()
        assertNull(t.durationSec)
        assertFalse(t.lengthSuspect)
    }

    @Test fun aSuspectRowSortsBelowEveryRowAcrossLanguagesAndIsKept() {
        val list = rows(raw("castletv", "Telugu", ""","lengthSuspect":true"""), raw("vidrock", "Hindi"), raw("multimovies", "Telugu"), raw("onetouchtv", null))
        assertEquals(listOf("multimovies", "vidrock", "onetouchtv", "castletv"), list.map { it.provider })
        // A pin never lifts it.
        val pinned = Ranking.fromResponse(parse("""{"success":true,"streams":[${raw("castletv", "Telugu", ""","lengthSuspect":true""")},${raw("multimovies", "Telugu")}]}"""), "Telugu", codecs, pin = "castletv", manual = true)
        assertEquals("multimovies", pinned.first().provider)
        assertEquals("castletv", Ranking.menuOrder(list).last().provider)
    }

    @Test fun failoverAndTheStartRowNeverLiftASuspectRow() {
        val list = rows(raw("castletv", "Telugu", ""","lengthSuspect":true"""), raw("vidrock", "Hindi"), raw("onetouchtv", null))
        assertEquals("onetouchtv", PlayPolicy.nextAlive(list, emptySet(), "Telugu", null)!!.provider)
        assertEquals("castletv", PlayPolicy.nextAlive(list, list.filter { it.provider != "castletv" }.map { it.id }.toSet(), "Telugu", null)!!.provider)
        assertNull(LastPlayed.startRow(list, LastProviderStore.Pin("castletv", manual = false), "Telugu"))
        val hi = list.first { it.provider == "vidrock" }
        assertNull(LateTelugu.target(list, hi, 5_000L, "Telugu", used = false, viewerChose = false))
    }

    private val full = rows(raw("gd", "Telugu", ""","durationSec":9688""")).single()
    private val short = rows(raw("mm", "Telugu", ""","durationSec":6407""")).single()

    @Test fun fullAndShortAreKnownOnlyFromDurationSec() {
        assertTrue(PlayPolicy.fullLengthKnown(full, 163))
        assertTrue(PlayPolicy.knownShort(short, 163))
        assertFalse(PlayPolicy.knownShort(full, 163))
        val unknown = rows(raw("u", "Telugu")).single()
        assertFalse(PlayPolicy.fullLengthKnown(unknown, 163) || PlayPolicy.knownShort(unknown, 163))
        assertFalse(PlayPolicy.fullLengthKnown(full, null))
    }

    @Test fun aShorterRowLeavesOnlyForAnUntriedSameLanguageFullRow() {
        val playing = rows(raw("mm", "Telugu")).single()
        assertEquals("gd", PlayPolicy.shorterExit(listOf(playing, full), playing, 163, emptySet(), emptySet())?.provider)
        val hindiFull = rows(raw("hi", "Hindi", ""","durationSec":9688""")).single()
        assertNull(PlayPolicy.shorterExit(listOf(playing, hindiFull), playing, 163, emptySet(), emptySet()))
        val unknown = rows(raw("te", "Telugu")).single()
        assertNull(PlayPolicy.shorterExit(listOf(playing, unknown), playing, 163, emptySet(), emptySet()))
        assertNull(PlayPolicy.shorterExit(listOf(playing, full), playing, 163, setOf(full.id), emptySet()))
        assertNull(PlayPolicy.shorterExit(listOf(playing, full), playing, 163, emptySet(), setOf(full.id)))
        assertNull(PlayPolicy.shorterExit(listOf(playing, full.copy(lengthSuspect = true)), playing, 163, emptySet(), emptySet()))
    }

    @Test fun theFirstPickPrefersAKnownFullRowOverAKnownShortOne() {
        assertEquals("gd", PlayPolicy.preferFullLength(short, listOf(short, full), 163).provider)
        val unknown = rows(raw("u", "Telugu")).single()
        assertEquals("u", PlayPolicy.preferFullLength(unknown, listOf(unknown, full), 163).provider)
        assertEquals("mm", PlayPolicy.preferFullLength(short, listOf(short, unknown), 163).provider)
        assertEquals("mm", PlayPolicy.preferFullLength(short, listOf(short, full), null).provider)
    }

    // ---- PlayerVm wiring (guard tests on the source) ------------------------

    private val src = listOf(File("src/main/java/com/chitram/app/player/PlayerVm.kt"), File("app/src/main/java/com/chitram/app/player/PlayerVm.kt")).first { it.exists() }.readText()
    private fun fn(name: String): String {
        val i = src.indexOf("private fun $name(")
        assertTrue("$name exists", i >= 0)
        val j = src.indexOf("\n    private fun ", i + 1).let { if (it < 0) src.length else it }
        return src.substring(i, j)
    }

    @Test fun bothChecksAreStrictOnSameNameFilmUnlessPickedByHand() {
        assertTrue(src.contains("private fun strictNow(s: Source) = PlayPolicy.strictLength(sameNameFilm, pickedByHand = s.id == manualPickId)"))
        assertTrue(fn("checkRuntime").contains("PlayPolicy.lengthVerdict(r.runtimeMin, d, movie = r.type != \"tv\", strict = strictNow(s))"))
        assertTrue(fn("checkLengthEarly").contains("PlayPolicy.lengthVerdict(r.runtimeMin, d, movie = r.type != \"tv\", strict = strictNow(s))"))
    }

    @Test fun aLateSameNameFilmRejudgesTheShorterRowNowPlaying() {
        val f = fn("noteSameNameFilm")
        assertTrue(f.contains("s.id == manualPickId) return"))
        assertTrue(f.contains("rejectShort(s, r, d)"))
        assertTrue(src.contains("if (resp.sameNameFilm) noteSameNameFilm(r)"))
        assertTrue(src.contains("if (more.sameNameFilm) noteSameNameFilm(r)"))
    }

    @Test fun aShorterRowLeavesOnlyThroughShorterExitWithNoReport() {
        val f = fn("leaveShorter")
        assertTrue(f.contains("PlayPolicy.shorterExit(sources, s, r.runtimeMin, tried, leftShort)"))
        assertFalse(f.contains("report(") || f.contains("tried +="))
        assertTrue(fn("checkRuntime").contains("if (!leaveShorter(s, r, d)) playShorter(s, r.runtimeMin!!, d)"))
        assertTrue(fn("checkLengthEarly").contains("leaveShorter(s, r, d)"))
    }

    @Test fun theFirstPickUsesDurationSec() {
        assertTrue(src.contains("PlayPolicy.preferFullLength(last ?: sources.first(), sources, r.runtimeMin.takeIf { r.type != \"tv\" })"))
    }
}
