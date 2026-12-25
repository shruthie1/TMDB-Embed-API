package com.chitram.app

import com.chitram.app.player.LoadingModel
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Fire TV 1.2.98 (2026-12-25): a new Leo play first showed "VidBolt 1 didn't start.
 * Trying CastleTV." and "3 of 3 tried" from the play before. PlayerScreen draws the loading
 * card once before LaunchedEffect calls start(); leave() cleared the list and the notice
 * but kept attempts, labels, firstListSize and listReady, so loadingView rebuilt the old
 * advance line from them. leave() and every start now clear the loading state.
 */
class StaleLoadingTextTest {
    private fun vm() = listOf(File("src/main/java/com/chitram/app/player/PlayerVm.kt"), File("app/src/main/java/com/chitram/app/player/PlayerVm.kt")).first { it.exists() }.readText()
    private fun body(src: String, head: String) = src.substringAfter(head).substringBefore("\n    }\n")

    /** What leave() left behind in 1.2.98 gives the TV's stale line. */
    @Test fun leftoverStateGivesTheOldLine() {
        val now = 1_000_000L
        val old = LoadingModel.Input(now = now, playAt = now - 12_000, title = "Leo", sources = emptyList(),
            labels = mapOf("mm" to "VidBolt 1", "ct" to "CastleTV", "nm" to "NetMirror"), firstListSize = 3,
            attempts = listOf(LoadingModel.Attempt("nm", now - 11_000), LoadingModel.Attempt("mm", now - 10_000), LoadingModel.Attempt("ct", now - 4_000)),
            checks = emptyList(), framed = false, failed = false)
        val v = LoadingModel.view(old)
        assertEquals("VidBolt 1 didn't start. Trying CastleTV.", v.headline)
        assertTrue(v.detail, v.detail.contains("3 of 3 tried"))
        // Review D: list fields cleared but the old clock and health kept: still a wrong first card.
        val oldClock = old.copy(sources = null, labels = emptyMap(), firstListSize = 0, attempts = emptyList(), playAt = now - 20_000)
        assertEquals(LoadingModel.Copy.FINDING_SLOW, LoadingModel.view(oldClock).headline)
        assertEquals(LoadingModel.Copy.SERVICE_DOWN, LoadingModel.view(oldClock.copy(playAt = now, serviceDown = true)).headline)
        // What leave() now leaves before start(): no list, no attempts, clock from leave, health ok.
        val afterLeave = old.copy(playAt = now, sources = null, labels = emptyMap(), firstListSize = 0, attempts = emptyList(), checks = emptyList(), serviceDown = false, switching = false)
        val v2 = LoadingModel.view(afterLeave)
        assertEquals(LoadingModel.Copy.FINDING, v2.headline)
        assertFalse(v2.detail.contains("tried"))
    }

    @Test fun leaveResetsTheClockAndTheHealthProbe() {
        val leave = body(vm(), "fun leave() {")
        assertTrue("playAt reset", leave.contains("playAt = System.currentTimeMillis()"))
        assertTrue("health probe stopped", leave.contains("healthJob?.cancel()"))
        assertTrue("service-down copy cleared", leave.contains("healthFailed = false"))
    }

    @Test fun leaveAndEveryStartClearTheLoadingState() {
        val src = vm()
        val clear = body(src, "private fun clearLoading() {")
        for (field in listOf("attempts = emptyList()", "checks = emptyList()", "labels = emptyMap()", "firstListSize = 0", "listReady = false", "framed = false", "switching = false")) {
            assertTrue("clearLoading sets $field", clear.contains(field))
        }
        assertTrue("leave() clears it", body(src, "fun leave() {").contains("clearLoading()"))
        assertTrue("start() and the refresh restart clear it through resetStart", body(src, "private fun resetStart() {").contains("clearLoading()"))
        assertFalse("resetStart keeps no second copy of the fields", body(src, "private fun resetStart() {").contains("attempts = emptyList()"))
    }
}
