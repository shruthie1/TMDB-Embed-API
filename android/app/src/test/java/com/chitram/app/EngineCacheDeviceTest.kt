package com.chitram.app

import com.chitram.app.data.CodecSupport
import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.data.ShippedEngineRecords
import com.chitram.app.data.Source
import com.chitram.app.engine.EngineDeps
import com.chitram.app.engine.EngineRecords
import com.chitram.app.engine.JsonSourceEngine
import com.chitram.app.engine.PhasedRun
import com.chitram.app.resolve.HostBook
import com.chitram.app.resolve.MappleResolver
import com.chitram.app.resolve.MultiMoviesResolver
import com.chitram.app.resolve.OnDeviceResolver
import com.chitram.app.resolve.ResolveConfigStore
import com.chitram.app.resolve.StreamCache
import com.chitram.app.resolve.VaplayerResolver
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.util.concurrent.atomic.AtomicInteger

/**
 * The shipped multimovies (VidBolt) record on the device path, OnDeviceResolver.resolveEngine:
 * the kept answer is reused (cache hit, 0 requests), Play continues a details-page prewarm
 * instead of asking again, a refresh replaces the kept rows, and a late row lands only on
 * the title and episode it was asked for. The compiled resolver's own tests (ClientCacheTest)
 * pin the way back; these pin the engine.
 */
class EngineCacheDeviceTest {
    private val codecs = CodecSupport { _, _ -> null }
    private val mm = OnDeviceResolver.MULTIMOVIES

    @Before fun fresh() = PhasedRun.clearState()
    @After fun clear() { PhasedRun.clearState(); EngineRecords.use(null) }

    private val master = "#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"Audio\",DEFAULT=YES,URI=\"a.m3u8\"\n" +
        "#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720,AUDIO=\"a\"\nv.m3u8\n"

    private fun answer(kind: String, url: String, lang: String, server: String) =
        """{"stream":{"server":"$server","sources":[{"kind":"$kind","url":"$url","quality":"1080p","language":"$lang"}]}}"""

    /** Plain asks (no `only`) and luna asks seen, by title tag. */
    private val plainAsks = AtomicInteger()
    private val lunaAsks = AtomicInteger()
    /** Bumped to change every answer's address (a refresh must pick up the new one). */
    private val version = AtomicInteger(1)

    private fun tagOf(type: String?, id: String?, s: String?, e: String?) = if (type == "tv") "tv$id-s$s-e$e" else "movie$id"
    fun plainUrl(tag: String) = "https://f.example/$tag/v${version.get()}.mp4"
    fun lunaUrl(tag: String) = "https://h.example/$tag/v${version.get()}/m.m3u8"

    /**
     * A fake VidBolt site on any host. Every address names the title it was asked for, so a row on the wrong
     * title shows. The page lists luna; plain answers English after [plainMs], luna Telugu after [lunaMs](tag).
     */
    private fun site(plainMs: Long = 0, lunaMs: (String) -> Long = { 0 }) = OkHttpClient.Builder().addInterceptor { chain ->
        val req = chain.request()
        val u = req.url
        fun ok(code: Int, body: String) = Response.Builder().request(req).protocol(Protocol.HTTP_1_1).message("x").code(code)
            .body(body.toResponseBody("text/plain".toMediaType())).build()
        val tag = tagOf(u.queryParameter("type"), u.queryParameter("id"), u.queryParameter("season"), u.queryParameter("episode"))
        when {
            u.encodedPath.startsWith("/movie/") || u.encodedPath.startsWith("/tv/") ->
                ok(200, """<script>window.__vbTok="tok";cfg={"servers":[{"id":"luna"}]}</script>""")
            u.encodedPath == "/api/resolve" && u.queryParameter("only") == null -> {
                plainAsks.incrementAndGet(); Thread.sleep(plainMs); ok(200, answer("mp4", plainUrl(tag), "English", "atlas"))
            }
            u.encodedPath == "/api/resolve" && u.queryParameter("only") == "luna" -> {
                lunaAsks.incrementAndGet(); Thread.sleep(lunaMs(tag)); ok(200, answer("hls", lunaUrl(tag), "Telugu", "luna"))
            }
            u.encodedPath == "/api/resolve" -> ok(200, """{"stream":{"sources":[]}}""")
            u.encodedPath.endsWith("/m.m3u8") -> ok(200, master)
            u.encodedPath.endsWith("/v.m3u8") -> ok(200, "#EXTM3U\n#EXTINF:4,\nseg0.ts\n#EXT-X-ENDLIST\n")
            u.encodedPath.endsWith(".ts") || u.encodedPath.endsWith(".mp4") -> ok(206, "0123456789abcdef")
            else -> ok(404, "")
        }
    }.build()

