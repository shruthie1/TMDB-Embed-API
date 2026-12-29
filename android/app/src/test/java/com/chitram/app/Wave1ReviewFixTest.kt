package com.chitram.app

import com.chitram.app.engine.Capabilities
import com.chitram.app.engine.Checked
import com.chitram.app.engine.EngineDeps
import com.chitram.app.engine.EngineResult
import com.chitram.app.engine.EngineTitle
import com.chitram.app.engine.JsonSourceEngine
import com.chitram.app.engine.SourceSpec
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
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
 * Wave 1 review fixes on the device (S/moves/wave1/engine-fixes.md, keys.md K15, K16, K12b).
 * Fault 2: gate.coolDown.defaultSec and dailyLimit. Fault 3: the TMDB runtime is never waited
 * for before a master is read. Fault 4: extract.unreadable notListed. Fault 7: firstErrorStops
 * also stops on source 0's wrong film and its own step timeout.
 */
class Wave1ReviewFixTest {
    private val master = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1400000,RESOLUTION=1280x720\n720/index.m3u8\n"
    private val t0 = 1_798_250_000_000L

    private fun json(source: String, tv: Boolean = false, runtime: Boolean = false) = Json.parseToJsonElement("""
        {"id":"fx3-w","label":"Fx3W","type":"json-source","state":"on","surfaces":{"apk":true},"resolveOn":"device","checks":{"runtime":$runtime},"hostRoutes":[],
         "source":{"engine":3,"accepts":{"movie":true,"tv":$tv,"id":"tmdb"},"base":"https://api.example","playbackHeaders":{},"output":"master",$source}}
    """).jsonObject

    private fun errors(source: String, tv: Boolean = false) = (SourceSpec.check(json(source, tv), 3) as? Checked.Invalid)?.errors.orEmpty()
    private fun rec(source: String, tv: Boolean = false, runtime: Boolean = false) =
        when (val c = SourceSpec.check(json(source, tv, runtime), 3)) { is Checked.Ok -> c.record; else -> error("invalid: $c") }

    private fun client(seen: MutableList<String>, answer: (String) -> Response.Builder?): OkHttpClient = OkHttpClient.Builder()
        .dns(object : Dns {
            override fun lookup(hostname: String): List<InetAddress> = listOf(InetAddress.getByAddress(hostname, byteArrayOf(93, 184.toByte(), 216.toByte(), 34)))
        })
        .addInterceptor { chain ->
            val req = chain.request()
            val u = req.url.toString()
            synchronized(seen) { seen += u }
            answer(u)?.request(req)?.protocol(Protocol.HTTP_1_1)?.message("fake")?.build() ?: throw java.io.IOException("unexpected $u")
        }.build()

    private fun ok(text: String) = Response.Builder().code(200).body(text.toByteArray().toResponseBody(null))
    private fun status(code: Int, text: String = "") = Response.Builder().code(code).body(text.toByteArray().toResponseBody(null))

    private val single = """"requestUrls":{"movie":"{base}/m/{tmdb}"},"pick":{"item":"data","titleId":"id"},"fields":{"list":"masters","url":"url","language":"lang"}"""

    // ---- fault 2: gate.coolDown.defaultSec and dailyLimit (K15) ------------------------------------

    @Test fun fault2CoolDownKeysValidation() {
        fun e(cd: String) = errors("""$single,"gate":{"coolDown":$cd}""")
        assertTrue(e("""{"defaultSec":0}""").toString(), "source.gate.coolDown.defaultSec: whole seconds 1 to 86400" in e("""{"defaultSec":0}"""))
        assertTrue("source.gate.coolDown.defaultSec: whole seconds 1 to 86400" in e("""{"defaultSec":86401}"""))
        assertTrue("source.gate.coolDown.defaultSec: whole seconds 1 to 86400" in e("""{"defaultSec":1.5}"""))
        assertTrue("source.gate.coolDown.dailyLimit: true or absent" in e("""{"dailyLimit":"yes"}"""))
        assertTrue("source.gate.coolDown.dailyLimit: true or absent" in e("""{"dailyLimit":false}"""))
        assertTrue("source.gate.coolDown.other: unknown field" in e("""{"other":1}"""))
        assertEquals(emptyList<String>(), e("""{"defaultSec":900,"dailyLimit":true}"""))
        assertEquals(emptyList<String>(), e("""{"maxSec":3600,"defaultSec":1,"dailyLimit":true}"""))
    }

