package com.chitram.app

import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.resolve.HubcloudResolver
import com.chitram.app.resolve.ImdbIdCache
import com.chitram.app.resolve.ImdbLookup
import com.chitram.app.resolve.ResolveConfig
import com.chitram.app.resolve.ResolveConfigStore
import com.chitram.app.resolve.StepException
import com.chitram.app.resolve.TmdbClient
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.IOException
import java.util.concurrent.CopyOnWriteArrayList

/** 2026-12-19: IMDb ids from TMDB direct when our server is down (ImdbLookup). */
class ImdbLookupTest {
    private val key = "0123456789abcdef0123456789abcdef"
    private val tmdbServer = MockWebServer()
    private val tmdbSeen = CopyOnWriteArrayList<RecordedRequest>()
    private var tmdbBody = """{"id":1,"imdb_id":"tt1234567"}"""
    private var tmdbCode = 200

    init {
        tmdbServer.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                tmdbSeen += request
                return MockResponse().setResponseCode(tmdbCode).setBody(tmdbBody)
            }
        }
    }

    @After fun stop() = tmdbServer.shutdown()

    private val tmdb get() = TmdbClient(OkHttpClient(), base = tmdbServer.url("").toString().trimEnd('/'), directDns = null)
    private var serverCalls = 0

    private fun lookup(
        cache: ImdbIdCache = ImdbIdCache(MemoryKeyValue()),
        k: String? = key,
        server: suspend (String, Long) -> String? = { _, _ -> serverCalls++; throw IOException("server down") },
        serverWaitMs: Long = ImdbLookup.SERVER_WAIT_MS,
    ) = ImdbLookup(server, tmdb, { k }, cache, serverWaitMs = serverWaitMs)

    @Test fun cacheHitMakesNoRequest() = runBlocking {
        val cache = ImdbIdCache(MemoryKeyValue())
        cache.put("movie", 42, "tt7654321")
        assertEquals("tt7654321", lookup(cache).lookup("movie", 42))
        assertEquals(0, serverCalls)
        assertEquals(0, tmdbSeen.size)
    }

    @Test fun serverIdUsedWithoutTmdbAndCached() = runBlocking {
        val cache = ImdbIdCache(MemoryKeyValue())
        val l = lookup(cache, server = { _, _ -> serverCalls++; "tt0111161" })
        assertEquals("tt0111161", l.lookup("movie", 278))
        assertEquals(0, tmdbSeen.size)
        assertEquals("tt0111161", cache.get("movie", 278))
        assertEquals("tt0111161", l.lookup("movie", 278))
        assertEquals("second lookup is a cache hit", 1, serverCalls)
    }

    @Test fun serverFailsTmdbUsedAndCached() = runBlocking {
        val kv = MemoryKeyValue()
        assertEquals("tt1234567", lookup(ImdbIdCache(kv)).lookup("movie", 811941))
        assertEquals(1, tmdbSeen.size)
        val r = tmdbSeen[0]
        assertEquals("/3/movie/811941/external_ids", r.requestUrl!!.encodedPath)
        assertEquals(key, r.requestUrl!!.queryParameter("api_key"))
        // Persistent: a new cache over the same store answers with no request.
        assertEquals("tt1234567", ImdbIdCache(kv).get("movie", 811941))
    }

    @Test fun serverTimeoutOrNoIdFallsBackToTmdb() = runBlocking {
        val slow = lookup(server = { _, _ -> delay(5_000); "tt0000001" }, serverWaitMs = 100)
        assertEquals("tt1234567", slow.lookup("tv", 1399))
        assertEquals("/3/tv/1399/external_ids", tmdbSeen.last().requestUrl!!.encodedPath)
        val none = lookup(server = { _, _ -> null })
        assertEquals("tt1234567", none.lookup("movie", 5))
        assertEquals(2, tmdbSeen.size)
    }

    @Test fun v4TokenGoesInTheHeader() = runBlocking {
        val v4 = "eyJhbGciOiJIUzI1NiJ9.eyJhdWQiOiJ4In0.c2lnbmF0dXJl"
        assertEquals("tt1234567", lookup(k = v4).lookup("movie", 9))
        assertNull(tmdbSeen[0].requestUrl!!.queryParameter("api_key"))
        assertEquals("Bearer $v4", tmdbSeen[0].getHeader("Authorization"))
    }

    @Test fun noKeyGivesNullAndHubcloudStillSkips() = runBlocking {
        assertNull(lookup(k = null).lookup("movie", 278))
        assertNull(lookup(k = "").lookup("movie", 278))
        assertEquals(0, tmdbSeen.size)
        try {
            HubcloudResolver(OkHttpClient()).resolveAll("movie", 278, null, 0, 0, budgetMs = 2_000)
            fail("expected HubcloudMetadataSkip")
        } catch (e: StepException) {
            assertEquals("HubcloudMetadataSkip", e.javaClass.simpleName)
        }
    }

    @Test fun invalidIdsRejected() = runBlocking {
        // A bad server id falls through to TMDB; a bad TMDB id is null and not cached.
        val cache = ImdbIdCache(MemoryKeyValue())
        tmdbBody = """{"imdb_id":"nm0000001"}"""
        assertNull(lookup(cache, server = { _, _ -> "tt12" }).lookup("movie", 1))
        assertEquals(1, tmdbSeen.size)
        assertNull(cache.get("movie", 1))
        for (bad in listOf("""{"imdb_id":null}""", """{"imdb_id":"tt1234567890"}""", "not json", """{"imdb_id":""}""")) {
            tmdbBody = bad
            assertNull(bad, lookup(cache).lookup("movie", 2))
        }
        tmdbCode = 401
        tmdbBody = """{"status_code":7}"""
        assertNull(lookup(cache).lookup("movie", 3))
        cache.put("movie", 4, "tt1")
        assertNull(cache.get("movie", 4))
    }

    @Test fun cacheTtlAndCap() {
        var now = 1_000_000L
        val kv = MemoryKeyValue()
        val cache = ImdbIdCache(kv, now = { now }, cap = 3)
        for (i in 1L..5L) { cache.put("movie", i, "tt000000$i"); now += 1 }
        assertEquals(3, cache.size())
        assertNull("oldest dropped", cache.get("movie", 1))
        assertEquals("tt0000005", cache.get("movie", 5))
        assertNull("movie and tv are separate", cache.get("tv", 5))
        now += ImdbIdCache.TTL_MS
        assertNull("expired after 30 days", cache.get("movie", 5))
        assertEquals(2000, ImdbIdCache.CAP)
    }

    // ---- config ----

    private val vmServer = MockWebServer()
    private var vmBody = """{"version":7,"ttlSec":300,"castletv":{"bases":["https://vm.castle"]},"tmdb":{"apiKey":"$key"}}"""
    private var vmCode = 200
    private val remoteBody = """{"version":7,"ttlSec":300,"castletv":{"bases":["https://remote.castle"]}}"""

    @Test fun keyParsedAndValidated() {
        assertEquals(key, ResolveConfig.parse("""{"tmdb":{"apiKey":"$key"}}""").tmdb.apiKey)
        assertFalse(ResolveConfig.parse("""{}""").tmdb.present)
        for (bad in listOf("short", "0123456789ABCDEF0123456789ABCDEF", "$key extra", "eyJ.a", "")) {
            assertFalse(bad, ResolveConfig.parse("""{"tmdb":{"apiKey":${kotlinx.serialization.json.JsonPrimitive(bad)}}}""").tmdb.present)
        }
        assertFalse(ResolveConfig.parse("""{"tmdb":"$key"}""").tmdb.present)
        assertTrue("toString never shows the key", !ResolveConfig.parse("""{"tmdb":{"apiKey":"$key"}}""").toString().contains(key))
    }

    @Test fun keySurvivesReloadAndAStaticCopyWithoutIt() = runBlocking {
        vmServer.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when (request.path) {
                "/api/resolve-config" -> MockResponse().setResponseCode(vmCode).setBody(vmBody)
                "/resolve-config.json" -> MockResponse().setResponseCode(200).setBody(remoteBody)
                else -> MockResponse().setResponseCode(404)
            }
        }
        val base = vmServer.url("").toString().trimEnd('/')
        var clock = 1_000_000L
        val kv = MemoryKeyValue()
        fun store() = ResolveConfigStore(OkHttpClient(), "$base/api/resolve-config", kv, remoteUrl = "$base/resolve-config.json", now = { clock })
        try {
            assertEquals(key, store().refresh().tmdb.apiKey)
            // Saved copy reload (new process, server down).
            vmCode = 503
            assertEquals(key, store().current().tmdb.apiKey)
            // The VM is down past the VM copy's life: the static web copy has no tmdb block. Key kept.
            clock += ResolveConfigStore.VM_MAX_AGE_MS + 1
            val s = store()
            val cfg = s.refresh()
            assertEquals(listOf("https://remote.castle"), cfg.castletv.bases)
            assertEquals(key, cfg.tmdb.apiKey)
            assertEquals(key, store().current().tmdb.apiKey)
        } finally { vmServer.shutdown() }
    }
}
