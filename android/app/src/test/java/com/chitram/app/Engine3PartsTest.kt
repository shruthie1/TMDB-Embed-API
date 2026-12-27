package com.chitram.app

import com.chitram.app.engine.Capabilities
import com.chitram.app.engine.EngineResult
import com.chitram.app.engine.PageScript
import com.chitram.app.engine.RelayHosts
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Engine 3 section 2 parts the shared file cannot time or reach: hedge timer, cool-down cap, relay origins, script depth. */
class Engine3PartsTest {
    private val rows = EngineResult.Rows(emptyList())

    @Test fun hedgeStartsTheRestWhenTheTimerFires() = runBlocking {
        val fire = CompletableDeferred<Unit>()
        val slow = CompletableDeferred<EngineResult>()
        val started = mutableListOf<Int>()
        val out = Capabilities.runSources("hedge", 3, 5000, { i ->
            started += i
            when (i) { 0 -> { fire.complete(Unit); slow.await() } else -> EngineResult.NotListed("x$i").also { if (i == 2) slow.complete(rows) } }
        }, wait = { fire.await() })
        assertEquals(listOf(0, 1, 2), started)
        assertEquals(rows, out[0])
    }

    @Test fun hedgeFirstWithRowsAsksNoOther() = runBlocking {
        val started = mutableListOf<Int>()
        val out = Capabilities.runSources("hedge", 3, 5000, { i -> started += i; rows }, wait = { CompletableDeferred<Unit>().await() })
        assertEquals(listOf(0), started)
        assertEquals(listOf(rows, null, null), out.toList())
    }

    @Test fun inTurnStopsOnAProviderThrottle() = runBlocking {
        val started = mutableListOf<Int>()
        Capabilities.runSources("inTurn", 3, 0, { i -> started += i; EngineResult.Failed(429, true, 60_000, "t") })
        assertEquals(listOf(0), started)
    }

    @Test fun coolDownIsCappedAndKeepsAtMost32Origins() {
        val st = Capabilities.State("x")
        Capabilities.coolDownSet(st, listOf("https://a.example"), 120, 30, 0)
        assertEquals(30L, Capabilities.coolDownLeft(st, "https://a.example", 0))
        assertNull(Capabilities.coolDownLeft(st, "https://a.example", 30_000))
        for (i in 0 until 40) Capabilities.coolDownSet(st, listOf("https://h$i.example"), 60, 86_400, 0)
        assertEquals(32, st.coolDown.size)
    }

    @Test fun relayOriginsArePublicHttpsOnly() {
        for (bad in listOf("http://r.example", "https://r.example:8443", "https://u@r.example", "https://10.0.0.7", "https://localhost", "https://box.local"))
            assertNull(bad, RelayHosts.publicOrigin(bad))
        assertEquals("https://r.example", RelayHosts.publicOrigin("https://R.example/"))
    }

    @Test fun scriptDeeperThan64IsRefused() {
        val ok = "window.D = " + "{\"a\":".repeat(64) + "1" + "}".repeat(64) + ";"
        assertTrue(PageScript.values(ok, mapOf("d" to "D")).containsKey("d"))
        val deep = "window.D = " + "{\"a\":".repeat(65) + "1" + "}".repeat(65) + ";"
        var refused = false
        try { PageScript.values(deep, mapOf("d" to "D")) } catch (e: PageScript.TooDeep) { refused = true }
        assertTrue(refused)
    }
}
