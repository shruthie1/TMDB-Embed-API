package com.chitram.app

import com.chitram.app.data.Api
import com.chitram.app.data.CodecSupport
import com.chitram.app.data.Ranking
import com.chitram.app.data.StreamsResponse
import com.chitram.app.player.PlayPolicy
import com.chitram.app.player.PlayPolicy.Runtime
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Mirrors web/test/runtimeCheck.test.js. Two levels for films (user decision
 * 2026-12-24): under 0.6 of the runtime or under 40 min is rejected; 0.6 to 0.82 is
 * a shorter version that plays at once with a note; 0.82 and over is normal.
 * Episodes keep one level. Leo 949229: TMDB 163 min, every Telugu copy 6407 s.
 */
class ShorterVersionTest {
    private fun ms(sec: Double) = (sec * 1000).toLong()

    @Test fun leoIsAShorterVersion() {
        assertEquals(Runtime.SHORTER, PlayPolicy.lengthVerdict(163, ms(6407.0), movie = true))
        assertEquals("Shorter version: 107 of 163 min", PlayPolicy.shorterNote(163, ms(6407.0)))
        assertEquals(Runtime.SHORTER, PlayPolicy.lengthVerdict(138, ms(5965.76), movie = true))
    }

    @Test fun theClipTrailersAndBrokenFilesAreStillRejected() {
        assertEquals(0.6, PlayPolicy.SHORTER_MIN_RATIO, 0.0)
        assertEquals(40, PlayPolicy.SHORTER_FLOOR_MIN)
        assertEquals(Runtime.MISMATCH, PlayPolicy.lengthVerdict(163, ms(600.0), movie = true))
        assertEquals(Runtime.MISMATCH, PlayPolicy.lengthVerdict(20, ms(600.0), movie = true))
        // Floor min(40, 0.6 x runtime) since 2026-12-24 (server rowLength.lengthTiers, web runtimeCheck).
        assertEquals(Runtime.SHORTER, PlayPolicy.lengthVerdict(50, ms(35 * 60.0), movie = true))
        assertEquals(Runtime.MISMATCH, PlayPolicy.lengthVerdict(50, ms(29 * 60.0), movie = true))
        assertEquals(Runtime.MISMATCH, PlayPolicy.lengthVerdict(138, ms(0.59 * 138 * 60), movie = true))
        assertEquals(Runtime.SHORTER, PlayPolicy.lengthVerdict(138, ms(0.61 * 138 * 60), movie = true))
    }

    /** A 35-min film (fixture `tiers`): a 0.7 cut is a shorter version; the 1000 s fragment is not. */
    @Test fun aFilmUnderFortyMinutesHasAShorterVersion() {
        assertEquals(Runtime.OK, PlayPolicy.lengthVerdict(35, ms(2100.0), movie = true))
        assertEquals(Runtime.SHORTER, PlayPolicy.lengthVerdict(35, ms(0.7 * 2100), movie = true))
        assertEquals(Runtime.MISMATCH, PlayPolicy.lengthVerdict(35, ms(1000.0), movie = true))
        assertTrue(PlayPolicy.resolverDrops(35, ms(1000.0), movie = true))
        assertTrue(!PlayPolicy.resolverDrops(35, ms(0.7 * 2100), movie = true))
    }

    @Test fun normalAndUnknownAreUnchanged() {
        assertEquals(Runtime.OK, PlayPolicy.lengthVerdict(163, ms(0.82 * 163 * 60) + 1, movie = true))
        assertEquals(Runtime.UNKNOWN, PlayPolicy.lengthVerdict(null, ms(6407.0), movie = true))
        assertEquals(Runtime.UNKNOWN, PlayPolicy.lengthVerdict(163, androidx.media3.common.C.TIME_UNSET, movie = true))
    }

    @Test fun episodesKeepOneLevel() {
        assertEquals(Runtime.MISMATCH, PlayPolicy.lengthVerdict(163, ms(6407.0), movie = false))
        // HubcloudResolver and every other caller of runtimeVerdict keep one level.
        assertEquals(Runtime.MISMATCH, PlayPolicy.runtimeVerdict(163, ms(6407.0)))
    }

    @Test fun aFinalLengthIsJudgedWithNoWaitAGrowingOneAfterTheFrame() {
        assertTrue(PlayPolicy.judgeBeforeFrame(6_407_000L, dynamic = false))
        assertFalse(PlayPolicy.judgeBeforeFrame(6_407_000L, dynamic = true))
        assertFalse(PlayPolicy.judgeBeforeFrame(androidx.media3.common.C.TIME_UNSET, dynamic = false))
        assertFalse(PlayPolicy.judgeBeforeFrame(0L, dynamic = false))
    }

