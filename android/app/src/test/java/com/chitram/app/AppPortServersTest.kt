package com.chitram.app

import com.chitram.app.engine.EngineDeps
import com.chitram.app.engine.EngineResult
import com.chitram.app.engine.EngineTitle
import com.chitram.app.engine.JsonSourceEngine
import com.chitram.app.engine.PhasedRun
import com.chitram.app.resolve.Resolved
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList

/**
 * Deleted-tests audit, Vidrift and ShowSST: old compiled-resolver rules no remaining test held, run through
 * JsonSourceEngine with the shipped records. Vidrift on a fake embed page; ShowSST on its recorded RRR
 * cassette with one answer changed. No live request.
 */
class AppPortServersTest {
    @Before fun fresh() { PhasedRun.clearState() }
    @After fun clear() { PhasedRun.clearState() }
    private val deps = EngineDeps(imdbOf = { _, _ -> null }, runtimeMinutes = { null })
    private fun rows(r: EngineResult): List<Resolved> = (r as? EngineResult.Rows)?.rows.orEmpty()
    private fun ok(req: okhttp3.Request, code: Int, body: String) =
        Response.Builder().request(req).protocol(Protocol.HTTP_1_1).message("x").code(code).body(body.toResponseBody("text/html".toMediaType())).build()

    // ---- Vidrift (VidriftApkTest, VidriftBigbangApkTest, ServerParity1219Test, PageSubtitlesApkTest) ----

    private val vr = AppServersReplay.record("vidrift")
    private val tagged = "#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"Audio\",DEFAULT=YES,LANGUAGE=\"te\",URI=\"a.m3u8\"\n" +
        "#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1920x1080,AUDIO=\"a\"\nv1080.m3u8\n"
    private val muted = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1920x1080\nv1080.m3u8\n"
    private fun meta(id: Long, extra: String = "", orion: Boolean = true) =
        "{" + listOfNotNull(if (orion) """"orionStreams":[{"name":"Orion · Telugu","url":"/orion/0123456789abcdef$id/master.m3u8","type":"hls"}]""" else null,
            extra.ifEmpty { null }).joinToString(",") + "}"
    private fun page(meta: String, tracks: String = "[]") = """<html><script>var embedMeta = $meta; var subtitleTracks = $tracks;</script></html>"""

