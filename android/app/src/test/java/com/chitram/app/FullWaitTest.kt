package com.chitram.app

import com.chitram.app.data.Api
import com.chitram.app.data.CodecSupport
import com.chitram.app.data.Ranking
import com.chitram.app.data.StreamsResponse
import com.chitram.app.player.FailPolicy
import com.chitram.app.player.PlayPolicy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * 784572, local web 2026-12-21 (same partial-then-full flow on the APK): the
 * partial answer held four CastleTV Telugu rows, all one wrong-length file
 * ("runtime mismatch (103m vs 154m)"), plus an untagged OneTouchTV row. The
 * failover left Telugu for OneTouchTV while the ?full=1 rows were pending.
 * The failover now waits for them (FailPolicy.failoverStep, FULL_WAIT_MS).
 */
class FullWaitTest {
    private val codecs = CodecSupport { _, _ -> null }

    private fun answer(body: String) = Api.json.decodeFromString(StreamsResponse.serializer(), body)
    private fun row(provider: String, url: String, langs: List<String>) =
        """{"provider":"$provider","title":"$provider","url":"$url","container":"hls","quality":"1080p","languages":[${langs.joinToString(",") { "\"$it\"" }}]}"""

    private val castleRows = (0..3).map { row("CastleTV", "https://v/castle-$it.m3u8", listOf("Telugu")) }
    private val partialBody = """{"success":true,"partial":true,"streams":[${(castleRows + row("OneTouchTV", "https://v/ot.m3u8", emptyList())).joinToString(",")}]}"""
    private val fullBody = """{"success":true,"streams":[${(castleRows + row("OneTouchTV", "https://v/ot.m3u8", emptyList()) + row("multimovies", "https://v/mm.m3u8", listOf("Telugu"))).joinToString(",")}]}"""

    private val partial = Ranking.fromResponse(answer(partialBody), "Telugu", codecs)
    private val castleIds = partial.filter { it.provider == "CastleTV" }.map { it.id }.toSet()

    @Test fun theBugNextAliveAloneLeavesTelugu() {
        assertEquals("OneTouchTV", PlayPolicy.nextAlive(partial, castleIds, "Telugu", 1080)?.provider)
    }

    @Test fun noTeluguLeftAndFullPendingWaits() {
        val step = FailPolicy.failoverStep(partial, castleIds, "Telugu", 1080, "Telugu", morePending = true, waitedMs = 0)
        assertTrue(step.wait)
        assertNull(step.next)
    }

    @Test fun theFullListsTeluguRowPlaysAfterTheMerge() {
        val (merged, _) = Ranking.mergeMoreLanguages(partial, answer(fullBody), "Telugu", codecs)
        // The merge keeps the rows already tried (same ids) and every tag.
        assertTrue(castleIds.all { id -> merged.any { it.id == id && it.languages == listOf("Telugu") } })
        val step = FailPolicy.failoverStep(merged, castleIds, "Telugu", 1080, "Telugu", morePending = false, waitedMs = 3_000)
        assertFalse(step.wait)
        assertEquals("multimovies", step.next?.provider)
        assertEquals(listOf("Telugu"), step.next?.languages)
    }

    @Test fun fullEndsWithoutTeluguTheExistingOrderStands() {
        val step = FailPolicy.failoverStep(partial, castleIds, "Telugu", 1080, "Telugu", morePending = false, waitedMs = 4_000)
        assertFalse(step.wait)
        assertEquals("OneTouchTV", step.next?.provider)
    }

    @Test fun theWaitIsCapped() {
        assertEquals(20_000L, FailPolicy.FULL_WAIT_MS)
        assertTrue(FailPolicy.failoverStep(partial, castleIds, "Telugu", 1080, "Telugu", true, FailPolicy.FULL_WAIT_MS - 1).wait)
        val after = FailPolicy.failoverStep(partial, castleIds, "Telugu", 1080, "Telugu", true, FailPolicy.FULL_WAIT_MS)
        assertFalse(after.wait)
        assertEquals("OneTouchTV", after.next?.provider)
    }

    @Test fun neverWaitsWhenTheListIsComplete() {
        assertFalse(FailPolicy.failoverStep(partial, castleIds, "Telugu", 1080, "Telugu", morePending = false).wait)
    }

    @Test fun neverWaitsWhileATeluguRowIsAlive() {
        val step = FailPolicy.failoverStep(partial, setOf(castleIds.first()), "Telugu", 1080, "Telugu", morePending = true)
        assertFalse(step.wait)
        assertEquals("CastleTV", step.next?.provider)
    }

    @Test fun noLanguageKnownUsesThePreferredOne() {
        assertTrue(FailPolicy.failoverStep(partial, castleIds, null, 1080, "Telugu", morePending = true).wait)
    }

    @Test fun nothingAliveNoWait() {
        val step = FailPolicy.failoverStep(partial, partial.map { it.id }.toSet(), "Telugu", 1080, "Telugu", morePending = true)
        assertFalse(step.wait)
        assertNull(step.next)
    }

    // 1384528 (2026-12-21, after the first fix): multi-audio CastleTV rows list Hindi
    // first, so the language read from the failed row was Hindi and the wait never ran.
    @Test fun multiAudioRowWantsThePreferredLanguage() {
        val multi = (0..2).map { row("CastleTV", "https://v/m-$it.m3u8", listOf("Hindi", "Kannada", "Malayalam", "Tamil", "Telugu")) }
        val list = Ranking.fromResponse(answer("""{"success":true,"partial":true,"streams":[${(multi + row("gdmirror", "https://v/gd.m3u8", listOf("Hindi"))).joinToString(",")}]}"""), "Telugu", codecs)
        val dead = list.filter { it.provider == "CastleTV" }.map { it.id }.toSet()
        val failed = list.first { it.provider == "CastleTV" }
        val want = FailPolicy.wantedLanguage(null, failed, "Hindi", "Telugu")
        assertEquals("Telugu", want)
        assertEquals("Hindi", FailPolicy.wantedLanguage("Hindi", failed, "Hindi", "Telugu"))
        assertEquals("Hindi", FailPolicy.wantedLanguage(null, list.first { it.provider == "gdmirror" }, "Hindi", "Telugu"))
        assertTrue(FailPolicy.failoverStep(list, dead, "Hindi", 1080, want, morePending = true).wait)
        assertEquals("gdmirror", FailPolicy.failoverStep(list, dead, "Hindi", 1080, want, morePending = false).next?.provider)
    }

    private fun src(path: String) = listOf(File("src/main/java/com/chitram/app/$path"), File("app/src/main/java/com/chitram/app/$path")).first { it.exists() }.readText()

    @Test fun playerVmFailoverAsksFailoverStep() {
        val vm = src("player/PlayerVm.kt")
        val body = vm.substring(vm.indexOf("private fun failover("), vm.indexOf("private fun playChecked("))
        assertTrue(body.contains("FailPolicy.failoverStep("))
        assertTrue(body.contains("morePending()"))
        assertTrue(vm.contains("FailPolicy.wantedLanguage(selectedAudioLanguage, failed, ctxLang, desiredAudio())"))
    }
}
