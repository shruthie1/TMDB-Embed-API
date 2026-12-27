package com.chitram.app

import com.chitram.app.engine.Capabilities
import com.chitram.app.engine.Checked
import com.chitram.app.engine.EngineDeps
import com.chitram.app.engine.EngineResult
import com.chitram.app.engine.EngineTitle
import com.chitram.app.engine.JsonSourceEngine
import com.chitram.app.engine.PageScript
import com.chitram.app.engine.RelayHosts
import com.chitram.app.engine.SourceSpec
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import okhttp3.Dns
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.InetAddress

/**
 * Engine 3 repair decisions R1-R20 (framework/engine3/SPEC.md section 10) on the device.
 * Tests named rN failed before the repair; tests named dN prove a review claim does not hold in Kotlin.
 */
class Engine3FixTest {
    private val master = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1400000,RESOLUTION=1280x720\n720/index.m3u8\n"

    private fun json(source: String, runtime: Boolean = false, pick: String = """{"item":"data","titleId":"id"}""") = Json.parseToJsonElement("""
        {"id":"fx3-f","label":"Fx3F","type":"json-source","state":"on","surfaces":{"apk":true},"resolveOn":"device","checks":{"runtime":$runtime},"hostRoutes":[],
         "source":{"engine":3,"accepts":{"movie":true,"tv":false,"id":"tmdb"},"base":"https://api.example","playbackHeaders":{},
           "pick":$pick,"output":"master","fields":{"list":"masters","url":"url","language":"lang"},$source}}
    """).jsonObject

    private fun errors(source: String, pick: String = """{"item":"data","titleId":"id"}""") =
        (SourceSpec.check(json(source, pick = pick), 3) as? Checked.Invalid)?.errors.orEmpty()

    private fun rec(source: String, runtime: Boolean = false, pick: String = """{"item":"data","titleId":"id"}""") =
        when (val c = SourceSpec.check(json(source, runtime, pick), 3)) { is Checked.Ok -> c.record; else -> error("invalid: $c") }

    private class Seen(val url: String, val method: String, val body: String?, val headers: Map<String, String>)

    /** Every host is public; [answer] serves the request or null = unexpected (an IOException). */
    private fun client(seen: MutableList<Seen>, answer: (Seen) -> Response.Builder?): OkHttpClient = OkHttpClient.Builder()
        .dns(object : Dns {
            override fun lookup(hostname: String): List<InetAddress> = listOf(InetAddress.getByAddress(hostname, byteArrayOf(93, 184.toByte(), 216.toByte(), 34)))
        })
        .addInterceptor { chain ->
            val req = chain.request()
            val s = Seen(req.url.toString(), req.method, req.body?.let { b -> Buffer().also { b.writeTo(it) }.readUtf8() },
                req.headers.names().associateWith { req.header(it)!! })
            synchronized(seen) { seen += s }
            answer(s)?.request(req)?.protocol(Protocol.HTTP_1_1)?.message("fake")?.build() ?: throw java.io.IOException("unexpected ${s.url}")
        }.build()

    private fun ok(text: String) = Response.Builder().code(200).body(text.toByteArray().toResponseBody(null))
    private fun status(code: Int) = Response.Builder().code(code).body(ByteArray(0).toResponseBody(null))
    private fun moved(code: Int, to: String) = status(code).header("Location", to)

    private fun deps(runtime: Int? = null) = EngineDeps(imdbOf = { _, _ -> null }, runtimeMinutes = { runtime }, now = { 1_798_250_000_000L })

    // ---- R1, R2, R3: validation ---------------------------------------------------------------

    @Test fun r1HooksPickRefusesThePickBoundKeys() {
        val e = errors(""""requestUrls":{"movie":"{base}/m/{tmdb}"},"hooks":{"pick":"anyPick"},"pageProof":{"idOnPage":{"path":"id"}},"lengthProof":{"pageRuntime":["rt"]}""",
            pick = """{"item":"data","answerOk":"ok"}""")
        for (p in listOf("source.pick.answerOk", "source.pageProof.idOnPage", "source.lengthProof.pageRuntime"))
            assertTrue("$p in $e", "$p: not with hooks.pick" in e)
    }

