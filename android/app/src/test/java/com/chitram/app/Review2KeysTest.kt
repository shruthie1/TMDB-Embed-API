package com.chitram.app

import com.chitram.app.engine.Capabilities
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
import java.util.concurrent.atomic.AtomicInteger

/**
 * Review 2 record keys on the device (S/moves/wave1/keys.md K20 to K23 and the IMDb ask rule):
 * gate.coolDown.fromBody, gate.throttle 'plainError', lengthProof.wrongFilm 'notListed',
 * pageProof.otherEpisodeInPath, and an optional ids.imdb asked only when this title's type uses {imdb}.
 */
class Review2KeysTest {
    private val t0 = 1_798_250_000_000L
    private val WF = "NotListed(why=wrong film by length, wrongFilm=true)"
    private val master = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=1280x720\nv.m3u8\n"
    private val variant25m = "#EXTM3U\n#EXT-X-TARGETDURATION:1501\n#EXTINF:1500.5,\ns0.ts\n#EXT-X-ENDLIST\n"

    private fun json(source: String, tv: Boolean = false, movie: Boolean = true, runtime: Boolean = false) = Json.parseToJsonElement("""
        {"id":"fx3-r2","label":"Fx3R2","type":"json-source","state":"on","surfaces":{"apk":true},"resolveOn":"device","checks":{"runtime":$runtime},"hostRoutes":[],
         "source":{"engine":3,"accepts":{"movie":$movie,"tv":$tv,"id":"tmdb"},"base":"https://api.example","playbackHeaders":{},"output":"master",$source}}
    """).jsonObject

    private fun errors(source: String, tv: Boolean = false) = (SourceSpec.check(json(source, tv, movie = !tv), 3) as? Checked.Invalid)?.errors.orEmpty()
    private fun rec(source: String, tv: Boolean = false, movie: Boolean = true, runtime: Boolean = false) =
        when (val c = SourceSpec.check(json(source, tv, movie, runtime), 3)) { is Checked.Ok -> c.record; else -> error("invalid: $c") }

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
    private fun engine(seen: MutableList<String> = mutableListOf(), runtime: Int? = null, imdbOf: suspend () -> String? = { null }, now: () -> Long = { t0 },
                       answer: (String) -> Response.Builder?) =
        JsonSourceEngine(client(seen, answer), EngineDeps(imdbOf = { _, _ -> imdbOf() }, runtimeMinutes = { runtime }, now = now))

    private val single = """"requestUrls":{"movie":"{base}/m/{tmdb}"},"pick":{"item":"data","titleId":"id"},"fields":{"list":"masters","url":"url"}"""

    // ---- K20 gate.coolDown.fromBody ---------------------------------------------------------------

    @Test fun fromBodyIsChecked() {
        assertTrue(errors("""$single,"gate":{"coolDown":{"fromBody":"yes"}}""").toString(),
            "source.gate.coolDown.fromBody: true or absent" in errors("""$single,"gate":{"coolDown":{"fromBody":"yes"}}"""))
        assertTrue("source.gate.coolDown.fromBody: true or absent" in errors("""$single,"gate":{"coolDown":{"fromBody":false}}"""))
        assertEquals(emptyList<String>(), errors("""$single,"gate":{"coolDown":{"defaultSec":900,"quotaSec":3600,"fromBody":true}}"""))
    }

    @Test fun fromBodyQuotaOrRateLimitBodyIsAProviderThrottle() = runBlocking {
        val r = rec("""$single,"gate":{"coolDown":{"defaultSec":900,"dailyLimit":true,"quotaSec":3600,"fromBody":true}}""")
        var now = t0
        val seen = mutableListOf<String>()
        val e = engine(seen, now = { now }) { status(403, "monthly quota exceeded") }
        val a = e.resolve(r, EngineTitle("movie", 9050))
        assertTrue("$a", a is EngineResult.Failed && a.throttled)
        assertEquals(429, (a as EngineResult.Failed).status)
        assertEquals(3_600_000L, a.retryAfterMs)
        // The cool-down holds: the next title asks nothing.
        now = t0 + 1000
        seen.clear()
        val b = e.resolve(r, EngineTitle("movie", 9051)) as EngineResult.Failed
        assertTrue(b.message, b.message.contains("upstream cooldown"))
        assertEquals(emptyList<String>(), seen)
        // A rate-limit body on a 503 is a throttle too; on a 403 it stays blocked (classify order).
        val t = engine { status(503, "rate limited, slow down") }.resolve(r, EngineTitle("movie", 9052)) as EngineResult.Failed
        assertEquals(429, t.status); assertTrue(t.throttled)
        val blocked = engine { status(403, "rate limited") }.resolve(r, EngineTitle("movie", 9053)) as EngineResult.Failed
        assertEquals(403, blocked.status); assertTrue(!blocked.throttled)
        // Checked before the notListed status.
        val nl = engine { status(404, "too many requests: rate limit") }.resolve(r, EngineTitle("movie", 9054))
        assertTrue("$nl", nl is EngineResult.Failed && nl.throttled && nl.status == 429)
    }

