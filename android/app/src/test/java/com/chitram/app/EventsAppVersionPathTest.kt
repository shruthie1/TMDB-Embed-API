package com.chitram.app

import com.chitram.app.data.Api
import com.chitram.app.data.DeviceEvents
import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.data.PlaybackReport
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** docs/api/events.md: optional `appVersion` (every event) and `resolvePath` (play). */
class EventsAppVersionPathTest {
    private val t = 1_766_131_200_000L
    private fun report(path: String?) = PlaybackReport(
        type = "movie", tmdbId = 579974, provider = "MultiMovies", ok = true,
        mediaUrl = "https://cdn.example.net/hls/abc/index.m3u8", resolvePath = path,
    )
    private fun s(o: JsonObject, k: String) = o[k]?.jsonPrimitive?.contentOrNull

    @Test fun playCarriesResolvePath() {
        assertEquals("device", s(DeviceEvents.play(report("device"), "abcdef0123456789", t), "resolvePath"))
        assertEquals("server", s(DeviceEvents.play(report("server"), "abcdef0123456789", t), "resolvePath"))
        assertNull(DeviceEvents.play(report(null), "abcdef0123456789", t)["resolvePath"])
        assertNull(DeviceEvents.play(report("cloud"), "abcdef0123456789", t)["resolvePath"])
    }

    @Test fun stampAddsAppVersionOnce() {
        val e = DeviceEvents.provider("netmirror", "ok", 10, 1, null, "movie", 1, "abcdef0123456789", t)
        assertEquals("1.2.79", s(DeviceEvents.stamp(e, "1.2.79"), "appVersion"))
        assertEquals("kept from when it was queued", "1.2.70", s(DeviceEvents.stamp(DeviceEvents.stamp(e, "1.2.70"), "1.2.79"), "appVersion"))
        assertEquals(e, DeviceEvents.stamp(e, null))
        assertEquals(e, DeviceEvents.stamp(e, " "))
        assertEquals("cut to 24", 24, s(DeviceEvents.stamp(e, "x".repeat(40)), "appVersion")!!.length)
    }

    @Test fun apiQueuesEveryEventWithTheBuildVersion() {
        val server = MockWebServer(); server.start(); val base = server.url("").toString().trimEnd('/'); server.shutdown()
        val api = Api(OkHttpClient(), base, vmBase = base, eventsKv = MemoryKeyValue(), configRevision = { null }, onConfigBehind = {})
        api.reportPlayback(report("device"))
        val deadline = System.currentTimeMillis() + 3_000
        while (api.events.size() < 1 && System.currentTimeMillis() < deadline) Thread.sleep(20)
        val e = api.events.peek(1).single()
        assertEquals(BuildConfig.VERSION_NAME, s(e, "appVersion"))
        assertEquals("device", s(e, "resolvePath"))
    }
}