    @Test fun r2HooksExtractRefusesScriptExtract() {
        val e = errors(""""requests":[{"name":"page","url":{"movie":"{base}/m/{tmdb}"},"extract":{"from":"script","names":{"play":"PLAY"}}}],"hooks":{"extract":"anyExtract"}""")
        assertTrue("$e", "source.requests.0.extract: not with hooks.extract" in e)
    }

    private val search = """"requests":[{"name":"search","url":{"movie":"{base}/s?q={title}"},"take":{"id":"id"}},{"name":"page","url":{"movie":"{base}/m/{v.id}"}}]"""

    @Test fun r3SplitSidesAreRefused() {
        val e = errors("""$search,"find":{"titleSearch":{"step":"search","list":"items","title":"name"},"on":"device"},"pageProof":{"sameTitle":{},"on":"server"}""")
        assertTrue("$e", "source.find.titleSearch: needs pageProof.sameTitle on the same side" in e)
        assertTrue("$e", "source.pageProof.sameTitle: needs find.titleSearch on the same side" in e)
        val same = errors("""$search,"find":{"titleSearch":{"step":"search","list":"items","title":"name"},"on":"server"},"pageProof":{"sameTitle":{},"on":"server"}""")
        assertTrue("$same", same.none { it.contains("same side") })
        val heal = errors(""""requests":[{"name":"page","url":{"movie":"{base}/m/{tmdb}"}}],"hosts":{"followMove":{},"on":"device"},"heal":{"redirectMove":{}}""")
        assertTrue("$heal", "source.heal.redirectMove: needs hosts.followMove on a side that includes the server" in heal)
    }

    // ---- R6: a move with no proof serves this title only ----------------------------------------

    private val page = """"requests":[{"name":"page","url":{"movie":"{base}/m/{tmdb}"}}],"hosts":{"followMove":{}}"""

    private fun moveSite(seen: MutableList<Seen>, variant: String? = null) = client(seen) { s ->
        val u = s.url
        when {
            u.startsWith("https://api.example/m/") -> moved(301, u.replace("api.example", "api.net"))
            u.startsWith("https://api.net/m/") -> { val id = u.substringAfterLast('/'); ok("""{"data":{"id":"$id","masters":[{"url":"https://media.example/a/$id.m3u8","lang":"te"}]}}""") }
            u.endsWith(".m3u8") && u.contains("/720/") -> variant?.let { ok(it) }
            u.startsWith("https://media.example/a/") -> ok(master)
            else -> null
        }
    }

    @Test fun r6AMoveProvedOnlyByUnknownRuntimeServesThisTitleOnly() = runBlocking {
        val r0 = rec(page, runtime = true, pick = """{"item":"data"}""")
        val seen = mutableListOf<Seen>()
        val engine = JsonSourceEngine(moveSite(seen), deps(runtime = null))
        val a = engine.resolve(r0, EngineTitle("movie", 9801))
        assertTrue("$a", a is EngineResult.Rows)
        seen.clear()
        engine.resolve(r0, EngineTitle("movie", 9802))
        assertEquals("https://api.example/m/9802", seen.first().url)
    }

    @Test fun r6AMoveProvedByFullLengthIsKept() = runBlocking {
        val r0 = rec(page, runtime = true, pick = """{"item":"data"}""")
        val seen = mutableListOf<Seen>()
        val engine = JsonSourceEngine(moveSite(seen, variant = "#EXTM3U\n#EXTINF:3600,\na.ts\n#EXTINF:3600,\nb.ts\n#EXT-X-ENDLIST\n"), deps(runtime = 120))
        val a = engine.resolve(r0, EngineTitle("movie", 9803))
        assertTrue("$a", a is EngineResult.Rows)
        seen.clear()
        engine.resolve(r0, EngineTitle("movie", 9804))
        assertEquals("https://api.net/m/9804", seen.first().url)
    }

    @Test fun r6AMoveProvedByIdIsKept() = runBlocking {
        val r0 = rec(page)
        val seen = mutableListOf<Seen>()
        val engine = JsonSourceEngine(moveSite(seen), deps())
        assertTrue(engine.resolve(r0, EngineTitle("movie", 9805)) is EngineResult.Rows)
        seen.clear()
        engine.resolve(r0, EngineTitle("movie", 9806))
        assertEquals("https://api.net/m/9806", seen.first().url)
    }