    @Test fun fault2DefaultSecIsTheThrottleWait() = runBlocking {
        val r = rec("""$single,"gate":{"coolDown":{"defaultSec":900}}""")
        val engine = JsonSourceEngine(client(mutableListOf()) { status(429, "Too Many Requests") }, EngineDeps(imdbOf = { _, _ -> null }, runtimeMinutes = { null }, now = { t0 }))
        val a = engine.resolve(r, EngineTitle("movie", 9025))
        assertTrue("$a", a is EngineResult.Failed && a.throttled)
        assertEquals(900_000L, (a as EngineResult.Failed).retryAfterMs)
        // A Retry-After still wins.
        val b = JsonSourceEngine(client(mutableListOf()) { status(429).header("Retry-After", "30") }, EngineDeps(imdbOf = { _, _ -> null }, runtimeMinutes = { null }, now = { t0 }))
            .resolve(r, EngineTitle("movie", 9025))
        assertEquals(30_000L, (b as EngineResult.Failed).retryAfterMs)
    }

    @Test fun fault2DailyLimitWaitsToUtcMidnight() = runBlocking {
        val r = rec("""$single,"gate":{"coolDown":{"defaultSec":900,"dailyLimit":true}}""")
        val engine = JsonSourceEngine(client(mutableListOf()) { status(429, "<html>error code: 1027</html>") }, EngineDeps(imdbOf = { _, _ -> null }, runtimeMinutes = { null }, now = { t0 }))
        val a = engine.resolve(r, EngineTitle("movie", 9025)) as EngineResult.Failed
        val midnight = (t0 / 86_400_000L + 1) * 86_400_000L
        assertEquals((midnight - t0 + 999) / 1000 * 1000, a.retryAfterMs)
    }

    @Test fun fault2RelayHost429IsMarkedForDefaultSec() = runBlocking {
        val r = rec("""$single,"gate":{"coolDown":{"defaultSec":900}},"hosts":{"relays":{"list":["https://r2.example"]}}""")
        var now = t0
        val seen = mutableListOf<String>()
        val engine = JsonSourceEngine(client(seen) { u ->
            when {
                u.startsWith("https://api.example/m/") -> { val id = u.substringAfterLast('/'); ok("""{"data":{"id":"$id","masters":[{"url":"https://media.example/a/$id.m3u8","lang":"te"}]}}""") }
                u == "https://media.example/a/9031.m3u8" -> status(429)
                u.startsWith("https://media.example/a/") || u.startsWith("https://r2.example/a/") -> ok(master)
                else -> null
            }
        }, EngineDeps(imdbOf = { _, _ -> null }, runtimeMinutes = { null }, now = { now }))
        assertTrue(engine.resolve(r, EngineTitle("movie", 9031)) is EngineResult.Failed)
        // 600 s later the host is still marked (old rule 60 s would have freed it): only the relay is asked.
        now = t0 + 600_000
        seen.clear()
        assertTrue(engine.resolve(r, EngineTitle("movie", 9032)) is EngineResult.Rows)
        assertTrue(seen.toString(), seen.none { it.startsWith("https://media.example/") })
    }

    // ---- fault 3: the runtime is never waited for before a master is read -------------------------

