package com.chitram.app

import com.chitram.app.data.DeviceEvents
import com.chitram.app.resolve.DropBook
import com.chitram.app.resolve.MultiMoviesResolver
import com.chitram.app.resolve.ShowsstResolver
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * Selfheal F (2026-12-19): the APK reports what the upstream listed and what
 * it kept, with a reason per drop, so the admin page shows the device's account
 * beside the server's (lib/selfheal/dropAccount.js). VidBolt 1384528 listed 12
 * MP4 + vega HLS; the parser kept one row and the provider read as dead.
 */
class SelfhealDropAccountApkTest {
    private val server = MockWebServer()
    private val base = server.url("").toString().trimEnd('/')

    @Before fun fresh() { MultiMoviesResolver.resetServerState(); DropBook.clear() }
    @After fun stop() = server.shutdown()

    private fun dispatch(f: (String) -> MockResponse) {
        server.dispatcher = object : Dispatcher() { override fun dispatch(request: RecordedRequest) = f(request.path!!) }
    }

    @Test fun multimoviesCountsUnsupportedKindsAndUnreadableMasters() = runBlocking {
        val list = listOf(
            """{"url":"$base/a.mpd","kind":"dash"}""", """{"url":"$base/b.mkv","kind":"mkv"}""",
            """{"url":"$base/dead.m3u8","kind":"hls","language":"Hindi"}""",
            """{"url":"$base/ok.m3u8","kind":"hls","language":"Telugu"}""",
        ).joinToString(",")
        dispatch { p ->
            when {
                p.startsWith("/api/resolve") -> MockResponse().setBody("""{"stream":{"server":"x","sources":[$list]}}""")
                p == "/ok.m3u8" -> MockResponse().setBody("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=1280x720\nv.m3u8\n")
                else -> MockResponse().setResponseCode(404)
            }
        }
        val rows = MultiMoviesResolver(OkHttpClient(), origin = base).resolveAll("movie", 1384528, 0, 0)
        assertEquals(1, rows.size)
        val d = DropBook.take("multimovies")!!
        assertEquals(4, d.found)
        assertEquals(1, d.kept)
        assertEquals(mapOf("unsupported-kind" to 2, "master-unreadable" to 1), d.reasons)
        assertNull("taken once", DropBook.take("multimovies"))
    }

    @Test fun showsstAsksS3AndS2WithVhAndCountsHevc() = runBlocking {
        dispatch { p ->
            when {
                p.endsWith("&sources=s3&vh=1") -> MockResponse().setBody(
                    """{"source":{"label":"Ruby","url":"$base/f.mp4","qualities":[{"url":"$base/h.mp4","quality":"2160p","codec":"hevc"},{"url":"$base/f.mp4","quality":"1080p"}]}}""")
                p.startsWith("/movie") -> MockResponse().setBody("""{"source":null}""")
                else -> MockResponse().setBody("....ftyp")
            }
        }
        val rows = ShowsstResolver(OkHttpClient(), listOf(ShowsstResolver.Mirror(base, base))).resolveAll("movie", 27205, 0, 0)
        assertEquals("showsst · Ruby", rows.single().resolved.label)
        val asked = server.requestCount.let { (0 until it).map { server.takeRequest().path!! } }.filter { it.startsWith("/movie") }
        // s4 alone first; the others are asked together (2026-12-23), so their order is free.
        assertEquals("/movie?id=27205&mode=json&sources=s4", asked.first())
        assertTrue("$asked", "/movie?id=27205&mode=json&sources=s3&vh=1" in asked)
        assertTrue("$asked", asked.none { it.endsWith("sources=s3") || it.endsWith("sources=s2") })
        val d = DropBook.take("showsst")!!
        assertEquals(2, d.found)
        assertEquals(1, d.kept)
        assertEquals(mapOf("hevc" to 1), d.reasons)
    }

    @Test fun providerEventCarriesDrops() {
        val e: JsonObject = DeviceEvents.provider("multimovies", "empty", 900, 0, null, "movie", 1384528L, "abcdefgh1234", 1L,
            drops = DropBook.Account(found = 13, kept = 0, usable = 0, reasons = mapOf("unsupported-kind" to 12, "no-variants" to 1)))
        val d = e["drops"]!!.jsonObject
        assertEquals(13, d["found"]!!.jsonPrimitive.int)
        assertEquals(0, d["kept"]!!.jsonPrimitive.int)
        assertEquals(12, d["reasons"]!!.jsonObject["unsupported-kind"]!!.jsonPrimitive.int)
        assertTrue("no drops key without an account", DeviceEvents.provider("multimovies", "ok", 1, 1, null, "movie", 1L, "abcdefgh1235", 1L)["drops"] == null)
    }
}