    // ---- R7: our own time limit never marks a host bad -------------------------------------------

    @Test fun r7ATimedOutHostIsNotMarkedBad() = runBlocking {
        val r0 = rec(""""requestUrls":{"movie":"{base}/m/{tmdb}"},"hosts":{"relays":{"list":["https://r2.example"]}}""")
        val seen = mutableListOf<Seen>()
        val engine = JsonSourceEngine(client(seen) { s ->
            val u = s.url
            when {
                u.startsWith("https://api.example/m/") -> { val id = u.substringAfterLast('/'); ok("""{"data":{"id":"$id","masters":[{"url":"https://media.example/a/$id.m3u8","lang":"te"}]}}""") }
                u == "https://media.example/a/9901.m3u8" -> throw java.io.InterruptedIOException("timeout")
                u == "https://r2.example/a/9901.m3u8" -> status(404)
                u == "https://media.example/a/9902.m3u8" -> status(404)
                u == "https://r2.example/a/9902.m3u8" -> ok(master)
                else -> null
            }
        }, deps())
        assertTrue(engine.resolve(r0, EngineTitle("movie", 9901)) is EngineResult.Failed)
        // media.example timed out (our limit): still healthy; r2 answered 404: bad, so title 2 asks media.example only.
        seen.clear()
        engine.resolve(r0, EngineTitle("movie", 9902))
        assertTrue(seen.map { it.url }.toString(), seen.none { it.url.startsWith("https://r2.example") })
    }

    // ---- R8: a repeat mark keeps the later end -------------------------------------------------

    @Test fun r8ARepeatBadHostMarkNeverShortens() {
        val st = Capabilities.State("x")
        RelayHosts.markBad(st, "https://h.example", 86_400_000, 0)
        RelayHosts.markBad(st, "https://h.example", 60_000, 0)
        assertEquals(86_400_000L, st.badHosts["https://h.example"])
    }

    @Test fun r8ARepeatCoolDownNeverShortens() {
        val st = Capabilities.State("x")
        Capabilities.coolDownSet(st, listOf("https://a.example"), 3600, 86_400, 0)
        Capabilities.coolDownSet(st, listOf("https://a.example"), 5, 86_400, 0)
        assertEquals(3600L, Capabilities.coolDownLeft(st, "https://a.example", 0))
    }

    // ---- R13, R20: script assignment, relay host check -------------------------------------------

    @Test fun r13ScriptTakesTheFirstAssignmentNotAComparison() {
        val text = """if (window.PLAY == "a" || window.PLAY === "b") {} window.PLAY = "real";"""
        assertEquals(JsonPrimitive("real"), PageScript.values(text, mapOf("play" to "PLAY"))["play"])
    }

    @Test fun r20AHomeRelayIsRefused() {
        assertNull(RelayHosts.publicOrigin("https://cdn.home"))
        assertEquals(emptyList<String>(), RelayHosts.relayOrigins(JsonArray(listOf(JsonPrimitive("https://cdn.home"))), 3))
    }

    // ---- claims that do not hold in Kotlin (pass before and after) ---------------------------------

    @Test fun d1FollowMovePost302SameOriginContinuesAsGetWithNoBody() = runBlocking {
        val r0 = rec(""""requests":[{"name":"page","method":"POST","url":{"movie":"{base}/api"},"body":{"type":"form","fields":{"q":"rrr"}}}],"hosts":{"followMove":{}}""")
        val seen = mutableListOf<Seen>()
        JsonSourceEngine(client(seen) { s ->
            when (s.url) {
                "https://api.example/api" -> moved(302, "/next")
                "https://api.example/next" -> ok("""{"data":{"id":"9811","masters":[{"url":"https://media.example/a/1.m3u8","lang":"te"}]}}""")
                "https://media.example/a/1.m3u8" -> ok(master)
                else -> null
            }
        }, deps()).resolve(r0, EngineTitle("movie", 9811))
        val next = seen.first { it.url == "https://api.example/next" }
        assertEquals("GET", next.method)
        assertNull(next.body)
    }