    @Test fun withoutFromBodyAQuotaBodyIsAPlainFailure() = runBlocking {
        val r = rec("""$single,"gate":{"coolDown":{"defaultSec":900,"quotaSec":3600}}""")
        val a = engine { status(403, "monthly quota exceeded") }.resolve(r, EngineTitle("movie", 9055)) as EngineResult.Failed
        assertEquals(403, a.status); assertTrue(!a.throttled)
    }

    // ---- K21 gate.throttle 'plainError' -------------------------------------------------------------

    @Test fun plainErrorIsChecked() {
        assertTrue("source.gate.throttle: 'plainError' or absent" in errors("""$single,"gate":{"throttle":"loud"}"""))
        assertTrue("source.gate.throttle: not with gate.coolDown" in errors("""$single,"gate":{"throttle":"plainError","coolDown":{"maxSec":60}}"""))
        assertEquals(emptyList<String>(), errors("""$single,"gate":{"throttle":"plainError"}"""))
    }

    @Test fun plainErrorThrottleHasNoStatusNoWait() = runBlocking {
        val r = rec("""$single,"gate":{"throttle":"plainError"}""")
        val a = engine { status(429).header("Retry-After", "30") }.resolve(r, EngineTitle("movie", 9060)) as EngineResult.Failed
        assertEquals("Fx3R2 request HTTP 429", a.message)
        assertNull(a.status); assertNull(a.retryAfterMs); assertTrue(!a.throttled)
    }

    @Test fun plainErrorAnotherHost429FailsOverLikeAnyAnswer() = runBlocking {
        fun answers(id: String): (String) -> Response.Builder? = { u ->
            when (u) {
                "https://api.example/m/$id" -> ok("""{"data":{"id":"$id","masters":[{"url":"https://media.example/a/$id.m3u8"}]}}""")
                "https://media.example/a/$id.m3u8" -> status(429)
                "https://r2.example/a/$id.m3u8" -> ok(master)
                else -> null
            }
        }
        val plain = rec("""$single,"gate":{"throttle":"plainError"},"hosts":{"relays":{"list":["https://r2.example"]}}""")
        assertTrue(engine(answer = answers("9061")).resolve(plain, EngineTitle("movie", 9061)) is EngineResult.Rows)
        // Without the key the other host's 429 stops this master (host throttle), as before.
        val off = rec("""$single,"hosts":{"relays":{"list":["https://r2.example"]}}""")
        val b = engine(answer = answers("9062")).resolve(off, EngineTitle("movie", 9062))
        assertTrue("$b", b is EngineResult.Failed && b.status == 429)
    }

    // ---- K22 lengthProof.wrongFilm 'notListed' -------------------------------------------------------

    private fun filmAnswers(id: String): (String) -> Response.Builder? = { u ->
        when (u) {
            "https://api.example/m/$id" -> ok("""{"data":{"id":"$id","masters":[{"url":"https://media.example/w/$id/m.m3u8"}]}}""")
            "https://media.example/w/$id/m.m3u8" -> ok(master)
            "https://media.example/w/$id/v.m3u8" -> ok(variant25m)
            else -> null
        }
    }

    @Test fun wrongFilmIsChecked() {
        assertTrue("source.lengthProof.wrongFilm: 'notListed' or absent" in errors("""$single,"lengthProof":{"rule":"oneLevel","wrongFilm":"error"}"""))
        assertEquals(emptyList<String>(), errors("""$single,"lengthProof":{"rule":"oneLevel","wrongFilm":"notListed"}"""))
    }

