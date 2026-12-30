package com.chitram.app

import com.chitram.app.engine.Checked
import com.chitram.app.engine.EngineDeps
import com.chitram.app.engine.EngineRecord
import com.chitram.app.engine.EngineResult
import com.chitram.app.engine.EngineTitle
import com.chitram.app.engine.JsonSourceEngine
import com.chitram.app.engine.SourceSpec
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CopyOnWriteArrayList

/**
 * VIDOUT's hls catalogue sometimes lists a film page on another site in place of a master
 * (movie/1322273, 2026-12-30: a 200 HTML page). Twin of test/vidoutPageLink.test.js: the title is
 * not listed (not "master has no variants"), the page is never read, and the other folders are asked.
 */
class VidoutPageLinkTest {
    private val cat = "https://raw.githubusercontent.com/Watchout2025/api/refs/heads/main"

    private fun shipped(id: String): EngineRecord {
        val entry = com.chitram.app.data.ShippedEngineRecords.LIST.map { Json.parseToJsonElement(it).jsonObject }.first { (it["id"] as JsonPrimitive).content == id }
        return (SourceSpec.check(entry) as Checked.Ok).record
    }

    private fun run(answers: Map<String, String>, asked: MutableList<String>): EngineResult = runBlocking {
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request()
            val u = req.url.toString()
            asked += u
            val body = answers[u]
            Response.Builder().request(req).protocol(Protocol.HTTP_1_1).message("x").code(if (body == null) 404 else 200)
                .body((body ?: "404: Not Found").toResponseBody("text/plain".toMediaType())).build()
        }.build()
        JsonSourceEngine(client, EngineDeps(imdbOf = { _, _ -> null }, runtimeMinutes = { null }, now = { 1798250000000 }))
            .resolve(shipped("vidout"), EngineTitle("movie", 1322273))
    }

    @Test fun aFilmPageInPlaceOfAMasterIsNotListed() {
        for (link in listOf("https://hdplay4u.net/tt33044571 ", "https://hdplay4u.net/tt33044571\n", "https://other.example/tt33044571/")) {
            val asked = CopyOnWriteArrayList<String>()
            val r = run(mapOf("$cat/hls/movie/1322273" to link, link.trim() to "<!doctype html><html><title>Film page</title></html>"), asked)
            assertTrue("$link: not listed, got $r", r is EngineResult.NotListed)
            assertFalse("$link: the page is not read as a master: $asked", asked.contains(link.trim()))
            assertTrue("$link: the other folders are still asked: $asked", asked.contains("$cat/orion/movie/1322273"))
        }
    }

    @Test fun aRealMasterLinkStillGivesItsRow() {
        val m = "https://cdn.example.com/x/hls3/01/1/a_h/master.txt"
        val r = run(mapOf("$cat/hls/movie/1322273" to "$m\n", m to "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=1280x720\nv.m3u8\n"), CopyOnWriteArrayList())
        assertTrue("rows, got $r", r is EngineResult.Rows)
        assertEquals(1, (r as EngineResult.Rows).rows.size)
    }
}