    @Test fun fault3MasterIsReadBeforeTheRuntimeAnswers() = runBlocking {
        val r = rec(single, runtime = true)
        val masterAsked = CompletableDeferred<Unit>()
        val engine = JsonSourceEngine(client(mutableListOf()) { u ->
            when {
                u == "https://api.example/m/9041" -> ok("""{"data":{"id":"9041","masters":[{"url":"https://media.example/a/9041.m3u8","lang":"te"}]}}""")
                u == "https://media.example/a/9041.m3u8" -> { masterAsked.complete(Unit); ok(master) }
                u == "https://media.example/a/720/index.m3u8" -> ok("#EXTM3U\n#EXTINF:9780,\na.ts\n#EXT-X-ENDLIST\n")
                else -> null
            }
        }, EngineDeps(imdbOf = { _, _ -> null }, runtimeMinutes = { masterAsked.await(); 163 }, now = { t0 }))
        // A runtime asked first would wait for a master read that never comes: the budget would end with no row.
        val a = withTimeout(20_000) { engine.resolve(r, EngineTitle("movie", 9041)) }
        assertTrue("$a", a is EngineResult.Rows && a.rows.size == 1)
    }

    // ---- follow-up K17: lengthProof.waitInBudget ------------------------------------------------------

    private suspend fun runtimeOrder(lengthProof: String): List<String> {
        val seen = mutableListOf<String>()
        val engine = JsonSourceEngine(client(seen) { u ->
            when (u) {
                "https://api.example/m/9041" -> ok("""{"data":{"id":"9041","masters":[{"url":"https://media.example/a/9041.m3u8","lang":"te"}]}}""")
                "https://media.example/a/9041.m3u8" -> ok(master)
                "https://media.example/a/720/index.m3u8" -> ok("#EXTM3U\n#EXTINF:9780,\na.ts\n#EXT-X-ENDLIST\n")
                else -> null
            }
        }, EngineDeps(imdbOf = { _, _ -> null }, runtimeMinutes = { synchronized(seen) { seen += "runtime" }; 163 }, now = { t0 }))
        val a = withTimeout(20_000) { engine.resolve(rec("$single$lengthProof", runtime = true), EngineTitle("movie", 9041)) }
        assertTrue("$a", a is EngineResult.Rows && a.rows.size == 1)
        return seen
    }

    @Test fun k17WaitInBudgetAsksTheRuntimeBeforeTheMaster() = runBlocking {
        val waited = runtimeOrder(""","lengthProof":{"waitInBudget":true}""")
        assertTrue("$waited", waited.indexOf("runtime") in 0 until waited.indexOf("https://media.example/a/9041.m3u8"))
        // Without it fault 3 holds: the master first.
        val plain = runtimeOrder("")
        assertTrue("$plain", plain.indexOf("runtime") > plain.indexOf("https://media.example/a/9041.m3u8"))
        assertTrue("source.lengthProof.waitInBudget: true or false" in errors("""$single,"lengthProof":{"waitInBudget":"yes"}"""))
    }

    // ---- fault 4: extract.unreadable notListed (K16) -----------------------------------------------

    private fun folders(extract: String, mode: String = "hedge") = """"requests":[{"name":"cat","url":{"movie":"{base}/{v.folder}/m/{tmdb}","tv":"{base}/{v.folder}/tv/{tmdb}/S{season}.json"},"extract":$extract}],
        "pick":{"item":""},"fields":{"url":{"movie":"text","tv":"{episode}"}},"pageProof":{"idInAddress":{}},
        "sources":{"mode":"$mode",${if (mode == "hedge") "\"afterMs\":10000," else ""}"firstErrorStops":true,"askEach":{"as":"folder","list":["hls","orion"],"fromStep":"cat"}}"""

    @Test fun fault4UnreadableValidation() {
        val text = "source.requests.0.extract.unreadable: 'notListed' or 'dropped', only with from 'json' or { movie, tv } with a 'json'"
        assertTrue(errors(folders("""{"from":{"movie":"text","tv":"json"},"unreadable":"skip"}"""), tv = true).toString(),
            text in errors(folders("""{"from":{"movie":"text","tv":"json"},"unreadable":"skip"}"""), tv = true))
        assertTrue(text in errors(folders("""{"from":"text","unreadable":"notListed"}"""), tv = true))
        assertTrue(text in errors(folders("""{"from":{"movie":"text","tv":"text"},"unreadable":"notListed"}"""), tv = true))
        assertEquals(emptyList<String>(), errors(folders("""{"from":{"movie":"text","tv":"json"},"unreadable":"notListed"}"""), tv = true))
        assertEquals(emptyList<String>(), errors(folders("""{"from":"json","unreadable":"notListed"}"""), tv = true))
    }