    @Test fun wrongFilmNotListedReachesTheCallerAsNotListed() = runBlocking {
        val r = rec("""$single,"lengthProof":{"rule":"oneLevel","wrongFilm":"notListed"}""", runtime = true)
        val a = engine(runtime = 163, answer = filmAnswers("9070")).resolve(r, EngineTitle("movie", 9070))
        assertEquals(WF, a.toString())
        // Without the key: the old wrong film.
        val off = rec("""$single,"lengthProof":{"rule":"oneLevel"}""", runtime = true)
        assertEquals(EngineResult.WrongFilm, engine(runtime = 163, answer = filmAnswers("9071")).resolve(off, EngineTitle("movie", 9071)))
    }

    @Test fun wrongFilmNotListedIsStillAWrongFilmInsideTheJoin() = runBlocking {
        val r = rec("""$single,"lengthProof":{"rule":"oneLevel","wrongFilm":"notListed"}""", runtime = true)
        val wf = engine(runtime = 163, answer = filmAnswers("9072")).resolve(r, EngineTitle("movie", 9072))
        assertEquals(WF, wf.toString())
        assertEquals(wf, Capabilities.join(listOf(EngineResult.NotListed(), wf)).result)
        // Not "dropped": a dropped source plus a wrong film is the wrong film.
        assertEquals(wf, Capabilities.join(listOf(EngineResult.Rows(emptyList(), droppedOnly = true), wf)).result)
        // firstErrorStops: source 0's wrong film stops the list.
        val asked = AtomicInteger()
        val out = Capabilities.runSources("inTurn", 3, 0, { i -> asked.incrementAndGet(); if (i == 0) wf else EngineResult.Rows(emptyList()) }, firstErrorStops = true)
        assertEquals(1, asked.get())
        assertEquals(wf, out[0])
    }

    private val perSource = """$single,"lengthProof":{"perSource":true,"rule":"oneLevel","wrongFilm":"notListed"},"sources":{"mode":"inTurn"},"hosts":{"relays":{"list":["https://h3.example.com"]}}"""
    private fun twoMasters(id: String, first: () -> Response.Builder): (String) -> Response.Builder? = { u ->
        when (u) {
            "https://api.example/m/$id" -> ok("""{"data":{"id":"$id","masters":[{"url":"https://h2.example.com/a/x.m3u8"},{"url":"https://h1.example.com/a/m.m3u8"}]}}""")
            "https://h2.example.com/a/x.m3u8" -> first()
            "https://h3.example.com/a/x.m3u8", "https://h3.example.com/a/m.m3u8" -> status(404)
            "https://h1.example.com/a/m.m3u8" -> ok(master)
            "https://h1.example.com/a/v.m3u8" -> ok(variant25m)
            else -> null
        }
    }

