package com.chitram.app

import com.chitram.app.data.Ranking
import com.chitram.app.resolve.PlaylistCache
import com.chitram.app.resolve.PlaylistInterceptor
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.TimeUnit

class PeekTimeoutAndTagLanguageTest {
    private val server = MockWebServer().apply { start() }
    // The 10 s body delay outlives the test: MockWebServer gives up on its queue at teardown.
    @After fun stop() { runCatching { server.shutdown() } }

    private fun timeToFail(client: OkHttpClient, type: String): Long {
        server.enqueue(MockResponse().setHeader("Content-Type", type).setBody("x".repeat(1000)).setBodyDelay(10, TimeUnit.SECONDS))
        val t0 = System.nanoTime()
        runCatching { client.newCall(Request.Builder().url(server.url("/range/abc.jpg")).build()).execute().use { it.body!!.bytes() } }
        return (System.nanoTime() - t0) / 1_000_000
    }

    /** A segment whose headers come but whose body never does: one read timeout, not two. */
    @Test fun stalledSegmentFailsAfterOneReadTimeout() {
        val base = OkHttpClient.Builder().readTimeout(1, TimeUnit.SECONDS).build()
        val plain = timeToFail(base, "image/jpeg")
        val intercepted = timeToFail(PlaylistInterceptor.attach(base, PlaylistCache()) { listOf("te") }, "image/jpeg")
        println("[measure] stalled body: plain ${plain} ms, with PlaylistInterceptor ${intercepted} ms")
        assertTrue("plain=$plain intercepted=$intercepted", intercepted < plain + 700)
    }

    @Test fun tagLanguageTable() {
        val tags = listOf("bho", "qaa", "qtz", "und", "mis", "mul", "zxx", "sgn", "tel", "te", "tel-IN", "Audio", "hin", "raj", "mai", "awa", "sat", "kok", "doi", "mni", "Telugu-Hindi", "xx", "en-US", "yue", "cmn", "art", "map", "inc", "dra", "sit", "nai", "aus", "ber")
        val rows = tags.map { t -> "$t -> new=${Ranking.tagLanguage(t)} old=${Ranking.languageLabel(t)?.takeIf { Ranking.languageCode(it) != null }}" }
        rows.forEach { println("[measure] $it") }
        val junk = tags.filter { t -> Ranking.tagLanguage(t)?.let { it.contains("languages", true) || it.contains("uncoded", true) || it.contains("sign", true) } == true }
        assertTrue("collective or non-language codes now named as an audio language: $junk", junk.isEmpty())
    }
}
