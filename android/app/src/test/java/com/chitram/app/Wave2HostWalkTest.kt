package com.chitram.app

import com.chitram.app.engine.Checked
import com.chitram.app.engine.EngineDeps
import com.chitram.app.engine.EngineRecord
import com.chitram.app.engine.EngineResult
import com.chitram.app.engine.EngineTitle
import com.chitram.app.engine.JsonSourceEngine
import com.chitram.app.engine.SourceSpec
import com.chitram.app.resolve.VidriftResolver
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Review 4 F5, F6 and the relay cancel check: the served vidrift record on the app engine against
 * today's VidriftResolver on the same fake hosts. The first page host hangs (answers only when its
 * call is cancelled); the second host answers.
 */
class Wave2HostWalkTest {
    private val net = "https://embed.vidrift.net"
    private val inn = "https://embed.vidrift.in"

    private fun served(): JsonObject = Json.parseToJsonElement(Wave1Replay.resource("wave2/vidrift.served.json")).jsonObject
    private fun record(): EngineRecord = (SourceSpec.check(served()) as Checked.Ok).record

    private fun master(lang: String) = "#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"Audio\",DEFAULT=YES,LANGUAGE=\"$lang\",URI=\"a.m3u8\"\n" +
        "#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1920x1080,AUDIO=\"a\"\nv1080.m3u8\n"
    private fun page(id: Long) = """<html><script>var embedMeta = {"orionStreams":[{"name":"Orion · Telugu","url":"/orion/0123456789abcdef$id/master.m3u8","type":"hls"}]};</script></html>"""

    /** Blocks until OkHttp cancels the call (step time limit, budget end or a cancel), at most 30 s. */
    private fun hang(chain: okhttp3.Interceptor.Chain): Nothing {
        val t0 = System.currentTimeMillis()
        while (!chain.call().isCanceled() && System.currentTimeMillis() - t0 < 30_000) Thread.sleep(5)
        throw java.io.IOException("Canceled")
    }

