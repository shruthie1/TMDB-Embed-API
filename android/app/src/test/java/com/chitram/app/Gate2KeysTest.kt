package com.chitram.app

import com.chitram.app.engine.Checked
import com.chitram.app.engine.EngineDeps
import com.chitram.app.engine.EngineResult
import com.chitram.app.engine.EngineTitle
import com.chitram.app.engine.JsonSourceEngine
import com.chitram.app.engine.SourceSpec
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import okhttp3.Dns
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.InetAddress

/**
 * Wave 1 gate 2 keys on the device (S/moves/wave1/keys.md K24 to K26): find.retry.per,
 * hosts.timeoutMarksBad and sources.failedError, as Node jsonSource3Check / jsonSource3 / jsonSourceFlow.
 */
class Gate2KeysTest {
    private val t0 = 1_798_250_000_000L
    private val master = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=1280x720\nv.m3u8\n"

    private fun json(source: String) = Json.parseToJsonElement("""
        {"id":"fx3-g2","label":"Fx3G2","type":"json-source","state":"on","surfaces":{"apk":true},"resolveOn":"device","checks":{"runtime":false},"hostRoutes":[],
         "source":{"engine":3,"accepts":{"movie":true,"tv":false,"id":"tmdb"},"base":"https://api.example","playbackHeaders":{},"output":"master",$source}}
    """).jsonObject

    private fun errors(source: String) = (SourceSpec.check(json(source), 3) as? Checked.Invalid)?.errors.orEmpty()
    private fun rec(source: String) = when (val c = SourceSpec.check(json(source), 3)) { is Checked.Ok -> c.record; else -> error("invalid: $c") }

    /** [answer] gives a response, or throws (a reset or a time limit). Several calls to one URL are counted in [seen]. */
    private fun engine(seen: MutableList<String>, now: () -> Long = { t0 }, answer: (String, Int) -> Response.Builder?) = JsonSourceEngine(
        OkHttpClient.Builder()
            .dns(object : Dns {
                override fun lookup(hostname: String): List<InetAddress> = listOf(InetAddress.getByAddress(hostname, byteArrayOf(93, 184.toByte(), 216.toByte(), 34)))
            })
            .addInterceptor { chain ->
                val req = chain.request()
                val u = req.url.toString()
                val n = synchronized(seen) { seen += u; seen.count { it == u } }
                answer(u, n)?.request(req)?.protocol(Protocol.HTTP_1_1)?.message("fake")?.build() ?: throw java.io.IOException("unexpected $u")
            }.build(),
        EngineDeps(imdbOf = { _, _ -> null }, runtimeMinutes = { null }, now = now))

    private fun ok(text: String) = Response.Builder().code(200).body(text.toByteArray().toResponseBody(null))
    private fun status(code: Int) = Response.Builder().code(code).body(ByteArray(0).toResponseBody(null))
    private fun found(id: String, path: String) = ok("""{"data":{"id":"$id","masters":[{"url":"https://media.example/$path/$id.m3u8","lang":"te"}]}}""")

    private val single = """"requestUrls":{"movie":"{base}/m/{tmdb}"},"pick":{"item":"data","titleId":"id"},"fields":{"list":"masters","url":"url","language":"lang"}"""
    private val paged = """"requests":[{"name":"page","url":{"movie":"{base}/m/{tmdb}"}}],"pick":{"item":"data","titleId":"id"},"fields":{"list":"masters","url":"url","language":"lang"}"""

    // ---- K24 find.retry.per ----------------------------------------------------------------------

    @Test fun retryPerIsChecked() {
        assertTrue(errors("""$single,"find":{"retry":{"on":"reset","times":1,"per":"each"}}""").toString(),
            "source.find.retry.per: 'request', 'hop' or absent" in errors("""$single,"find":{"retry":{"on":"reset","times":1,"per":"each"}}"""))
        assertTrue("source.find.retry.per: 'hop' only with hosts.followMove" in errors("""$single,"find":{"retry":{"on":"reset","times":1,"per":"hop"}}"""))
        assertEquals(emptyList<String>(), errors("""$single,"find":{"retry":{"on":"reset","times":1,"per":"request"}}"""))
        assertEquals(emptyList<String>(), errors("""$paged,"hosts":{"followMove":{}},"find":{"retry":{"on":"reset","times":1,"per":"hop"}}"""))
    }

    private fun hopAnswers(u: String, n: Int): Response.Builder? = when (u) {
        "https://api.example/m/9401" -> Response.Builder().code(302).header("Location", "https://api.example/w/9401").body(ByteArray(0).toResponseBody(null))
        "https://api.example/w/9401" -> if (n == 1) throw java.io.IOException("Connection reset") else found("9401", "h")
        "https://media.example/h/9401.m3u8" -> ok(master)
        else -> null
    }

    @Test fun retryPerHopReadsOnlyTheHopThatReset() = runBlocking {
        val seen = mutableListOf<String>()
        val r = rec("""$paged,"hosts":{"followMove":{}},"find":{"retry":{"on":"reset","times":1,"delayMs":0,"per":"hop"}}""")
        val a = engine(seen, answer = ::hopAnswers).resolve(r, EngineTitle("movie", 9401))
        assertTrue("$a", a is EngineResult.Rows && a.rows.size == 1)
        assertEquals(listOf("https://api.example/m/9401", "https://api.example/w/9401", "https://api.example/w/9401", "https://media.example/h/9401.m3u8"), seen)
    }