    private fun catalogue(seen: MutableList<String>, hls: () -> Response.Builder?) = client(seen) { u ->
        when (u) {
            "https://api.example/hls/tv/1396/S1.json" -> hls()
            "https://api.example/orion/tv/1396/S1.json" -> ok("""{"2":"https://media.example/o/1396/2.m3u8"}""")
            "https://media.example/o/1396/2.m3u8" -> ok(master)
            else -> null
        }
    }

    @Test fun fault4EmptyFirstCatalogueIsNotListedAndTheNextFolderIsAsked() = runBlocking {
        val r = rec(folders("""{"from":{"movie":"text","tv":"json"},"unreadable":"notListed"}"""), tv = true)
        val seen = mutableListOf<String>()
        val a = JsonSourceEngine(catalogue(seen) { ok("") }, EngineDeps(imdbOf = { _, _ -> null }, runtimeMinutes = { null }, now = { t0 }))
            .resolve(r, EngineTitle("tv", 1396, 1, 2))
        assertTrue("$a", a is EngineResult.Rows && a.rows.single().url == "https://media.example/o/1396/2.m3u8")
        assertTrue(seen.toString(), "https://api.example/orion/tv/1396/S1.json" in seen)
        // Off: the same empty answer is a changed answer, and firstErrorStops ends the list there.
        val off = rec(folders("""{"from":{"movie":"text","tv":"json"}}"""), tv = true)
        val b = JsonSourceEngine(catalogue(mutableListOf()) { ok("") }, EngineDeps(imdbOf = { _, _ -> null }, runtimeMinutes = { null }, now = { t0 }))
            .resolve(off, EngineTitle("tv", 1396, 1, 2))
        assertTrue("$b", b is EngineResult.Failed && b.message.endsWith("answer shape changed"))
    }

    // ---- fault 7: firstErrorStops stops on source 0's wrong film and own timeout (K12b) ------------

    @Test fun fault7StepTimeoutOfSourceZeroStops() = runBlocking {
        for (mode in listOf("hedge", "inTurn")) {
            val r = rec(folders("""{"from":{"movie":"text","tv":"json"},"unreadable":"notListed"}""", mode), tv = true)
            val seen = mutableListOf<String>()
            val a = JsonSourceEngine(catalogue(seen) { throw java.io.InterruptedIOException("timeout") }, EngineDeps(imdbOf = { _, _ -> null }, runtimeMinutes = { null }, now = { t0 }))
                .resolve(r, EngineTitle("tv", 1396, 1, 2))
            assertTrue("$mode $a", a is EngineResult.Failed)
            assertTrue("$mode $seen", seen.none { it.contains("/orion/") })
        }
    }

    @Test fun fault7WrongFilmOfSourceZeroStops() = runBlocking {
        for (mode in listOf("inTurn", "hedge")) {
            val asked = mutableListOf<Int>()
            val out = Capabilities.runSources(mode, 2, 10_000, { i ->
                synchronized(asked) { asked += i }
                if (i == 0) EngineResult.WrongFilm else EngineResult.Rows(emptyList())
            }, firstErrorStops = true)
            assertEquals(mode, listOf(0), asked)
            assertEquals(mode, EngineResult.WrongFilm, out[0])
            assertNull(mode, out[1])
            assertEquals(mode, EngineResult.WrongFilm, Capabilities.join(out).result)
            // Without the key a wrong film from source 0 still lets the next source answer.
            val more = mutableListOf<Int>()
            Capabilities.runSources(mode, 2, 0, { i -> synchronized(more) { more += i }; if (i == 0) EngineResult.WrongFilm else EngineResult.NotListed() })
            assertEquals(mode, listOf(0, 1), more.sorted())
        }
    }
}