    /** The shipped multimovies record with a short phase and a 4 s late window. */
    private fun shortPhaseRecords(stepMs: Int = 400): JsonArray {
        val list = ShippedEngineRecords.LIST.map { Json.parseToJsonElement(it).jsonObject }
        return JsonArray(list.map { e ->
            if ((e["id"] as? JsonPrimitive)?.content != mm) e else {
                val src = e.getValue("source").jsonObject
                val sv = src.getValue("sources").jsonObject
                val phased = JsonObject(mapOf("stepMs" to JsonPrimitive(stepMs), "reserveMs" to JsonPrimitive(0), "lateMs" to JsonPrimitive(4000)))
                JsonObject(e + ("source" to JsonObject(src + ("sources" to JsonObject(sv + ("phased" to phased))))))
            }
        })
    }

    private class Setup(val od: OnDeviceResolver, val cache: StreamCache)

    /** The device resolver over [client]; the compiled VidBolt resolver is present (as in the app) but the record takes over. */
    private fun setup(client: OkHttpClient, stepMs: Int = 400): Setup {
        EngineRecords.use(shortPhaseRecords(stepMs), ShippedEngineRecords.VERSION)
        assertTrue("multimovies runs on the engine", OnDeviceResolver.engineFor(mm, EngineRecords.device()) != null)
        val kv = MemoryKeyValue()
        val cache = StreamCache(MemoryKeyValue())
        val engine = JsonSourceEngine(client, EngineDeps(imdbOf = { _, _ -> null }, runtimeMinutes = { null }, config = { _, _ -> null }))
        val od = OnDeviceResolver(null, ResolveConfigStore(client, "https://vm.test" + ResolveConfigStore.PATH, kv),
            MappleResolver(client, HostBook(kv), kv), VaplayerResolver(client, HostBook(kv)) { null }, { _, _ -> null },
            multimovies = MultiMoviesResolver(client, origin = "https://compiled.invalid"),
            cache = cache, engine = engine)
        return Setup(od, cache)
    }

    @Test fun aKeptCompleteAnswerIsReusedWithNoRequest() = runBlocking {
        val s = setup(site())
        val first = s.od.resolveAll(mm, "movie", 579974, 0, 0, codecs, "Telugu")
        assertEquals(setOf(plainUrl("movie579974"), lunaUrl("movie579974")), first.map { it.url }.toSet())
        assertTrue("complete: nothing incomplete", first.none { it.incomplete })
        val asked = plainAsks.get() + lunaAsks.get()
        assertEquals("one plain ask and one luna ask", 2, asked)

        val second = s.od.resolveAll(mm, "movie", 579974, 0, 0, codecs, "Telugu")
        assertEquals("cache hit: 0 requests", asked, plainAsks.get() + lunaAsks.get())
        assertEquals(first.map { it.url }, second.map { it.url })
        assertTrue("the Telugu label stays", second.single { it.url == lunaUrl("movie579974") }.languages.contains("Telugu"))
        // Another episode or title is another slot: never answered from these rows.
        assertNull(s.cache.device(StreamCache.key("movie", 1, 0, 0), mm, "Telugu"))
    }

    @Test fun playContinuesTheDetailsPagePrewarm() = runBlocking {
        val s = setup(site(plainMs = 300))
        val started = s.od.prewarm("movie", 579974, 0, 0, codecs, "Telugu")
        assertTrue("multimovies prewarmed: $started", mm in started)
        // Play while the prewarm still waits for its plain answer: it takes over that work.
        val rows = withTimeout(10_000) { s.od.resolveAll(mm, "movie", 579974, 0, 0, codecs, "Telugu") }
        assertEquals(setOf(plainUrl("movie579974"), lunaUrl("movie579974")), rows.map { it.url }.toSet())
        assertEquals("one plain ask for prewarm and Play together", 1, plainAsks.get())
        assertEquals("one luna ask for prewarm and Play together", 1, lunaAsks.get())
        // The prewarm kept the rows: a second Play is a cache hit.
        s.od.resolveAll(mm, "movie", 579974, 0, 0, codecs, "Telugu")
        assertEquals(1, plainAsks.get())
    }