    /** Pages on [hungPages] hang; masters on [hungMasters] hang while [mastersHang] says so. Every URL asked goes to the list. */
    private fun client(asked: MutableList<String>, hungPages: Set<String>, hungMasters: Set<String> = emptySet(), mastersHang: () -> Boolean = { true }): OkHttpClient =
        OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request(); val u = req.url.toString()
            synchronized(asked) { asked += u }
            val origin = "${req.url.scheme}://${req.url.host}"
            val (code, body) = when {
                u.contains("/embed/movie/") -> if (origin in hungPages) hang(chain) else 200 to page(u.substringAfterLast('/').toLong())
                u.contains("/orion/") -> if (origin in hungMasters && mastersHang()) hang(chain) else 200 to master("te")
                else -> 404 to "no"
            }
            Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(code).message("fake").body(body.toByteArray().toResponseBody(null)).build()
        }.build()

    private fun deps() = EngineDeps(imdbOf = { _, _ -> null }, runtimeMinutes = { null }, now = System::currentTimeMillis, titleInfo = { _, _ -> null })
    private fun pageHosts(asked: List<String>) = asked.filter { it.contains("/embed/") }.map { it.substringBefore("/embed/") }

    class Took(val rows: Int, val ms: Long, val pages: List<String>)

    /** F5: the served record carries the limits today's resolver uses (15 s budget, 5 s per step). */
    @Test fun servedRecordKeepsTodaysTimeLimits() {
        val l = record().limits
        assertEquals("budget", VidriftResolver.BUDGET_MS, l.budgetMs)
        assertEquals("page step", VidriftResolver.PAGE_STEP_MS, l.stepTimeoutMs)
        assertEquals("master step", VidriftResolver.MASTER_STEP_MS, l.stepTimeoutMs)
    }

    /**
     * F5 + F6: the first page host hangs. Title 1 waits one step there on both paths; title 2 starts on
     * the host that worked (today's healed host), so it asks the hung host no more and is quick.
     */
    @Test fun hungFirstHostMatchesTodaysResolver() {
        val oldRuns = run {
            VidriftResolver.resetHeal()
            val asked = mutableListOf<String>()
            val v = VidriftResolver(client(asked, setOf(net)))
            (1L..2L).map { id ->
                asked.clear()
                val t0 = System.currentTimeMillis()
                val rows = runBlocking { v.resolveAll("movie", 9500 + id, 0, 0) }
                Took(rows.size, System.currentTimeMillis() - t0, pageHosts(asked))
            }.also { VidriftResolver.resetHeal() }
        }
        val newRuns = run {
            val asked = mutableListOf<String>()
            val e = JsonSourceEngine(client(asked, setOf(net)), deps())
            val rec = record()
            (1L..2L).map { id ->
                asked.clear()
                val t0 = System.currentTimeMillis()
                val r = runBlocking { e.resolve(rec, EngineTitle("movie", 9500 + id)) }
                Took((r as? EngineResult.Rows)?.rows?.size ?: -1, System.currentTimeMillis() - t0, pageHosts(asked))
            }
        }
        val report = (oldRuns.indices).joinToString("\n") { i ->
            "title ${i + 1}: old ${oldRuns[i].rows} rows ${oldRuns[i].ms} ms ${oldRuns[i].pages}; new ${newRuns[i].rows} rows ${newRuns[i].ms} ms ${newRuns[i].pages}"
        }
        println("[wave2-hostwalk]\n$report")
        assertEquals("today's resolver: title 1 hung host then .in, title 2 .in only\n$report", listOf(listOf(net, inn), listOf(inn)), oldRuns.map { it.pages })
        assertEquals("rows\n$report", oldRuns.map { it.rows }, newRuns.map { it.rows })
        assertEquals("page host order\n$report", oldRuns.map { it.pages }, newRuns.map { it.pages })
        // Title 1 waits one 5 s step on the hung host, not 10 s.
        assertTrue("title 1 waited ${newRuns[0].ms} ms\n$report", newRuns[0].ms in 4_500..8_000)
        assertTrue("title 2 waited ${newRuns[1].ms} ms\n$report", newRuns[1].ms < 2_000)
    }

    /** A host that answers again later is still the first choice once the healed host is the record's first host. */
    @Test fun aWinOnTheFirstHostClearsTheMemory() {
        val asked = mutableListOf<String>()
        var hung = true
        val e = JsonSourceEngine(OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request(); val u = req.url.toString()
            synchronized(asked) { asked += u }
            val origin = "${req.url.scheme}://${req.url.host}"
            val (code, body) = when {
                u.contains("/embed/movie/") && origin == net && hung -> 503 to ""
                u.contains("/embed/movie/") && origin == inn && !hung -> 503 to ""
                u.contains("/embed/movie/") -> 200 to page(u.substringAfterLast('/').toLong())
                u.contains("/orion/") -> 200 to master("te")
                else -> 404 to "no"
            }
            Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(code).message("fake").body(body.toByteArray().toResponseBody(null)).build()
        }.build(), deps())
        val rec = record()
        val pages = (1L..3L).map { id ->
            if (id == 3L) hung = false
            asked.clear()
            runBlocking { e.resolve(rec, EngineTitle("movie", 9510 + id)) }
            pageHosts(asked)
        }
        // 1: .net fails, .in wins (remembered). 2: .in first. 3: .in fails, .net wins (memory cleared).
        assertEquals(listOf(listOf(net, inn), listOf(inn), listOf(inn, net)), pages)
    }

    /**
     * Review 4 cancel check: the viewer leaves while a relay master read hangs. The cancel must not
     * mark that host bad: the next title asks the same host first.
     */
    @Test fun viewerLeavingDoesNotMarkTheRelayHostBad() = runBlocking {
        val asked = mutableListOf<String>()
        var hangMasters = true
        val e = JsonSourceEngine(client(asked, emptySet(), setOf(net)) { hangMasters }, deps())
        val rec = record()
        val job = async { e.resolve(rec, EngineTitle("movie", 9521)) }
        val t0 = System.currentTimeMillis()
        while (synchronized(asked) { asked.none { it.contains("/orion/") } } && System.currentTimeMillis() - t0 < 3_000) delay(10)
        delay(100)
        job.cancel()
        runCatching { job.await() }
        hangMasters = false
        asked.clear()
        val r = e.resolve(rec, EngineTitle("movie", 9522))
        assertTrue("$r", r is EngineResult.Rows)
        val masters = synchronized(asked) { asked.filter { it.contains("/orion/") }.map { it.substringBefore("/orion/") } }
        assertEquals("first master host after a cancel: $asked", net, masters.firstOrNull())
    }
}