    private inner class Vr(val page: (Long) -> String, val master: String = tagged, val pageCode: (String) -> Int = { 200 }) {
        val asked = CopyOnWriteArrayList<String>()
        val client: OkHttpClient = OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request(); val u = req.url.toString(); asked += u
            val origin = "${req.url.scheme}://${req.url.host}"
            when {
                "/embed/movie/" in u -> pageCode(origin).let { c -> if (c != 200) ok(req, c, "") else ok(req, 200, page(u.substringAfterLast('/').toLong())) }
                u.endsWith("/master.m3u8") -> ok(req, 200, master)
                u.endsWith(".m3u8") -> ok(req, 200, "#EXTM3U\n#EXTINF:4,\nseg0.ts\n#EXT-X-ENDLIST\n")
                u.endsWith(".vtt") -> ok(req, 200, "WEBVTT\n")
                else -> ok(req, 404, "no")
            }
        }.build()
        fun run(id: Long, e: JsonSourceEngine = JsonSourceEngine(client, deps)) = runBlocking {
            try { e.resolve(vr, EngineTitle("movie", id)) } catch (x: Throwable) { EngineResult.Failed(null, false, null, "threw $x") }
        }
        fun pages() = asked.filter { "/embed/" in it }.map { it.substringBefore("/embed/") }
    }

    @Test fun `a muted master takes the page language`() {
        val r = rows(Vr({ page(meta(it)) }, master = muted).run(992001))
        println("PORT vidrift muted ${r.map { it.languages to it.audio.map { a -> a.language to a.name } }}")
        assertEquals(1, r.size)
        assertTrue("Telugu from 'Orion · Telugu': ${r[0].languages} ${r[0].audio}", "Telugu" in r[0].languages || r[0].audio.any { it.label == "Telugu" })
    }

    @Test fun `an orionStreams key gone with no bigbang is an error, not not listed`() {
        val out = Vr({ page(meta(it, orion = false, extra = """"title":"x"""")) }).run(992002)
        println("PORT vidrift noorion out=$out")
        assertTrue("$out", out is EngineResult.Failed)
    }

    /**
     * VidriftBigbangApkTest.anUnknownStreamFieldIsADriftNotNotListed (row 121): an unknown stream field beside
     * orionStreams keeps the Orion rows (no stream lost). The old resolver's drift report is not ported: it needs
     * a record setting the server engine reads too (owner rules R5, R7).
     */
    @Test fun `an unknown stream key on the page keeps the rows`() {
        val out = Vr({ page(meta(it, extra = """"evionUrl":"https://cdn.example/evion/$it/index.m3u8"""")) }).run(992003)
        println("PORT vidrift unknownkey out=$out")
        assertEquals("$out", 1, rows(out).size)
        assertTrue(rows(out)[0].url.contains("/orion/"))
    }

    // ---- ShowSST on the recorded RRR cassette (ShowsstOneTouchApkTest, ShowsstSelfHealingTest) --------------

    private fun showsst(local: Interceptor): Pair<EngineResult, List<String>> {
        val dir = StepPartsReplay.dir("w4-showsst/cases/base-rrr")
        assumeTrue("no showsst cassette", dir != null)
        val c = StepPartsReplay.Cassette(File(dir, "cassette.json.gz"))
        val rp = StepPartsReplay.Replay(c, local)
        val r = try { runBlocking { JsonSourceEngine(rp.client, deps).resolve(AppServersReplay.record("showsst"), c.title) } }
            catch (e: Throwable) { EngineResult.Failed(null, false, null, "threw $e") }
        return r to rp.requests.toList()
    }
    private fun api(u: okhttp3.HttpUrl) = u.host.endsWith("vidgold.vip") && u.encodedPath.startsWith("/movie")

    @Test fun `a changed ShowSST answer shape is an error, not not listed`() {
        for (body in listOf("{}", """{"source":{"label":"x"}}""", """{"data":{"url":"u"}}""")) {
            PhasedRun.clearState()
            val (out, _) = showsst(Interceptor { ch -> if (api(ch.request().url)) ok(ch.request(), 200, body) else ch.proceed(ch.request()) })
            println("PORT showsst shape $body -> $out")
            assertTrue("$body: $out", out is EngineResult.Failed)
        }
    }

    @Test fun `every ShowSST mirror down is a failure, not an empty`() {
        val (out, _) = showsst(Interceptor { ch -> if (ch.request().url.host.endsWith("vidgold.vip")) ok(ch.request(), 503, "") else ch.proceed(ch.request()) })
        println("PORT showsst all503 -> $out")
        assertTrue("$out", out is EngineResult.Failed)
    }

    @Test fun `a cancelled ShowSST resolve starts no further request`() = runBlocking {
        val dir = StepPartsReplay.dir("w4-showsst/cases/base-rrr")
        assumeTrue("no showsst cassette", dir != null)
        val c = StepPartsReplay.Cassette(File(dir, "cassette.json.gz"))
        val started = CopyOnWriteArrayList<String>()
        val hold = Interceptor { ch ->
            started += ch.request().url.toString()
            if (api(ch.request().url)) { val t0 = System.currentTimeMillis(); while (!ch.call().isCanceled() && System.currentTimeMillis() - t0 < 10_000) Thread.sleep(5); throw java.io.IOException("Canceled") }
            ch.proceed(ch.request())
        }
        val rp = StepPartsReplay.Replay(c, hold)
        val job = async(kotlinx.coroutines.Dispatchers.IO) { runCatching { JsonSourceEngine(rp.client, deps).resolve(AppServersReplay.record("showsst"), c.title) } }
        val t0 = System.currentTimeMillis()
        while (started.none { api(it.toHttpUrl()) } && System.currentTimeMillis() - t0 < 5_000) delay(10)
        delay(300)
        val before = started.size
        job.cancel()
        delay(2_000)
        println("PORT showsst cancel before=$before after=${started.size} ${started.map { it.takeLast(60) }}")
        assertTrue("a ShowSST ask started", started.any { api(it.toHttpUrl()) })
        assertEquals("no next source or probe after the cancel", before, started.size)
    }
}