    @Test fun retryPerRequestStartsTheChainAgain() = runBlocking {
        val seen = mutableListOf<String>()
        val r = rec("""$paged,"hosts":{"followMove":{}},"find":{"retry":{"on":"reset","times":1,"delayMs":0}}""")
        val a = engine(seen, answer = ::hopAnswers).resolve(r, EngineTitle("movie", 9401))
        assertTrue("$a", a is EngineResult.Rows)
        assertEquals(listOf("https://api.example/m/9401", "https://api.example/w/9401", "https://api.example/m/9401", "https://api.example/w/9401",
            "https://media.example/h/9401.m3u8"), seen)
    }

    // ---- K25 hosts.timeoutMarksBad ---------------------------------------------------------------

    @Test fun timeoutMarksBadIsChecked() {
        assertTrue("source.hosts.timeoutMarksBad: true or absent" in errors("""$single,"hosts":{"relays":{"list":["https://r1.example"]},"timeoutMarksBad":false}"""))
        assertTrue("source.hosts.timeoutMarksBad: only with hosts.relays" in errors("""$single,"hosts":{"timeoutMarksBad":true}"""))
        assertEquals(emptyList<String>(), errors("""$single,"hosts":{"relays":{"list":["https://r1.example"]},"timeoutMarksBad":true}"""))
    }

    /** Title 9411: the master host times out, the relay works. Title 9412: the relay fails; is the master host asked? */
    private fun secondTitle(on: Boolean): List<String> = runBlocking {
        val seen = mutableListOf<String>()
        var now = t0
        val r = rec("""$single,"hosts":{"relays":{"list":["https://r1.example"]}${if (on) ""","timeoutMarksBad":true""" else ""}}""")
        val e = engine(seen, now = { now }) { u, _ ->
            when (u) {
                "https://api.example/m/9411" -> found("9411", "t")
                "https://media.example/t/9411.m3u8" -> throw java.io.InterruptedIOException("timeout")
                "https://r1.example/t/9411.m3u8" -> ok(master)
                "https://api.example/m/9412" -> found("9412", "t")
                "https://r1.example/t/9412.m3u8" -> status(500)
                "https://media.example/t/9412.m3u8" -> ok(master)
                else -> null
            }
        }
        val a = e.resolve(r, EngineTitle("movie", 9411))
        assertTrue("$a", a is EngineResult.Rows && a.rows.single().url == "https://r1.example/t/9411.m3u8")
        now = t0 + 10_000
        seen.clear()
        val b = e.resolve(r, EngineTitle("movie", 9412))
        if (on) assertEquals("Fx3G2 master HTTP 500", (b as EngineResult.Failed).message)
        else assertTrue("$b", b is EngineResult.Rows)
        seen
    }

    @Test fun timeoutMarksBadMarksTheTimedOutHost() {
        assertEquals(listOf("https://api.example/m/9412", "https://r1.example/t/9412.m3u8"), secondTitle(on = true))
    }

    @Test fun withoutTimeoutMarksBadATimeoutMarksNothing() {
        assertEquals(listOf("https://api.example/m/9412", "https://r1.example/t/9412.m3u8", "https://media.example/t/9412.m3u8"), secondTitle(on = false))
    }

    // ---- K26 sources.failedError -----------------------------------------------------------------

    @Test fun failedErrorIsChecked() {
        assertTrue("source.sources.failedError: 'generic' or absent" in errors("""$single,"sources":{"mode":"inTurn","failedError":"plain"}"""))
        assertEquals(emptyList<String>(), errors("""$single,"sources":{"mode":"inTurn","failedError":"generic"}"""))
    }

    private fun failed(generic: Boolean, relayAnswer: Int): EngineResult.Failed = runBlocking {
        val r = rec("""$single,"hosts":{"relays":{"list":["https://r1.example"]}},"sources":{"mode":"inTurn"${if (generic) ""","failedError":"generic"""" else ""}}""")
        engine(mutableListOf()) { u, _ ->
            when (u) {
                "https://api.example/m/9421" -> found("9421", "g")
                "https://media.example/g/9421.m3u8" -> status(403)
                "https://r1.example/g/9421.m3u8" -> status(relayAnswer)
                else -> null
            }
        }.resolve(r, EngineTitle("movie", 9421)) as EngineResult.Failed
    }

    @Test fun failedErrorGenericGivesOnePlainError() {
        val g = failed(generic = true, relayAnswer = 404)
        assertEquals("Fx3G2 has no verified playable source", g.message)
        assertNull(g.status); assertTrue(!g.throttled)
        // Absent: the failure itself.
        val plain = failed(generic = false, relayAnswer = 404)
        assertEquals("Fx3G2 master HTTP 404", plain.message)
        assertEquals(404, plain.status)
    }

    @Test fun failedErrorGenericKeepsTheHost429() {
        val h = failed(generic = true, relayAnswer = 429)
        assertEquals("Fx3G2 master HTTP 429", h.message)
        assertEquals(429, h.status); assertTrue(!h.throttled)
    }
}
