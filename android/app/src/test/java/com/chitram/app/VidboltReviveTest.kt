package com.chitram.app

import com.chitram.app.data.CodecSupport
import com.chitram.app.resolve.MultiMoviesResolver
import com.chitram.app.resolve.OnDeviceResolver
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.util.Collections

/**
 * VidBolt revive (2026-12-19, docs/diagnostics/2026-12-19-vidbolt-revive.md), the
 * device twin of test/vidboltRevive.test.js. O.M 1384528 live: the plain resolve
 * (server atlas) lists `kind:"mp4"` files with `stream.noReferrer:true`; that CDN
 * answers 206 ftyp with no Referer and 429 with one. Server vega lists media
 * playlists (no variants) whose segments play. The resolver kept only `hls` and
 * dropped playlists with no variants, so only the dead multi-audio master stayed.
 */
class VidboltReviveTest {
    private val server = MockWebServer()
    private val base = server.url("").toString().trimEnd('/')
    private val seen: MutableList<RecordedRequest> = Collections.synchronizedList(mutableListOf())
    private val codecs = CodecSupport { _, _ -> null }

    @Before fun fresh() = MultiMoviesResolver.resetServerState()
    @After fun stop() = server.shutdown()

    private fun serve(fileCode: Int = 206, segmentCode: Int = 200, plainEmpty: Boolean = false) {
        val atlas = """{"stream":{"server":"atlas","noReferrer":true,"sources":[
            {"url":"$base/cms/te1080.mp4?sign=a&t=1","kind":"mp4","quality":"1080p","language":"Telugu"},
            {"url":"$base/cms/hi1080.mp4?sign=c&t=1","kind":"mp4","quality":"1080p","language":"Hindi"},
            {"url":"$base/bt/te480.mp4?sign=b&t=1","kind":"mp4","quality":"480p","language":"Telugu"}]}}"""
        val vega = """{"stream":{"server":"vega","sources":[{"url":"$base/m/te720?f=.m3u8","kind":"hls","quality":"720p","language":"Telugu"}]}}"""
        val media = "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:13\n#EXTINF:4.0,\n/s/seg0.mp4\n#EXTINF:2.0,\n/s/seg1.mp4\n#EXT-X-ENDLIST\n"
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                seen += request
                val path = request.path!!
                return when {
                    path.startsWith("/api/resolve") && "only=vega" in path -> MockResponse().setBody(vega)
                    path.startsWith("/api/resolve") && "only=" in path -> MockResponse().setBody("""{"stream":null}""")
                    path.startsWith("/api/resolve") -> MockResponse().setBody(if (plainEmpty) """{"stream":{"server":"atlas","sources":[]}}""" else atlas)
                    path.endsWith(".mp4?sign=a&t=1") || path.endsWith(".mp4?sign=b&t=1") || path.endsWith(".mp4?sign=c&t=1") ->
                        if (request.getHeader("Referer") != null) MockResponse().setResponseCode(429)
                        else if (fileCode in 200..299) MockResponse().setResponseCode(fileCode).setBody("\u0000\u0000\u0000\u0020ftypisom")
                        else MockResponse().setResponseCode(fileCode)
                    path == "/m/te720?f=.m3u8" -> MockResponse().setBody(media)
                    path == "/s/seg0.mp4" -> if (segmentCode in 200..299) MockResponse().setBody("G".repeat(188)) else MockResponse().setResponseCode(segmentCode)
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }
    }

    private fun resolver() = MultiMoviesResolver(OkHttpClient(), origin = base, segmentCheckMs = 10_000)

