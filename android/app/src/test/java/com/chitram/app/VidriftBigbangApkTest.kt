package com.chitram.app

import com.chitram.app.data.CodecSupport
import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.resolve.HostBook
import com.chitram.app.resolve.MappleResolver
import com.chitram.app.resolve.OnDeviceResolver
import com.chitram.app.resolve.ResolveConfigStore
import com.chitram.app.resolve.ShapeDriftException
import com.chitram.app.resolve.StepException
import com.chitram.app.resolve.VaplayerResolver
import com.chitram.app.resolve.VidriftResolver
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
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
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test

/**
 * Vidrift BigBang (server twin providers/vidrift.js + test/vidriftBigbang.test.js).
 * Live 2026-12-19: RRR moved from orionStreams to one embedMeta.bigbangUrl master
 * (+ bigbangFallback), AUDIO renditions NAME="Telugu"/"Russian" with no LANGUAGE,
 * no CODECS (bigbangCodec "h264"). The APK read only orionStreams: RRR "not listed".
 */
class VidriftBigbangApkTest {
    private val a = MockWebServer()
    private val baseA = a.url("").toString().trimEnd('/')

    /** BigBang masters are absolute https URLs on their own CDN: sent to the mock instead. */
    private val client = OkHttpClient.Builder().addInterceptor { chain ->
        val req = chain.request()
        if (req.url.host != BB_HOST) return@addInterceptor chain.proceed(req)
        val mock = baseA.toHttpUrl()
        chain.proceed(req.newBuilder().url(req.url.newBuilder().scheme("http").host(mock.host).port(mock.port).build()).build())
    }.build()

    @Before fun reset() = VidriftResolver.resetHeal()
    @After fun stop() = a.shutdown()

    private val bbPage = Fixtures.read("vidrift/rrr-bigbang-page.html")
    private val bbMaster = Fixtures.read("vidrift/master-bigbang-rrr.m3u8")
    private val rrrPage = Fixtures.read("vidrift/rrr-page.html")
    private val krackPage = Fixtures.read("vidrift/krack-page.html")
    private val telugu = Fixtures.read("vidrift/master-telugu.m3u8")

    private val masterSeen = java.util.Collections.synchronizedList(mutableListOf<RecordedRequest>())

