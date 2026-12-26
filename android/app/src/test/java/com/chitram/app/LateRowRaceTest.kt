package com.chitram.app

import com.chitram.app.data.Source
import com.chitram.app.player.RowRace
import com.chitram.app.player.RowRace.Verdict
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors

/**
 * Phone 1.2.108, 656908 (FINDINGS.md F2, 2026-12-26). Play at 0. Atlantic Telugu
 * (bcdnt mp4) started at +2.8 s and never connected; every Telugu row of the first
 * list was on bcdnt, so no hedge ran ("one-row"). NetMirror Telugu was ready at
 * +4.04 s and waited until Atlantic was cut at +11.0 s; its first frame came 1.78 s
 * after its play: 12.79 s. A late row of the head's language on another host now
 * starts while the head shows no sign of life, from today's HEDGE_START_MS.
 */
class LateRowRaceTest {
    private val mainExec = Executors.newSingleThreadExecutor { Thread(it, "fake-main") }
    private val main = mainExec.asCoroutineDispatcher()
    @After fun stop() { main.close() }

    private fun vmRow(id: String, provider: String, host: String, langs: List<String> = listOf("Telugu"), mp4: Boolean = false) =
        Source(id, provider, provider, "https://vm/m3u8-proxy?url=https%3A%2F%2F$host%2Fm", mp4, "1080p", emptyList(), langs, false, false,
            emptyList(), null, null, false, directUrl = "https://$host/m")

    private val atlantic = vmRow("atl-1080", "atlantic", "bcdnt.hakunaymatata.com", mp4 = true)
    private val atlantic480 = vmRow("atl-480", "atlantic", "bcdnt.hakunaymatata.com", mp4 = true)
    private val mmTelugu = vmRow("mm-0", "multimovies", "bcdnt.hakunaymatata.com", mp4 = true)
    private val netmirror = Source("netmirror-0", "netmirror", "NetMirror", "https://net.example/hls/m.m3u8", false, "1080p", emptyList(),
        listOf("Hindi", "Kannada", "Tamil", "Telugu"), true, false, emptyList(), null, null, false, onDevice = "netmirror")

    private val PLAY_HEAD_MS = 2_800L
    private val NETMIRROR_READY_MS = 4_040L
    private val NETMIRROR_FRAME_MS = 1_780L

    @Test fun `phone timings the late NetMirror Telugu row starts at head plus HEDGE_START_MS and frames near 6 s`() {
        val first = listOf(atlantic, atlantic480, mmTelugu)
        // Today: no hedge at the start (every Telugu row is on the head's host).
        assertEquals("one-row", RowRace.hedgeRows(first, atlantic, "Telugu", picked = false).why)

        val late = first + netmirror
        val plan = RowRace.latePlan(late, atlantic, "Telugu", picked = false, headAlive = false)
        assertEquals("netmirror-0", plan.direct?.id)
        assertEquals("NetMirror gets no probe: it plays as normal", emptyList<Source>(), plan.probe)
        val startsAt = RowRace.lateDueAt(PLAY_HEAD_MS, NETMIRROR_READY_MS)
        assertEquals(PLAY_HEAD_MS + RowRace.HEDGE_START_MS, startsAt)
        val frame = startsAt + NETMIRROR_FRAME_MS
        assertTrue("first frame at ${frame} ms, was 12,791 ms", frame in 5_500L..6_500L)
    }

    @Test fun `a row that joins after the hedge delay starts at once`() {
        assertEquals(9_000L, RowRace.lateDueAt(PLAY_HEAD_MS, 9_000L))
    }

    @Test fun `a slow but living head is never left for a late row`() {
        val plan = RowRace.latePlan(listOf(atlantic, netmirror), atlantic, "Telugu", picked = false, headAlive = true)
        assertNull(plan.direct)
        assertTrue(plan.probe.isEmpty())
        assertEquals("head-alive", plan.why)
    }

    @Test fun `a row the viewer picked by hand is never left`() {
        val plan = RowRace.latePlan(listOf(atlantic, netmirror), atlantic, "Telugu", picked = true, headAlive = false)
        assertNull(plan.direct)
        assertEquals("viewer-pick", plan.why)
    }

