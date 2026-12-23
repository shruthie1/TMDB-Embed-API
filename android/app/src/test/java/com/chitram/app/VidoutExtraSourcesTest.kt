package com.chitram.app

import com.chitram.app.resolve.Hls
import com.chitram.app.resolve.StepException
import com.chitram.app.resolve.VidoutResolver
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.util.Collections

/**
 * Twin of test/vidoutExtraSources.test.js. Live 2026-12-23: Game of Thrones
 * (tv 1399) S1E2 is "" in hls/tv/1399/S1.json but orion/tv/1399/S1.json has a
 * gzip.rousav.tech master with eng/hin/kan/tam/tel audio. Its playlists answer
 * 403 to any Referer or a foreign Origin, so the row carries only a User-Agent.
 */
class VidoutExtraSourcesTest {
    private val s = MockWebServer().apply { start() }
    private val base = s.url("").toString().trimEnd('/')
    private val client = OkHttpClient()
    private val orion = Fixtures.read("vidout/orion-got-s1e2-master.m3u8")
    private val pushpa = Fixtures.read("vidout/pushpa2-master.txt")
    private val paths: MutableList<String> = Collections.synchronizedList(mutableListOf())

    @After fun tearDown() = s.shutdown()

    /** catalogue: path -> (code, body). Masters under /orionhost/ refuse a Referer or Origin. */
    private fun serve(catalogue: Map<String, Pair<Int, String>>) {
        s.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val p = request.path!!
                paths.add(p)
                catalogue[p]?.let { (code, body) -> return MockResponse().setResponseCode(code).setBody(body) }
                if (p.startsWith("/orionhost/")) {
                    if (request.getHeader("Referer") != null || request.getHeader("Origin") != null) return MockResponse().setResponseCode(403)
                    if (p.contains("dead")) return MockResponse().setResponseCode(403)
                    return MockResponse().setBody(orion)
                }
                if (p.startsWith("/hls3/")) return MockResponse().setBody(pushpa)
                return MockResponse().setResponseCode(404)
            }
        }
    }

    private fun v() = VidoutResolver(client, catalogue = "$base/hls")
    private fun reads() = paths.filter { !it.startsWith("/orionhost/") && !it.startsWith("/hls3/") }.map { it.split('/')[1] }

    @Test fun hlsHitNeverReadsExtras() = runBlocking {
        serve(mapOf("/hls/movie/857598" to (200 to "$base/hls3/p/master.txt\n")))
        assertEquals(1, v().resolveAll("movie", 857598, 0, 0).size)
        assertEquals(listOf("hls"), reads())
    }

    @Test fun gotS1e2EmptyInHlsComesFromOrionWithTeluguAndNoReferer() = runBlocking {
        serve(mapOf(
            "/hls/tv/1399/S1.json" to (200 to "{\"1\":\"x\",\"2\":\"\"}"),
            "/orion/tv/1399/S1.json" to (200 to "{\"2\":\"$base/orionhost/got/index.m3u8\"}"),
        ))
        val rows = v().resolveAll("tv", 1399, 1, 2)
        assertEquals(1, rows.size)
        val langs = Hls.languages(rows[0].audio)
        assertTrue(langs.toString(), langs.contains("Telugu"))
        assertEquals(setOf("English", "Hindi", "Kannada", "Tamil", "Telugu"), langs.toSet())
        assertNull(rows[0].headers["Referer"])
        assertNull(rows[0].headers["Origin"])
        assertTrue(rows[0].url.endsWith("/orionhost/got/index.m3u8"))
    }

    @Test fun deadOrionFallsThroughToBigbang() = runBlocking {
        serve(mapOf(
            "/orion/movie/7" to (200 to "$base/orionhost/dead/index.m3u8\n"),
            "/bigbang/movie/7" to (200 to "$base/orionhost/bb/index.m3u8?cdn=s4\n"),
        ))
        val rows = v().resolveAll("movie", 7, 0, 0)
        assertEquals(1, rows.size)
        assertTrue(rows[0].url.contains("/orionhost/bb/"))
    }

    @Test fun nothingAnywhereIsNoRows() = runBlocking {
        serve(emptyMap())
        assertEquals(0, v().resolveAll("movie", 1, 0, 0).size)
    }

    @Test fun failedExtraReadWithNoRowIsAnOutage() = runBlocking {
        serve(mapOf("/orion/movie/1" to (503 to "")))
        try { v().resolveAll("movie", 1, 0, 0); fail("no throw") } catch (_: StepException) {}
        serve(mapOf("/orion/movie/2" to (200 to "$base/orionhost/dead/index.m3u8\n")))
        try { v().resolveAll("movie", 2, 0, 0); fail("no throw") } catch (_: StepException) {}
    }

    @Test fun apiKeyAndMp4LinksAreSkippedUnfetched() = runBlocking {
        serve(mapOf(
            "/orion/movie/3" to (200 to "$base/orionhost/k/index.m3u8?api_key=x\n"),
            "/kisskh/movie/3" to (200 to "$base/rumble/a.mp4\n"),
        ))
        assertEquals(0, v().resolveAll("movie", 3, 0, 0).size)
        assertTrue(paths.toString(), paths.none { it.startsWith("/orionhost/") || it.startsWith("/rumble/") })
    }

    @Test fun everyExtraLinkUnplayableIsDroppedAllNotNotListed() = runBlocking {
        com.chitram.app.resolve.DropBook.clear()
        serve(mapOf(
            "/orion/tv/1399/S1.json" to (200 to "{\"2\":\"$base/orionhost/k/index.m3u8?api_key=x\"}"),
            "/bigbang/tv/1399/S1.json" to (200 to "{\"2\":\"https://x.example/e/abc123\"}"),
            "/kisskh/tv/1399/S1.json" to (200 to "{\"2\":\"$base/rumble/a.mp4\"}"),
        ))
        assertEquals(0, v().resolveAll("tv", 1399, 1, 2).size)
        val a = com.chitram.app.resolve.DropBook.take("vidout")!!
        assertEquals(3, a.found)
        assertEquals(0, a.usable)
        assertEquals(mapOf("policy" to 1, "shape" to 1, "unsupported-kind" to 1), a.reasons)
    }

    @Test fun noValueAnywhereLeavesNoDropAccount() = runBlocking {
        com.chitram.app.resolve.DropBook.clear()
        serve(emptyMap())
        assertEquals(0, v().resolveAll("movie", 9, 0, 0).size)
        assertEquals(0, com.chitram.app.resolve.DropBook.take("vidout")?.found ?: 0)
    }

    @Test fun hlsCatalogue5xxStillThrowsWithoutExtras() = runBlocking {
        serve(mapOf("/hls/movie/4" to (502 to ""), "/orion/movie/4" to (200 to "$base/orionhost/got/index.m3u8\n")))
        try { v().resolveAll("movie", 4, 0, 0); fail("no throw") } catch (_: StepException) {}
        assertEquals(listOf("hls"), reads())
    }

    @Test fun extraLinkAcceptsHlsMastersOnly() {
        assertEquals("https://gzip.rousav.tech/tvshows/a/index.m3u8", VidoutResolver.extraLink("https://gzip.rousav.tech/tvshows/a/index.m3u8"))
        assertNull(VidoutResolver.extraLink("https://img.rousav.tech/media/a/index.m3u8?api_key=x"))
        assertNull(VidoutResolver.extraLink("https://hugh.cdn.rumble.cloud/video/a.mp4"))
        assertNull(VidoutResolver.extraLink(""))
    }
}