    @Test fun aRefreshAsksAgainAndReplacesTheKeptRows() = runBlocking {
        val s = setup(site())
        val key = StreamCache.key("movie", 579974, 0, 0)
        s.od.resolveAll(mm, "movie", 579974, 0, 0, codecs, "Telugu")
        val old = setOf(plainUrl("movie579974"), lunaUrl("movie579974"))
        assertEquals(old, s.cache.device(key, mm, "Telugu")!!.map { it.url }.toSet())

        version.set(2)
        val fresh = s.od.refreshAll(listOf(mm), "movie", 579974, 0, 0, codecs, "Telugu")
        val now = setOf(plainUrl("movie579974"), lunaUrl("movie579974"))
        assertEquals("the refresh asked again", 2, plainAsks.get())
        assertEquals(now, fresh.map { it.url }.toSet())
        val kept = s.cache.device(key, mm, "Telugu")!!.map { it.url }.toSet()
        assertEquals("the refreshed rows replace the kept ones", now, kept)
        assertTrue("no old row stays", kept.none { it in old })
    }

    /** An ENDLIST media playlist of [segments] 2 s segments, each line padded to ~[lineBytes] (a long film's playlist). */
    private fun longPlaylist(segments: Int, lineBytes: Int = 200): String {
        val sb = StringBuilder("#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:2\n#EXT-X-PLAYLIST-TYPE:VOD\n")
        val pad = "x".repeat(lineBytes)
        for (i in 0 until segments) sb.append("#EXTINF:2.000,\n/s/").append(pad).append(i).append(".ts\n")
        return sb.append("#EXT-X-ENDLIST\n").toString()
    }

    /** VidBolt plain answer naming one media playlist (no master) of [text]. */
    private fun playlistSite(text: String) = OkHttpClient.Builder().addInterceptor { chain ->
        val req = chain.request()
        val u = req.url
        fun ok(code: Int, body: String) = Response.Builder().request(req).protocol(Protocol.HTTP_1_1).message("x").code(code)
            .body(body.toResponseBody("application/vnd.apple.mpegurl".toMediaType())).build()
        when {
            u.encodedPath.startsWith("/movie/") -> ok(200, """<script>window.__vbTok="tok";cfg={"servers":[]}</script>""")
            u.encodedPath == "/api/resolve" && u.queryParameter("only") == null -> ok(200, answer("hls", "https://p.example/m/long.m3u8", "Telugu", "atlas"))
            u.encodedPath == "/api/resolve" -> ok(200, """{"stream":{"sources":[]}}""")
            u.encodedPath == "/m/long.m3u8" -> ok(200, text)
            u.encodedPath.endsWith(".ts") -> ok(206, "0123456789abcdef")
            else -> ok(404, "")
        }
    }.build()

    /**
     * Bodies are bounded on every sub-run (Grammar.TEXT_MAX, 1 MiB, as Node's step read). The longest recorded
     * VidBolt media playlist is 906,121 bytes; a longer one must still give its row and its Telugu label.
     * Up to PhasedRun.PLAYLIST_MAX the length stays; past it the read is cut and the row stays without a length.
     */
    @Test fun aPlaylistOverTheTextBoundKeepsItsRow() = runBlocking {
        val oneAndHalfMiB = longPlaylist(7_500)
        assertTrue("over 1 MiB: ${oneAndHalfMiB.length}", oneAndHalfMiB.length > com.chitram.app.engine.Grammar.TEXT_MAX)
        assertTrue(oneAndHalfMiB.length < PhasedRun.PLAYLIST_MAX)
        val s = setup(playlistSite(oneAndHalfMiB))
        val rows = s.od.resolveAll(mm, "movie", 579974, 0, 0, codecs, "Telugu")
        val row = rows.single { it.url == "https://p.example/m/long.m3u8" }
        assertTrue("Telugu label kept: ${row.languages}", "Telugu" in row.languages)
        assertEquals("the whole playlist was read: its length", 15_000.0, row.durationSec ?: 0.0, 0.5)

        PhasedRun.clearState()
        val overBound = longPlaylist(25_000)
        assertTrue("over PLAYLIST_MAX: ${overBound.length}", overBound.length > PhasedRun.PLAYLIST_MAX)
        val s2 = setup(playlistSite(overBound))
        val rows2 = s2.od.resolveAll(mm, "movie", 579974, 0, 0, codecs, "Telugu")
        val row2 = rows2.single { it.url == "https://p.example/m/long.m3u8" }
        assertTrue("Telugu label kept: ${row2.languages}", "Telugu" in row2.languages)
        assertNull("cut: no length claimed from a part", row2.durationSec)
    }