    @Test fun d2NoDeviceRecordCanCarryACookieOrSecretHeader() {
        val step = { h: String -> """"requests":[{"name":"page","url":{"movie":"{base}/m/{tmdb}"},"headers":{$h}}],"hosts":{"followMove":{}}""" }
        assertTrue(errors(step(""""Cookie":"cf=1"""")).any { it.startsWith("source.requests.0.headers.Cookie:") })
        assertTrue(errors(step(""""X-Token":"abc"""")).any { it.startsWith("source.requests.0.headers.X-Token:") })
    }

    @Test fun d3APost307ToACandidateIsRefused() = runBlocking {
        val r0 = rec(""""requests":[{"name":"page","method":"POST","url":{"movie":"{base}/m/{tmdb}"},"body":{"type":"form","fields":{"q":"rrr"}}}],"hosts":{"followMove":{}}""")
        val seen = mutableListOf<Seen>()
        val r = JsonSourceEngine(client(seen) { s -> if (s.url == "https://api.example/m/9812") moved(307, "https://api.net/m/9812") else null }, deps())
            .resolve(r0, EngineTitle("movie", 9812))
        assertTrue("$r", r is EngineResult.Failed && r.message.contains("resend the request body"))
        assertTrue(seen.none { it.url.startsWith("https://api.net") })
    }

    @Test fun d4RetryRepeatsTheWholeChainFromTheStepUrl() = runBlocking {
        val r0 = rec(""""requests":[{"name":"page","url":{"movie":"{base}/api"}}],"hosts":{"followMove":{}},"find":{"retry":{"on":"reset","times":1,"delayMs":0}}""")
        val seen = mutableListOf<Seen>()
        var resets = 0
        JsonSourceEngine(client(seen) { s ->
            when (s.url) {
                "https://api.example/api" -> moved(302, "/next")
                "https://api.example/next" -> if (resets++ == 0) throw java.io.IOException("Connection reset")
                    else ok("""{"data":{"id":"9813","masters":[{"url":"https://media.example/a/1.m3u8","lang":"te"}]}}""")
                "https://media.example/a/1.m3u8" -> ok(master)
                else -> null
            }
        }, deps()).resolve(r0, EngineTitle("movie", 9813))
        assertEquals(listOf("/api", "/next", "/api", "/next"), seen.filter { it.url.startsWith("https://api.example") }.map { it.url.removePrefix("https://api.example") })
    }

    @Test fun d6ARelay503IsNotAThrottleTheNextRelayIsAsked() = runBlocking {
        val r0 = rec(""""requestUrls":{"movie":"{base}/m/{tmdb}"},"statuses":{"throttled":[429,503]},"hosts":{"relays":{"list":["https://r2.example","https://r3.example"]}}""")
        val seen = mutableListOf<Seen>()
        val r = JsonSourceEngine(client(seen) { s ->
            when (s.url) {
                "https://api.example/m/9814" -> ok("""{"data":{"id":"9814","masters":[{"url":"https://media.example/a/1.m3u8","lang":"te"}]}}""")
                "https://media.example/a/1.m3u8" -> status(404)
                "https://r2.example/a/1.m3u8" -> status(503)
                "https://r3.example/a/1.m3u8" -> ok(master)
                else -> null
            }
        }, deps()).resolve(r0, EngineTitle("movie", 9814))
        assertTrue("$r", r is EngineResult.Rows && r.rows.single().url == "https://r3.example/a/1.m3u8")
    }

    @Test fun d9ACandidateNotListedStatusIsAnError() = runBlocking {
        val r0 = rec(""""requests":[{"name":"page","url":{"movie":"{base}/m/{tmdb}"}}],"statuses":{"notListed":[404,410]},"hosts":{"followMove":{}}""")
        val r = JsonSourceEngine(client(mutableListOf()) { s ->
            when (s.url) {
                "https://api.example/m/9815" -> moved(301, "https://api.net/m/9815")
                "https://api.net/m/9815" -> status(410)
                else -> null
            }
        }, deps()).resolve(r0, EngineTitle("movie", 9815))
        assertTrue("$r", r is EngineResult.Failed && r.message.contains("HTTP 410"))
    }

    @Test fun d10RelaysAreFilteredBeforeTheCut() {
        val list = JsonArray(List(16) { JsonPrimitive("http://bad$it.example") } + JsonPrimitive("https://good.example"))
        assertEquals(listOf("https://good.example"), RelayHosts.relayOrigins(list, 3))
    }

    @Test fun d12AHedgeLoserIsCancelledAndAsksNoMore() = runBlocking {
        val fire = CompletableDeferred<Unit>()
        val second = CompletableDeferred<Unit>()
        val asked = mutableListOf<String>()
        val out = Capabilities.runSources("hedge", 2, 100, { i ->
            if (i == 0) { fire.complete(Unit); second.await(); EngineResult.Rows(emptyList()) }
            else { asked += "first"; second.complete(Unit); awaitCancellation() }
        }, wait = { fire.await() })
        assertEquals(listOf("first"), asked)
        assertNull(out[1])
    }

    /**
     * SPEC 2.11 hedge "the rest start together" with SPEC 10 R9: every source that starts together
     * sends its first request before a winner is taken; the cancel stops only later requests.
     * [io] stands in for the request thread pool: a source's request runs in withContext(io).
     * Source 2 answers before source 3's request has left: the race a busy device can hit.
     */
    @Test fun d13EveryHedgeSourceThatStartsAsksOnceEvenWhenAnotherWinsAtOnce() = runBlocking {
        val loop = coroutineContext[kotlin.coroutines.ContinuationInterceptor] as kotlinx.coroutines.CoroutineDispatcher
        val io = object : kotlinx.coroutines.CoroutineDispatcher() {
            override fun dispatch(context: kotlin.coroutines.CoroutineContext, block: Runnable) = loop.dispatch(context, block)
        }
        val asked = java.util.Collections.synchronizedList(mutableListOf<Int>())
        val out = Capabilities.runSources("hedge", 3, 5000, { i ->
            if (i == 1) asked += i else kotlinx.coroutines.withContext(io) { asked += i }
            when (i) {
                0 -> EngineResult.NotListed()
                1 -> EngineResult.Rows(emptyList())
                else -> awaitCancellation()
            }
        }, wait = { CompletableDeferred<Unit>().await() }, io = io)
        assertEquals(listOf(0, 1, 2), asked.sorted())
        assertTrue(out[1] is EngineResult.Rows)
        assertNull(out[2])
    }

    /** Round 2: in hedge mode a provider throttle from source 1 cancels the sources the timer already started. */
    @Test fun r2HedgeThrottleFromSourceOneCancelsStartedSources() = runBlocking {
        val fire = CompletableDeferred<Unit>()
        val started = CompletableDeferred<Unit>()
        val out = kotlinx.coroutines.withTimeoutOrNull(5000) {
            Capabilities.runSources("hedge", 2, 100, { i ->
                if (i == 0) { fire.complete(Unit); started.await(); EngineResult.Failed(429, true, 30_000, "X throttled", null) }
                else { started.complete(Unit); awaitCancellation() }
            }, wait = { fire.await() })
        }
        assertTrue("run ended: a started source was not cancelled", out != null)
        assertTrue(out!![0] is EngineResult.Failed && (out[0] as EngineResult.Failed).throttled)
        assertNull(out[1])
    }

    /** Round 2: a provider throttle from a later hedge source cancels the sources after it. */
    @Test fun r2HedgeThrottleFromALaterSourceCancelsTheRest() = runBlocking {
        val fire = CompletableDeferred<Unit>()
        val out = kotlinx.coroutines.withTimeoutOrNull(5000) {
            Capabilities.runSources("hedge", 3, 100, { i ->
                when (i) {
                    0 -> { fire.complete(Unit); EngineResult.NotListed() }
                    1 -> EngineResult.Failed(429, true, 30_000, "X throttled", null)
                    else -> awaitCancellation()
                }
            }, wait = { fire.await() })
        }
        assertTrue("run ended: source 3 was not cancelled", out != null)
        assertTrue(out!![1] is EngineResult.Failed && (out[1] as EngineResult.Failed).throttled)
        assertNull(out[2])
    }
}
