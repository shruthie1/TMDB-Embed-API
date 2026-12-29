package com.chitram.app

import com.chitram.app.engine.EngineDeps
import com.chitram.app.engine.EngineResult
import com.chitram.app.engine.EngineTitle
import com.chitram.app.engine.JsonSourceEngine
import com.chitram.app.engine.PhasedRun
import com.chitram.app.engine.TitleFacts
import com.chitram.app.resolve.Resolved
import com.chitram.app.resolve.TmdbNames
import kotlinx.coroutines.runBlocking
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.util.concurrent.CopyOnWriteArrayList

/**
 * Deleted-tests audit, OneTouchTV (ShowsstOneTouchApkTest, OtherNamesTest): the old compiled resolver's
 * search rules, run through JsonSourceEngine with the shipped onetouchtv record on a fake API that
 * encrypts as the site does (AES-CBC, the served key and iv). No live request.
 */
class AppPortOneTouchTest {
    @Before fun fresh() { PhasedRun.clearState() }
    @After fun clear() { PhasedRun.clearState() }

    private val section = AppServersReplay.section("onetouchtv")
    private fun str(f: String) = (section[f] as kotlinx.serialization.json.JsonPrimitive).content
    private fun enc(json: String): String {
        val c = javax.crypto.Cipher.getInstance("AES/CBC/PKCS5Padding")
        c.init(javax.crypto.Cipher.ENCRYPT_MODE, javax.crypto.spec.SecretKeySpec(str("key").toByteArray(), "AES"), javax.crypto.spec.IvParameterSpec(str("iv").toByteArray()))
        return java.util.Base64.getEncoder().encodeToString(c.doFinal("""{"result":$json}""".toByteArray()))
    }

    private inner class Api(val route: (String) -> Pair<Int, String?>) {
        val paths = CopyOnWriteArrayList<String>()
        val client: OkHttpClient = OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request(); val p = req.url.encodedPath + (req.url.encodedQuery?.let { "?$it" } ?: "")
            paths += p
            val (code, json) = route(p)
            Response.Builder().request(req).protocol(Protocol.HTTP_1_1).message("x").code(code)
                .body((if (p.startsWith("/meta/")) json.orEmpty() else json?.let(::enc) ?: "").toResponseBody("text/plain".toMediaType())).build()
        }.build()
    }

    private fun run(api: Api, t: EngineTitle, title: String, year: Int, names: TmdbNames? = null, idOf: Long? = t.tmdbId, imdb: String? = null): EngineResult = runBlocking {
        val deps = EngineDeps(imdbOf = { _, _ -> imdb }, runtimeMinutes = { null }, titleInfo = { _, _ -> title to "$year" },
            config = { i, f -> AppServersReplay.section(i)[f] }, titleIdOf = { _, _, _ -> idOf },
            titleFacts = { _, _ -> TitleFacts(title, year, emptyList(), null) { names } })
        try { JsonSourceEngine(api.client, deps).resolve(AppServersReplay.record("onetouchtv"), t) } catch (e: Throwable) { EngineResult.Failed(null, false, null, "threw $e") }
    }
    private fun rows(r: EngineResult): List<Resolved> = (r as? EngineResult.Rows)?.rows.orEmpty()

    @Test fun `a search 404 goes to the next spelling, not a failure`() {
        val api = Api { p -> when {
            p.startsWith("/vod/search?keyword=B%C4%81hubali") -> 404 to null
            p.startsWith("/vod/search?keyword=Bahubali") -> 200 to """[{"id":"b1","title":"Bahubali: The Beginning","type":"movie","year":"2015"}]"""
            p == "/vod/b1/detail" -> 200 to """{"episodes":[{"episode":"1","playId":"1"}]}"""
            p == "/vod/b1/episode/1" -> 200 to """{"sources":[{"type":"hls","url":"https://cdn.example/b.m3u8","quality":"1080p"}]}"""
            else -> 404 to null
        } }
        val out = run(api, EngineTitle("movie", 256040), "Bāhubali: The Beginning", 2015)
        println("PORT onetouch 404 out=$out paths=${api.paths}")
        assertEquals(listOf("https://cdn.example/b.m3u8"), rows(out).map { it.url })
    }

    @Test fun `Ramayana finds the row by TMDB's other title`() {
        val api = Api { p -> when {
            p.startsWith("/vod/search?keyword=Ramayana") -> 200 to """[{"id":"r2","title":"Ramayana: Rise of a Legend","type":"movie","year":"2026"},{"id":"r1","title":"Ramayana: The Epic","type":"movie","year":"2026"}]"""
            p == "/vod/r2/detail" -> 200 to """{"episodes":[{"episode":"1","playId":"1"}]}"""
            p == "/vod/r2/episode/1" -> 200 to """{"sources":[{"type":"hls","url":"https://cdn.example/r2.m3u8","quality":"1080p"}]}"""
            p == "/vod/r1/detail" -> 200 to """{"episodes":[{"episode":"1","playId":"1"}]}"""
            p == "/vod/r1/episode/1" -> 200 to """{"sources":[{"type":"hls","url":"https://cdn.example/r1.m3u8","quality":"1080p"}]}"""
            else -> 404 to null
        } }
        val names = TmdbNames("Ramayana: Rise of a Legend", listOf("Ramayana: Part One"))
        val out = run(api, EngineTitle("movie", 656908), "Ramayana: Rise of a Legend", 2026, names)
        println("PORT onetouch ramayana out=${rows(out).map { it.url }} $out paths=${api.paths}")
        assertEquals(listOf("https://cdn.example/r2.m3u8"), rows(out).map { it.url })
        assertTrue("never the other film", api.paths.none { it.startsWith("/vod/r1/") })
    }

    @Test fun `a later season uses the absolute episode`() {
        val api = Api { p -> when {
            p.startsWith("/vod/search") -> 200 to """[{"id":"aot","title":"Attack on Titan","type":"anime","year":"2013"}]"""
            p == "/vod/aot/detail" -> 200 to """{"episodes":[{"episode":"27","playId":"27"},{"episode":"2","playId":"2"}]}"""
            p == "/vod/aot/episode/27" -> 200 to """{"sources":[{"type":"hls","url":"https://cdn.example/s2e2.m3u8","quality":"1080p"}]}"""
            p == "/vod/aot/episode/2" -> 200 to """{"sources":[{"type":"hls","url":"https://cdn.example/s1e2.m3u8","quality":"1080p"}]}"""
            p.startsWith("/meta/series/tt2560140") -> 200 to """{"meta":{"videos":[{"season":1,"number":25},{"season":1,"number":1},{"season":2,"number":1},{"season":0,"number":5}]}}"""
            else -> 404 to null
        } }
        val out = run(api, EngineTitle("tv", 1429, 2, 2), "Attack on Titan", 2013, imdb = "tt2560140")
        println("PORT onetouch aot out=${rows(out).map { it.url }} $out paths=${api.paths}")
        assertEquals("S2E2 with season 1 of 25 episodes is absolute episode 27", listOf("https://cdn.example/s2e2.m3u8"), rows(out).map { it.url })
    }
}
