package com.chitram.app

import com.chitram.app.data.Api
import com.chitram.app.data.HttpException
import kotlinx.coroutines.runBlocking
import okio.buffer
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
import java.nio.file.Files
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

/**
 * Catalog calls are cached for 1 h on disk; Home rows follow the server; streams and errors never are.
 * A local server sends the same headers as the live backend (max-age=0 / no-store).
 */
class HttpCacheTest {
    private val server = MockWebServer()
    private val hits = ConcurrentHashMap<String, AtomicInteger>()
    private lateinit var api: Api

    @Before fun start() {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.requestUrl!!.encodedPath
                hits.getOrPut(path) { AtomicInteger() }.incrementAndGet()
                val (code, cc, body) = when {
                    path.startsWith("/api/streams") -> Triple(200, "public, max-age=600", """{"success":true,"count":0}""")
                    path.startsWith("/api/rows/broken") -> Triple(500, "public, max-age=600", "{}")
                    else -> Triple(200, "public, max-age=0, must-revalidate", """{"status":"empty","titles":[],"episodes":[]}""")
                }
                return MockResponse().setResponseCode(code).setHeader("Cache-Control", cc)
                    .setHeader("Content-Type", "application/json").setBody(body)
            }
        }
        server.start()
        val dir = Files.createTempDirectory("chitram-http").toFile()
        val base = server.url("").toString().trimEnd('/')
        // /api/streams goes to the VM origin (1.2.3): point both at the mock.
        api = Api(Api.buildClient(), base, Api.httpCache(dir), vmBase = base)
    }

    @After fun stop() { server.shutdown() }

    private fun hits(p: String) = hits[p]?.get() ?: 0

    @Test fun clientsSplit() {
        assertNull("player/Coil client must not cache", api.client.cache)
        assertNotNull(api.catalogClient.cache)
        assertEquals(Api.HTTP_CACHE_BYTES, api.catalogClient.cache!!.maxSize())
    }

    @Test fun pathClassification() {
        for (p in listOf("/api/rows/top10", "/api/search?q=a", "/api/title/movie/1/full", "/api/similar/movie/1",
            "/api/person/1", "/api/season/1/1")) assertTrue(p, Api.isCatalogPath(p))
        for (p in listOf("/api/streams/movie/1", "/api/streams/series/1?season=1&episode=1", "/api/resolve", "/api/other"))
            assertFalse(p, Api.isCatalogPath(p))
    }

    @Test fun streamRequestCarriesNoStore() {
        val cc = api.request("/api/streams/movie/1").cacheControl
        assertTrue(cc.noStore)
        assertTrue(cc.noCache)
        assertFalse(api.request("/api/rows/top10").cacheControl.noStore)
        assertEquals("2", api.request("/api/rows/top10").url.queryParameter("_catalog"))
        assertNull(api.request("/api/streams/movie/1").url.queryParameter("_catalog"))
    }

    @Test fun catalogServedFromCacheOnRevisit() = runBlocking {
        api.season(1399, 1)
        api.season(1399, 1)
        assertEquals(1, hits("/api/season/1399/1"))
    }

    /** Home rows are sent with max-age=0; the 1 h rule for other catalog calls must not hold them. */
    @Test fun homeRowsSentWithMaxAgeZeroAreAskedAgain() = runBlocking {
        for (kind in listOf("top10", "trending", "hero")) {
            api.row(kind); api.row(kind)
            assertEquals(kind, 2, hits("/api/rows/$kind"))
        }
    }

    @Test fun streamsNeverCached() = runBlocking {
        api.streams("movie", 7)
        api.streams("movie", 7)
        assertEquals(2, hits("/api/streams/movie/7"))
    }

    @Test fun errorsNeverCached() = runBlocking {
        repeat(2) { try { api.row("broken") } catch (_: HttpException) {} }
        assertEquals(2, hits("/api/rows/broken"))
    }
    @Test fun degradedOrNoStoreSuccessIsNotPinnedAndNextRequestCanRecover() = runBlocking {
        server.dispatcher = object : Dispatcher() {
            var n = 0
            override fun dispatch(request: RecordedRequest): MockResponse {
                n++
                return if (n == 1) MockResponse().setHeader("Cache-Control", "no-store")
                    .setBody("""{"status":"degraded","titles":[{"tmdbId":1}]}""")
                else MockResponse().setHeader("Cache-Control", "public,max-age=60")
                    .setBody("""{"status":"success","titles":[{"tmdbId":2}]}""")
            }
        }
        assertTrue(api.rowResult("recent").degraded)
        assertEquals(2L, api.row("recent").single().tmdbId)
        assertEquals(2L, api.row("recent").single().tmdbId)
        assertEquals(2, server.requestCount)
    }

    /**
     * The live server gzips JSON. A network interceptor sees the body before OkHttp
     * unzips it, so the success check must read the decompressed bytes. Before the
     * fix every gzipped row/search answer was marked no-store and fetched every time.
     */
    @Test fun gzippedListSuccessIsCached() = runBlocking {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val plain = """{"status":"success","titles":[{"tmdbId":5}]}"""
                val buf = okio.Buffer()
                okio.GzipSink(buf).buffer().use { it.writeUtf8(plain) }
                return MockResponse().setHeader("Cache-Control", "public, max-age=300")
                    .setHeader("Content-Type", "application/json").setHeader("Content-Encoding", "gzip")
                    .setBody(buf)
            }
        }
        assertEquals(5L, api.row("top10").single().tmdbId)
        assertEquals(5L, api.row("top10").single().tmdbId)
        assertEquals(5L, api.search("rrr", emptyList()).single().tmdbId)
        assertEquals(5L, api.search("rrr", emptyList()).single().tmdbId)
        assertEquals(2, server.requestCount)
    }

    /** Past /full's max-age the stored page still shows (no request); the network call refreshes it. */
    @Test fun staleFullIsServedFromCacheThenRevalidated() = runBlocking {
        server.dispatcher = object : Dispatcher() {
            var n = 0
            override fun dispatch(request: RecordedRequest): MockResponse {
                n++
                return MockResponse().setHeader("Cache-Control", "public, max-age=1")
                    .setHeader("Content-Type", "application/json").setBody("""{"tmdbId":9,"title":"v$n"}""")
            }
        }
        assertNull("nothing stored yet, and no network", api.titleFullCached("movie", 9))
        assertEquals(0, server.requestCount)
        assertEquals("v1", api.titleFull("movie", 9).title)
        Thread.sleep(2_200)
        assertEquals("stale copy, no request", "v1", api.titleFullCached("movie", 9)?.title)
        assertEquals(1, server.requestCount)
        assertEquals("refresh goes to the network", "v2", api.titleFull("movie", 9).title)
        assertEquals("v2", api.titleFullCached("movie", 9)?.title)
        assertEquals(2, server.requestCount)
    }

    @Test fun legacyEmptyResponseIsNotCachedAndForceRetrySkipsFreshHttpCache() = runBlocking {
        server.dispatcher = object : Dispatcher() {
            var n = 0
            override fun dispatch(request: RecordedRequest): MockResponse {
                n++
                return MockResponse().setHeader("Cache-Control", "public,max-age=60")
                    .setBody(if (n == 1) """{"titles":[]}""" else """{"status":"success","titles":[{"tmdbId":$n}]}""")
            }
        }
        assertTrue(api.row("recent").isEmpty())
        assertEquals(2L, api.row("recent").single().tmdbId)
        assertEquals(2L, api.row("recent").single().tmdbId)
        assertEquals(3L, api.rowResult("recent", refresh = true).titles.single().tmdbId)
        assertEquals(3, server.requestCount)
    }

}