    @Test fun perSourceWrongFilmPlusAFailedMasterIsAnError() = runBlocking {
        val r = rec(perSource, runtime = true)
        val a = engine(runtime = 163, answer = twoMasters("9063") { status(404) }).resolve(r, EngineTitle("movie", 9063))
        assertTrue("$a", a is EngineResult.Failed)
        a as EngineResult.Failed
        assertEquals("Fx3R2 has no verified playable source", a.message)
        assertNull(a.status); assertTrue(!a.throttled)
        // A master that ended on another host's 429: that host throttle.
        val h = engine(runtime = 163, answer = twoMasters("9064") { status(429) }).resolve(r, EngineTitle("movie", 9064))
        assertTrue("$h", h is EngineResult.Failed && h.status == 429 && !h.throttled)
        // Without the key: the old wrong film.
        val off = rec(perSource.replace(""","wrongFilm":"notListed"""", ""), runtime = true)
        assertEquals(EngineResult.WrongFilm, engine(runtime = 163, answer = twoMasters("9065") { status(404) }).resolve(off, EngineTitle("movie", 9065)))
    }

    @Test fun perSourceEveryMasterAWrongFilmIsNotListed() = runBlocking {
        val r = rec(perSource, runtime = true)
        val a = engine(runtime = 163, answer = twoMasters("9066") { ok(master) }.let { base -> { u: String ->
            if (u == "https://h2.example.com/a/v.m3u8") ok(variant25m) else base(u)
        } }).resolve(r, EngineTitle("movie", 9066))
        assertEquals(WF, a.toString())
    }

    // ---- K23 pageProof.otherEpisodeInPath ---------------------------------------------------------

    private val tvPage = """"requestUrls":{"tv":"{base}/t/{tmdb}/s-{season}/ep-{episode}"},"pick":{"item":"data"},"fields":{"list":"masters","url":"url"}"""
    private fun proof(extra: String) = """$tvPage,"pageProof":{"idOnPage":{"path":"tmdb_id","required":true},"episodeOnPage":{"season":"season","episode":"episode"},"mismatch":"error"$extra}"""
    private fun sentToEpisode3(id: String): (String) -> Response.Builder? = { u ->
        when (u) {
            "https://api.example/t/$id/s-1/ep-2" -> Response.Builder().code(302).header("Location", "https://api.example/t/$id/s-01/ep-03").body(ByteArray(0).toResponseBody(null))
            "https://api.example/t/$id/s-01/ep-03" -> ok("""{"data":{"tmdb_id":"$id","season":1,"episode":3,"masters":[{"url":"https://media.example/y.m3u8"}]}}""")
            else -> null
        }
    }

    @Test fun otherEpisodeInPathIsChecked() {
        assertTrue("source.pageProof.otherEpisodeInPath: 'notListed' or absent" in errors(proof(""","otherEpisodeInPath":true"""), tv = true))
        val noMismatch = """$tvPage,"pageProof":{"idOnPage":{"path":"tmdb_id","required":true},"episodeOnPage":{"season":"season","episode":"episode"},"otherEpisodeInPath":"notListed"}"""
        assertTrue("source.pageProof.otherEpisodeInPath: needs pageProof.mismatch 'error' and pageProof.episodeOnPage" in errors(noMismatch, tv = true))
        assertEquals(emptyList<String>(), errors(proof(""","otherEpisodeInPath":"notListed""""), tv = true))
    }

    @Test fun otherEpisodeInPathMakesTheSentElsewhereRuleNotListed() = runBlocking {
        val on = rec(proof(""","otherEpisodeInPath":"notListed""""), tv = true, movie = false)
        val a = engine(answer = sentToEpisode3("9097")).resolve(on, EngineTitle("tv", 9097, 1, 2))
        assertEquals(EngineResult.NotListed("page is for another episode"), a)
        // mismatch 'error' alone: the error.
        val off = rec(proof(""), tv = true, movie = false)
        val b = engine(answer = sentToEpisode3("9098")).resolve(off, EngineTitle("tv", 9098, 1, 2))
        assertTrue("$b", b is EngineResult.Failed && b.message == "Fx3R2 episode identity mismatch")
    }

    // ---- optional ids.imdb asked only when used -----------------------------------------------------

    @Test fun optionalImdbIsAskedOnlyWhenThisTypeUsesIt() = runBlocking {
        val asks = AtomicInteger()
        val ask: suspend () -> String? = { asks.incrementAndGet(); "tt0000001" }
        val answers: (String) -> Response.Builder? = { u ->
            when {
                u.startsWith("https://api.example/m/") -> { val id = u.substringAfterLast('/'); ok("""{"data":{"id":"$id","masters":[{"url":"https://media.example/a/$id.m3u8"}]}}""") }
                u.startsWith("https://api.example/t/") -> ok("""{"data":{"id":"9081","masters":[{"url":"https://media.example/t/9081.m3u8"}]}}""")
                u.startsWith("https://media.example/") -> ok(master)
                else -> null
            }
        }
        val ids = """"ids":{"imdb":{"optional":true,"fallback":"x{tmdb}"}}"""
        // No {imdb} anywhere: never asked.
        val none = rec("""$single,$ids""")
        assertTrue(engine(imdbOf = ask, answer = answers).resolve(none, EngineTitle("movie", 9080)) is EngineResult.Rows)
        assertEquals(0, asks.get())
        // {imdb} on the tv side only: a film does not ask, a series does.
        val split = rec(""""requestUrls":{"movie":"{base}/m/{tmdb}","tv":"{base}/t/{imdb}/{season}/{episode}"},"pick":{"item":"data","titleId":"id"},"fields":{"list":"masters","url":"url"},$ids""", tv = true)
        engine(imdbOf = ask, answer = answers).resolve(split, EngineTitle("movie", 9081))
        assertEquals(0, asks.get())
        engine(imdbOf = ask, answer = answers).resolve(split, EngineTitle("tv", 9081, 1, 2))
        assertEquals(1, asks.get())
        // Required is always asked.
        val req = rec("""$single,"ids":{"imdb":{"required":true}}""")
        engine(imdbOf = ask, answer = answers).resolve(req, EngineTitle("movie", 9082))
        assertEquals(2, asks.get())
    }
}
