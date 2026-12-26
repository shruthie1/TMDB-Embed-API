package com.chitram.app

import com.chitram.app.resolve.VidriftResolver
import kotlinx.coroutines.runBlocking
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * Page subtitle lists (server twin test/vidriftPageSubtitles.test.js).
 * Audit 2026-12-23: the Vidrift page's `subtitleTracks` (RRR 69, Telugu as
 * code x28 with lang "") and embedMeta.bigbangSubtitles never reached a row.
 * (The Insertunit `cc` tests went with Insertunit, deleted 2026-12-26.)
 */
class PageSubtitlesApkTest {
    private val a = MockWebServer()
    private val baseA = a.url("").toString().trimEnd('/')
    private val client = OkHttpClient.Builder().addInterceptor { chain ->
        val req = chain.request()
        if (req.url.host != "hazel9.grey58.top") return@addInterceptor chain.proceed(req)
        val mock = baseA.toHttpUrl()
        chain.proceed(req.newBuilder().url(req.url.newBuilder().scheme("http").host(mock.host).port(mock.port).build()).build())
    }.build()
    @Before fun reset() = VidriftResolver.resetHeal()
    @After fun stop() = a.shutdown()

    private val bbPage = Fixtures.read("vidrift/rrr-bigbang-page.html")
    private val bbMaster = Fixtures.read("vidrift/master-bigbang-rrr.m3u8")
    private val tracks = Fixtures.read("vidrift/rrr-subtitle-tracks.html")
    private val page = bbPage.replace("</body>", tracks.substringAfter("<body>").substringBefore("</body>") + "</body>")

    private fun serve(body: String) {
        a.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path!!
                if (path.startsWith("/embed/")) return MockResponse().setBody(body)
                if (path.startsWith("/p/00d01bb3c0001176/index.m3u8")) return MockResponse().setBody(bbMaster)
                return MockResponse().setResponseCode(404)
            }
        }
    }

    @Test fun parseSubtitleTracksReadsThePageList() {
        val list = VidriftResolver.parseSubtitleTracks(page)
        assertEquals(69, list.size)
        assertTrue(VidriftResolver.parseSubtitleTracks("<html>none</html>").isEmpty())
    }

    @Test fun vidriftRowCarriesPageAndBigbangSubtitles() = runBlocking {
        serve(page)
        val r = VidriftResolver(client, listOf(baseA)).resolveAll("movie", 579974, 0, 0).single()
        val urls = r.subtitles.map { it.url }
        assertEquals(urls.toSet().size, urls.size)
        // 69 page tracks + 2 BigBang VTTs (the master's HLS subtitle tracks are playlists).
        assertEquals(71, r.subtitles.size)
        val te = r.subtitles.firstOrNull { it.url.endsWith("/api/subtitles/movie/579974/x28") }
        assertNotNull(te)
        assertEquals("$baseA/api/subtitles/movie/579974/x28", te!!.url)
        assertEquals("Telugu", te.lang)
        assertEquals("English", r.subtitles.single { it.url.endsWith("/en-2") }.lang)
        assertEquals("Hindi", r.subtitles.single { it.url.contains("subtitles_hi_") }.lang)
    }

    @Test fun aPageTrackRepeatedInBigbangAppearsOnce() = runBlocking {
        serve(page.replace("\"bigbangSubtitles\":[", "\"bigbangSubtitles\":[{\"code\":\"bb-te\",\"lang\":\"te\",\"label\":\"Telugu · BigBang\",\"url\":\"/api/subtitles/movie/579974/x28\"},"))
        val r = VidriftResolver(client, listOf(baseA)).resolveAll("movie", 579974, 0, 0).single()
        assertEquals(1, r.subtitles.count { it.url.endsWith("/x28") })
    }
}
