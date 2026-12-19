package com.chitram.app

import com.chitram.app.data.Api
import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.player.serviceDownNow
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.TimeUnit

/** LoadingModel SERVICE_DOWN: the /api/health probe and when the card may claim "down". */
class ServiceDownTest {
    private fun api(base: String, timeoutMs: Long = Api.HEALTH_TIMEOUT_MS) =
        Api(OkHttpClient(), base, vmBase = base, eventsKv = MemoryKeyValue(), configRevision = { null }, onConfigBehind = {}, healthTimeoutMs = timeoutMs)

    @Test fun healthIsUpOnlyWhenOkIsTrue() = runBlocking {
        val s = MockWebServer()
        s.enqueue(MockResponse().setBody("""{"ok":true,"uptime":5}"""))
        s.enqueue(MockResponse().setBody("""{"ok":"true"}"""))
        s.enqueue(MockResponse().setBody("""{"ok":false}"""))
        s.enqueue(MockResponse().setResponseCode(503).setBody("""{"ok":true}"""))
        s.enqueue(MockResponse().setBody("<html>"))
        s.start()
        val a = api(s.url("").toString().trimEnd('/'))
        assertEquals(listOf(true, false, false, false, false), (1..5).map { a.health() })
        assertEquals("/api/health", s.takeRequest().path)
        s.shutdown()
    }

    @Test fun healthFailsOnDeadHostAndSlowAnswer() = runBlocking {
        val dead = MockWebServer(); dead.start(); val deadBase = dead.url("").toString().trimEnd('/'); dead.shutdown()
        assertFalse(api(deadBase).health())
        val slow = MockWebServer()
        slow.enqueue(MockResponse().setBody("""{"ok":true}""").setHeadersDelay(2, TimeUnit.SECONDS))
        slow.start()
        val t0 = System.nanoTime()
        assertFalse(api(slow.url("").toString().trimEnd('/'), timeoutMs = 300).health())
        assertTrue((System.nanoTime() - t0) / 1_000_000 < 1_500)
        slow.shutdown()
    }

    @Test fun downOnlyWhenProbeFailedAndDeviceSearchEndedEmpty() {
        assertTrue(serviceDownNow(probeFailed = true, deviceDone = true, deviceRows = 0))
        // Device providers still searching: never claim "down".
        assertFalse(serviceDownNow(probeFailed = true, deviceDone = false, deviceRows = 0))
        // A device row exists: the service being down does not matter to the viewer.
        assertFalse(serviceDownNow(probeFailed = true, deviceDone = true, deviceRows = 2))
        assertFalse(serviceDownNow(probeFailed = false, deviceDone = true, deviceRows = 0))
    }
}