    @Test fun mp4FilesArePlayableProgressiveRowsWithNoReferrer() = runBlocking {
        serve()
        val rows = resolver().resolveAll("movie", 1384528, 0, 0)
        val te = rows.firstOrNull { it.url.endsWith("te1080.mp4?sign=a&t=1") }
        assertNotNull("no Telugu 1080p mp4 row: ${rows.map { it.url }}", te)
        te!!
        assertTrue(te.progressive)
        assertFalse(te.segmentRefused)
        assertNull(te.headers["Referer"])
        assertNull(te.headers["Origin"])
        assertNotNull(te.headers["User-Agent"])
        assertEquals(listOf("Telugu"), te.audio.mapNotNull { it.label })
        assertEquals(1080, te.levels.single().height)
        // The 480p twin of the same listing keeps Telugu too.
        val te480 = rows.first { it.url.endsWith("te480.mp4?sign=b&t=1") }
        assertEquals(listOf("Telugu"), te480.audio.mapNotNull { it.label })
        // The row becomes a progressive Source (media3 must not parse it as HLS).
        val src = OnDeviceResolver.toSource(te, codecs)
        assertTrue(src.progressive)
        assertTrue("Telugu" in src.languages)
        // Every file request went out without a Referer.
        assertTrue(seen.filter { ".mp4?sign=" in it.path!! }.all { it.getHeader("Referer") == null })
    }

    @Test fun refusedMp4IsMarkedAndKept() = runBlocking {
        serve(fileCode = 403)
        val rows = resolver().resolveAll("movie", 1384528, 0, 0)
        val te = rows.first { it.url.endsWith("te1080.mp4?sign=a&t=1") }
        assertTrue(te.segmentRefused)
        assertEquals(listOf("Telugu"), te.audio.mapNotNull { it.label })
    }

    @Test fun mediaPlaylistIsOneLevelRowLabelledFromTheSource() = runBlocking {
        serve(plainEmpty = true)
        val rows = resolver().resolveAll("movie", 1384530, 0, 0)
        val r = rows.firstOrNull { it.url.endsWith("/m/te720?f=.m3u8") }
        assertNotNull("media playlist row dropped: ${rows.map { it.url }}", r)
        r!!
        assertFalse(r.progressive)
        assertFalse(r.segmentRefused)
        assertEquals(720, r.levels.single().height)
        assertEquals(listOf("Telugu"), r.audio.mapNotNull { it.label })
        assertEquals("$base/", r.headers["Referer"])
        assertTrue(seen.any { it.path == "/s/seg0.mp4" })
    }

    @Test fun mediaPlaylistWithRefusedSegmentSinksNotDropped() = runBlocking {
        serve(segmentCode = 403, plainEmpty = true)
        val rows = resolver().resolveAll("movie", 1384531, 0, 0)
        val r = rows.first { it.url.endsWith("/m/te720?f=.m3u8") }
        assertTrue(r.segmentRefused)
        assertEquals(listOf("Telugu"), r.audio.mapNotNull { it.label })
    }

    @Test fun mp4QualityTwinsOfTheWinnerKeepTeluguHlsClaimsStillDrop() {
        val te1080 = "https://b.test/cms/te1080.mp4?sign=a"
        val te480 = "https://b.test/bt/te480.mp4?sign=b"
        val media = "https://p.test/m/te720?f=.m3u8"
        val lists = listOf(listOf(media to "Telugu"), listOf(te1080 to "Telugu", te480 to "Telugu"))
        val files = mapOf(MultiMoviesResolver.masterKey(te1080) to "1080p", MultiMoviesResolver.masterKey(te480) to "480p")
        val plan = MultiMoviesResolver.mpdLanguagePlan(lists, emptyMap(), files)
        assertTrue(plan.fallback)
        assertEquals("Telugu", plan.sources[MultiMoviesResolver.masterKey(te480)]!!.language)
        assertEquals("Telugu", plan.sources[MultiMoviesResolver.masterKey(te1080)]!!.language)
        assertTrue(plan.sources[MultiMoviesResolver.masterKey(media)]!!.drop)
        // Two HLS Telugu claims in one answer: last listed wins, as before.
        val h1 = "https://a.test/1.m3u8"; val h2 = "https://a.test/2.m3u8"
        val hls = MultiMoviesResolver.mpdLanguagePlan(listOf(listOf(h1 to "Telugu", h2 to "Telugu")), emptyMap())
        assertTrue(hls.sources[MultiMoviesResolver.masterKey(h1)]!!.drop)
        assertEquals("Telugu", hls.sources[MultiMoviesResolver.masterKey(h2)]!!.language)
    }
}