    /**
     * The record lists no throttled status (statuses.throttled []): a plain-ask 429 with no row is a plain
     * failure, as Node books it (engineCore: no throttleScope 'provider', so no Retry-After skip). The next
     * Play asks the plain ask again; the device does not skip VidBolt for 60 s.
     */
    @Test fun aPlainAsk429DoesNotSkipTheServerOnTheDevice() = runBlocking {
        val asks = AtomicInteger()
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request()
            val u = req.url
            fun ok(code: Int, body: String) = Response.Builder().request(req).protocol(Protocol.HTTP_1_1).message("x").code(code)
                .body(body.toResponseBody("text/plain".toMediaType())).build()
            when {
                u.encodedPath.startsWith("/movie/") -> ok(200, """<script>window.__vbTok="tok";cfg={"servers":[]}</script>""")
                u.encodedPath == "/api/resolve" && u.queryParameter("only") == null -> { asks.incrementAndGet(); ok(429, "") }
                u.encodedPath == "/api/resolve" -> ok(200, """{"stream":{"sources":[]}}""")
                else -> ok(404, "")
            }
        }.build()
        val s = setup(client)
        assertTrue(s.od.resolveAll(mm, "movie", 579974, 0, 0, codecs, "Telugu").isEmpty())
        assertEquals(1, asks.get())
        assertTrue(s.od.resolveAll(mm, "movie", 579974, 0, 0, codecs, "Telugu").isEmpty())
        assertEquals("the next Play asks the plain ask again", 2, asks.get())
    }

    @Test fun aLateRowLandsOnlyOnItsOwnTitleAndEpisode() = runBlocking {
        // Episode 1's luna answers after the phase end; episode 2 and another film answer on time.
        val e1 = "tv1399-s1-e1"
        val s = setup(site(lunaMs = { tag -> if (tag == e1) 1_200 else 0 }))
        val k1 = StreamCache.key("tv", 1399, 1, 1)
        val k2 = StreamCache.key("tv", 1399, 1, 2)
        val kFilm = StreamCache.key("movie", 579974, 0, 0)

        val first = s.od.resolveAll(mm, "tv", 1399, 1, 1, codecs, "Telugu")
        assertEquals("episode 1: only the plain row on time", listOf(plainUrl(e1)), first.map { it.url })
        // While episode 1's late ask runs, Play moves to episode 2 and to a film.
        val (ep2, film) = listOf(
            async { s.od.resolveAll(mm, "tv", 1399, 1, 2, codecs, "Telugu") },
            async { s.od.resolveAll(mm, "movie", 579974, 0, 0, codecs, "Telugu") },
        ).map { it.await() }
        assertEquals(setOf(plainUrl("tv1399-s1-e2"), lunaUrl("tv1399-s1-e2")), ep2.map { it.url }.toSet())
        assertEquals(setOf(plainUrl("movie579974"), lunaUrl("movie579974")), film.map { it.url }.toSet())

        // Episode 1's late Telugu row joins episode 1 only.
        withTimeout(6_000) { while (s.cache.device(k1, mm, "Telugu").orEmpty().none { it.url == lunaUrl(e1) }) delay(25) }
        withTimeout(6_000) { while (s.cache.devicePartial(k1, mm, "Telugu")) delay(25) }
        delay(200)
        val kept1 = s.cache.device(k1, mm, "Telugu")!!
        assertEquals(setOf(plainUrl(e1), lunaUrl(e1)), kept1.map { it.url }.toSet())
        assertTrue("late row keeps Telugu", "Telugu" in kept1.single { it.url == lunaUrl(e1) }.languages)
        val kept2: List<Source> = s.cache.device(k2, mm, "Telugu")!!
        val keptFilm: List<Source> = s.cache.device(kFilm, mm, "Telugu")!!
        assertFalse("episode 2 never gets episode 1's row: ${kept2.map { it.url }}", kept2.any { "/$e1/" in it.url })
        assertFalse("the film never gets episode 1's row: ${keptFilm.map { it.url }}", keptFilm.any { "/$e1/" in it.url })
        assertEquals(setOf(plainUrl("tv1399-s1-e2"), lunaUrl("tv1399-s1-e2")), kept2.map { it.url }.toSet())
        assertEquals(setOf(plainUrl("movie579974"), lunaUrl("movie579974")), keptFilm.map { it.url }.toSet())
    }
}
