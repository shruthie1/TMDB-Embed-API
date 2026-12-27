package com.chitram.app

import com.chitram.app.data.Api
import com.chitram.app.data.CodecSupport
import com.chitram.app.data.Ranking
import com.chitram.app.data.RawStream
import com.chitram.app.data.StreamsResponse
import com.chitram.app.player.DirectRoute
import com.chitram.app.player.FailPolicy
import com.chitram.app.player.PlayClock
import com.chitram.app.player.StallSwitch
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The player switch rules (StallSwitch, FailPolicy). Drives StallSwitch + PlayClock the way PlayerVm does. */
class PlayerSwitchRulesTest {
    private val SWITCH = 25_000L // PlayerVm.STALL_SWITCH_MS

    /**
     * PlayerVm.play() resets playClock (PlayerVm.kt:1202) but never stallSwitch (only seek :484,
     * back online :2466, or the switch itself). Row A stalls 10 s after 30 min of play, the viewer
     * picks row B. Row B plays 20 min with a normal 3 s rebuffer every 60 s, each followed by 57 s of play.
     */
    private fun runRowB(resetOnPlay: Boolean): Long? {
        val stall = StallSwitch(SWITCH)
        val clock = PlayClock()
        var now = 1_000_000L
        clock.reset(now, playing = true)
        now += 30 * 60_000L
        clock.onPlaying(false, now)
        // Row A buffers 10 s (ticks every 500 ms, as checkStall).
        repeat(20) { now += 500; stall.tick(true, clock.ms(now), 0, now) }
        // play(B): PlayerVm.kt:1202.
        clock.reset(now, playing = false)
        if (resetOnPlay) stall.reset()
        val start = now
        var buffered = 0L
        repeat(20) {
            // 57 s of real play on B.
            clock.onPlaying(true, now)
            repeat(114) { now += 500; buffered += 500; if (stall.tick(false, clock.ms(now), buffered, now)) return now - start }
            clock.onPlaying(false, now)
            // 3 s rebuffer, buffer grows.
            repeat(6) { now += 500; buffered += 400; if (stall.tick(true, clock.ms(now), buffered, now)) return now - start }
        }
        return null
    }

    @Test fun aRowStartedDuringAStallInheritsTheOldStallClock() {
        val fixed = runRowB(resetOnPlay = true)
        val shipped = runRowB(resetOnPlay = false)
        println("[measure] row B, 3 s rebuffer per minute: with reset on play() switched at ${fixed}; as shipped switched at ${shipped} ms after B started")
        assertEquals("control: a fresh clock never switches", null, fixed)
        assertEquals("a working row is cut by buffering carried from the previous row", null, shipped)
    }

    // ---- NetMirror: unchangedTarget keeps the old unchangedNetmirrorRetry answers ----

    private val codecs = CodecSupport { _, _ -> true }
    private fun parse(row: String) = Api.json.decodeFromString(StreamsResponse.serializer(),
        """{"success":true,"count":1,"streams":[$row]}""").streams.single()

    @Test fun unchangedTargetCoversTheNetmirrorCases() {
        val nm = Ranking.toSource(parse("""{"url":"https://vm.example/ts-proxy?url=a","provider":"NetMirror","container":"mp4",
            "directUrl":"https://bcdn.example/a.mp4","directHeaders":{"Referer":"https://r/"},"route":{"web":"proxy","apk":"direct"}}"""), 0, codecs)!!
        val playing = DirectRoute.forPlay(nm)
        assertEquals(FailPolicy.unchangedNetmirrorRetry(playing, nm), FailPolicy.unchangedTarget(playing, nm))
        val old = Ranking.toSource(RawStream(url = "https://fixture/nm.m3u8", provider = "NetMirror", languages = listOf("Telugu")), 0, codecs)!!
        for (fresh in listOf(old.copy(), old.copy(url = "https://fixture/renewed.m3u8"), old.copy(segmentToken = "t2"), old.copy(headers = mapOf("Referer" to "x"))))
            assertEquals("$fresh", FailPolicy.unchangedNetmirrorRetry(old, fresh), FailPolicy.unchangedTarget(old, fresh))
        // Direct both times, same direct url: old rule compared proxy-vs-direct (false); new compares proxy-vs-proxy.
        println("[measure] direct->direct same target: old=${FailPolicy.unchangedNetmirrorRetry(playing, playing)} new=${FailPolicy.unchangedTarget(playing, playing)}")
        assertTrue(FailPolicy.unchangedTarget(playing, playing))
    }
}
