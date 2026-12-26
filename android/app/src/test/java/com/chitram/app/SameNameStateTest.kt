package com.chitram.app

import com.chitram.app.data.Api
import com.chitram.app.data.StreamsResponse
import com.chitram.app.player.PlayPolicy
import com.chitram.app.player.PlayPolicy.Runtime
import com.chitram.app.player.PlayPolicy.SameName
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Server `sameNameState` (2026-12-26, review engine2c F1). Mirrors web/test/sameNameState.test.js.
 * Leo 949229: TMDB 163 min; the 6407 s Telugu file is another film named Leo. A shorter copy
 * (0.6 to 0.82) plays as a shorter version only once an answer says no such film exists.
 */
class SameNameStateTest {
    private fun parse(body: String): StreamsResponse = Api.json.decodeFromString(StreamsResponse.serializer(), body)
    private fun of(body: String) = parse(body).let { PlayPolicy.sameNameOf(it.sameNameFilm, it.sameNameState) }
    private val leo = 6_407_000L

    @Test fun theStateParsesAndOnlyNoneIsNotStrict() {
        assertEquals("pending", parse("""{"success":true,"sameNameFilm":true,"sameNameState":"pending","streams":[]}""").sameNameState)
        assertEquals(SameName.STRICT, of("""{"sameNameFilm":true,"sameNameState":"found"}"""))
        assertEquals(SameName.STRICT, of("""{"sameNameState":"pending"}"""))
        assertEquals(SameName.STRICT, of("""{"sameNameState":"failed"}"""))
        assertEquals(SameName.NONE, of("""{"sameNameState":"none"}"""))
        // tv, or an answer kept from before the field: no information
        assertNull(of("""{"streams":[]}"""))
    }

    @Test fun leoNeverPlaysAsShorterWhileTheLookupIsUnanswered() {
        // Before any answer: wait (UNKNOWN), never SHORTER.
        assertEquals(Runtime.UNKNOWN, PlayPolicy.judgeLength(163, leo, movie = true, sameName = SameName.UNKNOWN, pickedByHand = false))
        // Answer pending, failed or found: strict.
        assertEquals(Runtime.MISMATCH, PlayPolicy.judgeLength(163, leo, movie = true, sameName = SameName.STRICT, pickedByHand = false))
        // Answer none: a shorter version.
        assertEquals(Runtime.SHORTER, PlayPolicy.judgeLength(163, leo, movie = true, sameName = SameName.NONE, pickedByHand = false))
        // The right film plays in every state; the viewer's own pick is never held or rejected.
        for (s in SameName.values()) assertEquals(Runtime.OK, PlayPolicy.judgeLength(163, 9_688_000L, movie = true, sameName = s, pickedByHand = false))
        assertEquals(Runtime.SHORTER, PlayPolicy.judgeLength(163, leo, movie = true, sameName = SameName.UNKNOWN, pickedByHand = true))
        assertEquals(Runtime.SHORTER, PlayPolicy.judgeLength(163, leo, movie = true, sameName = SameName.STRICT, pickedByHand = true))
        // Episodes keep one level.
        assertEquals(Runtime.MISMATCH, PlayPolicy.judgeLength(50, 35 * 60_000L, movie = false, sameName = SameName.NONE, pickedByHand = false))
    }

    @Test fun aLaterAnswerSettlesAnEarlierUnknown() {
        assertEquals(SameName.STRICT, PlayPolicy.nextSameName(SameName.UNKNOWN, SameName.STRICT))
        assertEquals(SameName.NONE, PlayPolicy.nextSameName(SameName.STRICT, SameName.NONE))
        assertEquals(SameName.NONE, PlayPolicy.nextSameName(SameName.UNKNOWN, null))
        assertEquals(SameName.STRICT, PlayPolicy.nextSameName(SameName.STRICT, null))
    }

    @Test fun playerVmWiresTheState() {
        val vm = SourceText.app("player/PlayerVm.kt")
        // Every answer (first and ?full=1) goes through noteSameName with its state.
        assertTrue(vm.contains("noteSameName(r, PlayPolicy.sameNameOf(resp.sameNameFilm, resp.sameNameState))"))
        assertTrue(vm.contains("noteSameName(r, PlayPolicy.sameNameOf(more.sameNameFilm, more.sameNameState))"))
        // No answer from the VM: the lookup counts as failed (strict).
        assertTrue(vm.contains("noteSameName(r, SameName.STRICT, \"vm paused\")"))
        assertTrue(vm.contains("noteSameName(r, SameName.STRICT, \"vm unreachable\")"))
        val join = vm.substringAfter("private suspend fun joinVm(").substringBefore("\n    }\n")
        assertTrue(join.contains("noteSameName(r, SameName.STRICT, \"vm unreachable\")"))
        // Both length checks judge through judgeNow, which applies judgeLength with the title's state.
        assertTrue(vm.substringAfter("private fun judgeNow(").substringBefore("\n\n").contains("PlayPolicy.judgeLength("))
        assertTrue(vm.substringAfter("private fun checkRuntime()").substringBefore("\n    }\n").contains("judgeNow(s, r, d)"))
        assertTrue(vm.substringAfter("private fun checkLengthEarly()").substringBefore("\n    }\n").contains("judgeNow(s, r, d)"))
        // A new title starts unknown.
        assertTrue(vm.contains("sameName = SameName.UNKNOWN"))
    }

    @Test fun anUnsettledAnswerIsKeptOnlyBriefly() {
        // Review 2026-12-26: a kept pending/failed answer froze the strict rule for 30 min.
        var clock = 1_000_000L
        val sc = com.chitram.app.resolve.StreamCache(null) { clock }
        val row = """{"provider":"enginetwo","title":"e","url":"https://v/e.mp4","container":"mp4","quality":"720p","languages":["Telugu"],"durationSec":6407}"""
        sc.putVm("movie:949251", full = false, parse("""{"success":true,"sameNameFilm":true,"sameNameState":"pending","streams":[$row]}"""))
        sc.putVm("movie:949252", full = false, parse("""{"success":true,"sameNameFilm":true,"sameNameState":"failed","streams":[$row]}"""))
        sc.putVm("movie:949229", full = false, parse("""{"success":true,"sameNameFilm":true,"sameNameState":"found","streams":[$row]}"""))
        sc.putVm("movie:1793054", full = false, parse("""{"success":true,"sameNameState":"none","streams":[$row]}"""))
        assertTrue(com.chitram.app.resolve.StreamCache.UNSETTLED_TTL_MS <= 60_000L)
        clock += 1_000
        assertTrue(sc.vm("movie:949251", full = false) != null)
        clock += com.chitram.app.resolve.StreamCache.UNSETTLED_TTL_MS
        assertNull(sc.vm("movie:949251", full = false))
        assertNull(sc.vm("movie:949252", full = false))
        assertTrue(sc.vm("movie:949229", full = false) != null)
        assertTrue(sc.vm("movie:1793054", full = false) != null)
    }
}