    // Problem 2 (Leo 949229, 1.2.97, 2026-12-24 09:29:21 UTC): a full-length gdmirror row
    // passed, died 6 s later, and the play dead-ended because every 106 min copy had been
    // rejected before it. Now no shorter copy is rejected, so when the full row dies the
    // next alive Telugu row is a shorter copy, and it plays.
    @Test fun leoAFullRowThatDiesDoesNotDeadEnd() {
        val codecs = CodecSupport { _, _ -> null }
        fun row(p: String) = """{"provider":"$p","title":"$p","url":"https://v/$p.m3u8","container":"hls","quality":"720p","languages":["Telugu"]}"""
        val body = """{"success":true,"streams":[${listOf("gdmirror", "castletv", "multimovies").joinToString(",") { row(it) }}]}"""
        val rows = Ranking.fromResponse(Api.json.decodeFromString(StreamsResponse.serializer(), body), "Telugu", codecs)
        val full = rows.first { it.provider == "gdmirror" }
        val next = PlayPolicy.nextAlive(rows, setOf(full.id), "Telugu", 720)!!
        assertTrue(next.provider in setOf("castletv", "multimovies"))
        assertEquals(Runtime.SHORTER, PlayPolicy.lengthVerdict(163, ms(6407.0), movie = true))
    }

    // ---- PlayerVm wiring (guard tests on the source) ------------------------

    private val src = listOf(File("src/main/java/com/chitram/app/player/PlayerVm.kt"), File("app/src/main/java/com/chitram/app/player/PlayerVm.kt")).first { it.exists() }.readText()
    private fun fn(name: String): String {
        val i = src.indexOf("private fun $name(")
        assertTrue("$name exists", i >= 0)
        val j = src.indexOf("\n    private fun ", i + 1).let { if (it < 0) src.length else it }
        return src.substring(i, j)
    }

    @Test fun bothChecksUseTheTwoLevelRuleByTitleType() {
        assertTrue(fn("checkRuntime").contains("PlayPolicy.lengthVerdict(r.runtimeMin, d, movie = r.type != \"tv\""))
        assertTrue(fn("checkRuntime").contains("playShorter(s, r.runtimeMin!!, d)"))
        assertTrue(fn("checkLengthEarly").contains("PlayPolicy.lengthVerdict(r.runtimeMin, d, movie = r.type != \"tv\""))
    }

    @Test fun theEarlyCheckAddsNoWaitAndOnlyRejects() {
        val f = fn("checkLengthEarly")
        assertTrue(f.contains("landed || judged || runtimeDone || framedThisPlay || phase != Phase.Playing"))
        assertTrue(f.contains("PlayPolicy.judgeBeforeFrame(d, player.isCurrentMediaItemDynamic)"))
        assertTrue(f.contains("!= PlayPolicy.Runtime.MISMATCH) return"))
        assertTrue(f.contains("rejectShort(s, r, d)"))
        assertFalse("never holds play", f.contains("playWhenReady") || f.contains("pause()"))
        assertTrue(src.contains("override fun onTimelineChanged(timeline: Timeline, reason: Int) { checkLengthEarly() }"))
        assertTrue(src.substring(src.indexOf("if (state == Player.STATE_READY) {")).take(200).contains("checkLengthEarly()"))
    }

    @Test fun aShorterVersionPlaysOnWithOneNoteAndNoReport() {
        val f = fn("playShorter")
        assertTrue(f.contains("if (!shorterNoted) { shorterNoted = true; notice = note }"))
        assertFalse(f.contains("report("))
        assertTrue("the refresh budget still comes back", f.contains("okPlayedMs = 0L"))
        val start = src.substring(src.indexOf("fun start(r: PlayRequest)")).take(800)
        assertTrue(start.contains("shorterNoted = false"))
    }

    @Test fun aMismatchWithNoRowLeftWaitsForTheListThenPlaysOn() {
        val f = fn("rejectShort")
        assertTrue(f.contains("FailPolicy.keepWaiting(") && f.contains("waitForFull("))
        assertTrue(fn("afterShortWait").contains("player.play()"))
    }

    @Test fun noAgreementCodeIsLeft() {
        for (w in listOf("agreement", "playAgreed", "flushHeld", "shortLeft", "ShortRow")) assertFalse(w, src.contains(w))
    }

    @Test fun everyFailureGoesThroughTheOnceFilter() {
        assertTrue(fn("sendFailure").contains("reportedFailures.first(PlayPolicy.failureKey("))
        assertEquals(2, Regex("""g\.api\.reportPlayback\(""").findAll(src).count())
    }

    @Test fun theRefreshBudgetComesBackAfterRealPlay() {
        assertTrue(fn("checkBudget").contains("FailPolicy.realPlay("))
        assertTrue(fn("checkBudget").contains("refreshedOnce = false"))
    }
}