    /** `primary` / `fallback`: the BigBang master body per CDN (null = 502). Orion masters answer [telugu]. */
    private fun serve(page: String, primary: String? = bbMaster, fallback: String? = bbMaster) {
        a.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path!!
                if (path.startsWith("/embed/")) return MockResponse().setBody(page)
                if (path.startsWith("/p/00d01bb3c0001176/index.m3u8")) {
                    masterSeen += request
                    val body = if (path.endsWith("cdn=e1")) primary else fallback
                    return if (body == null) MockResponse().setResponseCode(502) else MockResponse().setBody(body)
                }
                if (path.endsWith("/master.m3u8")) return MockResponse().setBody(telugu)
                return MockResponse().setResponseCode(404)
            }
        }
    }

    private fun resolver() = VidriftResolver(client, listOf(baseA))

    /** The page's embedMeta, edited, as a page. */
    private fun page(from: String, edit: MutableMap<String, kotlinx.serialization.json.JsonElement>.() -> Unit): String {
        val meta = VidriftResolver.parseEmbedMeta(from)!!.toMutableMap().apply(edit)
        return "<html><script>var embedMeta = ${JsonObject(meta)};</script></html>"
    }

    @Test fun bigbangPageGivesOneTeluguRowFromTheRenditionName() = runBlocking {
        serve(bbPage)
        val rows = resolver().resolveAll("movie", 579974, 0, 0)
        assertEquals(1, rows.size)
        val r = rows.single()
        assertEquals(BB_URL, r.url)
        // The rendition NAME "Telugu" (no LANGUAGE) is that language; "Russian" is kept, nothing dropped.
        assertEquals(listOf("Russian", "Telugu"), r.audio.map { it.name })
        assertEquals("Telugu", r.audio.single { it.name == "Telugu" }.language)
        val s = OnDeviceResolver.toSource(r, CodecSupport { _, _ -> null })
        assertTrue(s.languages.toString(), "Telugu" in s.languages)
        assertEquals("Telugu", s.audio.single { it.name == "Telugu" }.language)
        assertEquals("2160p", s.quality)
        // The page host's headers go on the BigBang master and on the row.
        assertEquals("$baseA/", masterSeen.first().getHeader("Referer"))
        assertEquals("$baseA/", r.headers["Referer"])
    }

    @Test fun bigbangMasterStatesNoCodecsThePageCodecGivesAvc() = runBlocking {
        serve(bbPage)
        val r = resolver().resolveAll("movie", 579974, 0, 0).single()
        assertEquals("avc", r.videoCodec)
        assertEquals("avc", OnDeviceResolver.toSource(r, CodecSupport { _, _ -> null }).videoCodec)
        assertEquals("hevc", VidriftResolver.videoCodecOf(null, "https://x/a.m3u8", "h265"))
        assertEquals(null, VidriftResolver.videoCodecOf(null, "https://x/a.m3u8", ""))
        // A master that states CODECS wins over the page.
        assertEquals("hevc", VidriftResolver.videoCodecOf("hvc1.1.6.L120.90,mp4a.40.2", "https://x/a.m3u8", "h264"))
    }

    @Test fun deadPrimaryBigbangMasterFallsBackToBigbangFallback() = runBlocking {
        serve(bbPage, primary = null)
        val r = resolver().resolveAll("movie", 579974, 0, 0).single()
        assertEquals(BB_FALLBACK, r.url)
    }

    @Test fun bothBigbangMastersDeadAndNoOrionThrows() = runBlocking {
        serve(bbPage, primary = null, fallback = null)
        try { resolver().resolveAll("movie", 579974, 0, 0); fail("expected a throw") } catch (e: StepException) {
            assertTrue(e.message!!, e.message!!.contains("every master failed"))
        }
    }

    @Test fun orionAndBigbangOnOnePageGiveOrionRowsPlusTheBigbangRow() = runBlocking {
        val orion = VidriftResolver.parseEmbedMeta(rrrPage)!!["orionStreams"] as kotlinx.serialization.json.JsonArray
        serve(page(rrrPage) { put("bigbangUrl", JsonPrimitive(BB_URL)) })
        val rows = resolver().resolveAll("movie", 579974, 0, 0)
        assertEquals(orion.size + 1, rows.size)
        assertEquals(1, rows.count { it.url == BB_URL })
    }

    @Test fun orionNullAndNoBigbangIsStillNotListed() = runBlocking {
        serve(page(bbPage) { put("bigbangUrl", JsonPrimitive("")); put("bigbangFallback", JsonPrimitive("")) })
        assertEquals(0, resolver().resolveAll("movie", 579974, 0, 0).size)
        // Krack as recorded: every stream field empty.
        serve(krackPage)
        assertEquals(0, resolver().resolveAll("movie", 784572, 0, 0).size)
    }

    // ---- Self-heal on device: a page shape the resolver does not parse is a drift, never "not listed".

    @Test fun anUnknownStreamFieldIsADriftNotNotListed() = runBlocking {
        serve(page(krackPage) { put("evionUrl", JsonPrimitive("https://cdn.example/evion/784572/index.m3u8")) })
        try { resolver().resolveAll("movie", 784572, 0, 0); fail("expected a drift") } catch (e: ShapeDriftException) {
            assertEquals("vidrift", e.drift.provider)
            assertEquals(784572L, e.drift.tmdbId)
            assertEquals(listOf("evionUrl"), e.drift.fields)
            assertEquals(baseA, e.drift.host)
        }
        // A new key the APK has never seen, carrying a relative master.
        serve(page(krackPage) { put("nebulaStreams", kotlinx.serialization.json.buildJsonArray {
            add(kotlinx.serialization.json.buildJsonObject { put("url", JsonPrimitive("/api/nebula/ab12/master.m3u8")) }) }) })
        try { resolver().resolveAll("movie", 784572, 0, 0); fail("expected a drift") } catch (e: ShapeDriftException) {
            assertEquals(listOf("nebulaStreams"), e.drift.fields)
        }
    }

    @Test fun orionStreamsKeyGoneAndNoBigbangIsADrift() = runBlocking {
        serve(page(krackPage) { remove("orionStreams") })
        try { resolver().resolveAll("movie", 784572, 0, 0); fail("expected a drift") } catch (e: ShapeDriftException) {
            assertEquals("orionStreams missing", e.drift.reason)
        }
    }

    @Test fun theDriftReachesTheResolveOutcomeForTheReporter() = runBlocking {
        serve(page(krackPage) { put("evionUrl", JsonPrimitive("https://cdn.example/evion/784572/index.m3u8")) })
        val kv = MemoryKeyValue()
        val od = OnDeviceResolver(null, ResolveConfigStore(client, "http://127.0.0.1:9/config", kv), MappleResolver(client, HostBook(kv), kv),
            VaplayerResolver(client, HostBook(kv)) { null }, titleFor = { _, _ -> null }, imdbFor = { _, _ -> null }, vidrift = resolver())
        val out = OnDeviceResolver.Outcome()
        withContext(out) { od.resolveAll(OnDeviceResolver.VIDRIFT, "movie", 784572, 0, 0, CodecSupport { _, _ -> null }) }
        val d = assertNotNullAndGet(out.drift)
        assertEquals("vidrift", d.provider)
        assertEquals(listOf("evionUrl"), d.fields)
        assertTrue(out.failed)
        assertTrue(out.note!!, out.note!!.contains("page shape changed"))
    }

    private fun <T> assertNotNullAndGet(v: T?): T { assertNotNull(v); return v!! }

    private companion object {
        const val BB_HOST = "hazel9.grey58.top"
        const val BB_URL = "https://hazel9.grey58.top/p/00d01bb3c0001176/index.m3u8?cdn=e1"
        const val BB_FALLBACK = "https://hazel9.grey58.top/p/00d01bb3c0001176/index.m3u8?cdn=pl"
    }
}
