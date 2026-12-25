package com.chitram.app

import com.chitram.app.player.FrameTimes
import org.junit.Assert.*
import org.junit.Test

class FrameTimesTest {
    /** Vikram 743563, CastleTV 720p, 2026-12-25: 120 frame times in display order, microseconds. */
    private val vikram = longArrayOf(
        0L, 83333L, 125000L, 125000L, 208333L, 250000L, 250000L, 333333L, 375000L, 375011L, 458333L, 500000L,
        500000L, 583333L, 625000L, 625000L, 708333L, 750000L, 750000L, 833333L, 875000L, 875000L, 958333L, 1000000L,
        1000000L, 1083333L, 1125000L, 1125000L, 1208333L, 1250000L, 1250000L, 1333333L, 1375000L, 1375011L, 1458333L, 1500000L,
        1500000L, 1583333L, 1625000L, 1625000L, 1708333L, 1750000L, 1750000L, 1833333L, 1875000L, 1875000L, 1958333L, 2000000L,
        2000000L, 2083333L, 2125000L, 2125000L, 2208333L, 2250000L, 2250000L, 2333333L, 2375000L, 2375000L, 2458333L, 2500000L,
        2500000L, 2583333L, 2625000L, 2625011L, 2708333L, 2750000L, 2750000L, 2833333L, 2875000L, 2875000L, 2958333L, 3000000L,
        3000000L, 3083333L, 3125000L, 3125000L, 3208333L, 3250000L, 3250000L, 3333333L, 3375000L, 3375000L, 3458333L, 3500000L,
        3500000L, 3583333L, 3625000L, 3625000L, 3708333L, 3750000L, 3750000L, 3833333L, 3875000L, 3875000L, 3958333L, 4000000L,
        4000000L, 4083333L, 4125000L, 4125000L, 4208333L, 4250000L, 4250000L, 4333333L, 4375000L, 4375000L, 4458333L, 4500000L,
        4500000L, 4583333L, 4625000L, 4625000L, 4708333L, 4750000L, 4750000L, 4833333L, 4875000L, 4875000L, 4958333L, 5000000L)

    private fun run(raw: LongArray, t: FrameTimes = FrameTimes()) = raw.map { r -> t.peek(r).also { t.commit(r) } }

    @Test fun repeatedTimesFillTheEmptySlot() {
        assertTrue("the fixture has the fault", vikram.toList().zipWithNext { a, b -> b - a }.count { it < 2_000 } > 30)
        val gaps = run(vikram).drop(20).zipWithNext { a, b -> b - a }
        assertTrue("every gap is one frame: $gaps", gaps.all { it in 37_000L..46_500L })
    }
    @Test fun goodFilesAreUntouched() {
        for (step in listOf(41_667L, 41_708L, 40_000L, 33_367L, 16_683L)) {
            val good = LongArray(300) { it * step }
            assertEquals(good.toList(), run(good))
        }
    }
    @Test fun askingAgainForTheSameFrameGivesTheSameTime() {
        val t = FrameTimes()
        for (r in vikram) { val a = t.peek(r); repeat(4) { assertEquals(a, t.peek(r)) }; t.commit(r) }
    }
    @Test fun aSeekStartsAgain() {
        val t = FrameTimes()
        run(vikram, t)
        assertEquals(1_000L, t.peek(1_000L)); t.commit(1_000L) // back
        assertEquals(90_000_000L, t.peek(90_000_000L)); t.commit(90_000_000L) // forward
        assertEquals("no step known yet", 90_000_000L, t.peek(90_000_000L))
    }
    @Test fun neverGoesBackwards() {
        // Repeats with no empty slot after them, and three frames on one time.
        val odd = LongArray(200) { (it - it / 7) * 41_667L } + LongArray(60) { 9_000_000L + (it / 3) * 125_000L }
        run(odd).zipWithNext { a, b -> assertTrue("$a then $b", b >= a - 2_000) }
    }
    @Test fun bothDevicesUseTheRepair() {
        val src = java.io.File("src/main/java/com/chitram/app/player/PlayerVm.kt").readText()
        assertTrue(src.contains("ChitramRenderersFactory(app, tv = Device.isTv(app))"))
        assertTrue(src.contains("frameTimes.peek(bufferPresentationTimeUs)"))
    }
}