    @Test fun `only the head's language Telugu before any other`() {
        val hindi = vmRow("hin", "vidrift", "vidrift.example", langs = listOf("Hindi"))
        val nmHindi = netmirror.copy(id = "netmirror-1", languages = listOf("Hindi"))
        val plan = RowRace.latePlan(listOf(atlantic, hindi, nmHindi), atlantic, "Telugu", picked = false, headAlive = false)
        assertNull(plan.direct)
        assertTrue(plan.probe.isEmpty())
    }

    @Test fun `a probeable late row on another host is raced with the head's limits never a row on the head's host`() {
        val castle = vmRow("castle", "castletv", "castle.example")
        val hub = vmRow("hub", "hubcloud", "hub.example")
        val vid = vmRow("vid", "vidrock", "vid.example")
        val plan = RowRace.latePlan(listOf(atlantic, atlantic480, mmTelugu, castle, hub, vid), atlantic, "Telugu", picked = false, headAlive = false)
        assertNull(plan.direct)
        assertEquals(listOf("castle", "hub"), plan.probe.map { it.id })
        assertEquals(RowRace.RACE_ROWS - 1, plan.probe.size)
        // HostHold holds checks to the head's host: no late probe ever goes there.
        assertTrue(plan.probe.none { RowRace.rowHost(it) == RowRace.rowHost(atlantic) })
    }

    @Test fun `NetMirror below a probeable row is never probed`() {
        val castle = vmRow("castle", "castletv", "castle.example")
        val plan = RowRace.latePlan(listOf(atlantic, castle, netmirror), atlantic, "Telugu", picked = false, headAlive = false)
        assertNull(plan.direct)
        assertEquals(listOf("castle"), plan.probe.map { it.id })
    }

    @Test fun `rows already raced or failed this play are not raced again`() {
        val castle = vmRow("castle", "castletv", "castle.example")
        val plan = RowRace.latePlan(listOf(atlantic, castle, netmirror), atlantic, "Telugu", picked = false, headAlive = false,
            dead = setOf("netmirror-0"), seen = setOf("castle"))
        assertNull(plan.direct)
        assertTrue(plan.probe.isEmpty())
    }

    /** A late hedge counts its delays from the head's start, not from the join (scaled: start 100, switch 300, max 1000). */
    @Test fun `a late hedge probes at once past the start delay and switches at head plus the switch delay`() = runBlocking(main) {
        val headStart = System.currentTimeMillis() - 200
        val switched = CopyOnWriteArrayList<Long>()
        val probedAt = CopyOnWriteArrayList<Long>()
        val castle = vmRow("castle", "castletv", "castle.example")
        RowRace.Hedge(this, atlantic, listOf(castle), null, movie = true, strict = false,
            startMs = 100, switchMs = 300, maxMs = 1_000, graceMs = 50, startedAt = headStart,
            probe = { probedAt += System.currentTimeMillis() - headStart; RowRace.Result(Verdict.PROVEN) },
            onSwitch = { switched += System.currentTimeMillis() - headStart }, onEnd = {})
        delay(600)
        assertTrue("probe at ${probedAt.single()} ms after the head", probedAt.single() in 190L..260L)
        assertTrue("switch at ${switched.single()} ms after the head", switched.single() in 290L..400L)
    }

    @Test fun `PlayerVm runs the late plan on every join and when the start has no hedge`() {
        val vm = SourceText.read("java/com/chitram/app/player/PlayerVm.kt")
        for (fn in listOf("private suspend fun joinVm(", "private suspend fun joinLate(", "private fun followFull(")) {
            val body = vm.substringAfter(fn).substringBefore("\n    private ").substringBefore("\n    /**")
            assertTrue("$fn calls lateHedge", body.contains("lateHedge(r"))
        }
        val checked = vm.substringAfter("private fun playChecked(").substringBefore("\n    /**")
        assertTrue("one-row start schedules the late plan", checked.contains("lateHedge(r"))
        val late = vm.substringAfter("private fun lateGo(").substringBefore("\n    /**")
        assertTrue("re-checks life at the due time", late.contains("headAlive()"))
        assertTrue("one move per title", late.contains("hedgeSwitched = true"))
    }
}
