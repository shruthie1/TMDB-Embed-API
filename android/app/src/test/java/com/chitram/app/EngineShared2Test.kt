package com.chitram.app

import com.chitram.app.data.CodecSupport
import com.chitram.app.engine.Checked
import com.chitram.app.engine.EngineDeps
import com.chitram.app.engine.EngineResult
import com.chitram.app.engine.EngineTitle
import com.chitram.app.engine.JsonSourceEngine
import com.chitram.app.engine.SourceSpec
import com.chitram.app.resolve.OnDeviceResolver
import com.chitram.app.resolve.Resolved
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import okhttp3.Dns
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.net.InetAddress
import java.util.Base64

/**
 * Engine 2: every case in test/fixtures/engine-shared/records2.json (written from
 * docs/provider-engine-spec.md) run through the Kotlin engine with appEngine = 2. Format
 * notes from the file's "about": answers[].finalUrl (a redirect hop the fake serves and
 * does not record), requests[].method/body, requestsUnordered, outcome "invalid", runsOn.
 */
class EngineShared2Test {
    private val fixture = listOf(
        File("../test/fixtures/engine-shared/records2.json"),
        File("../../test/fixtures/engine-shared/records2.json"),
    ).first { it.exists() }
    private val cases: List<JsonObject> = Json.parseToJsonElement(fixture.readText()).jsonObject.getValue("cases").jsonArray.map { it.jsonObject }


    private class Fake(answers: JsonArray, val passThrough: Boolean = false) {
        private val left = answers.map { it.jsonObject }.toMutableList()
        private val hops = mutableMapOf<String, JsonObject>()
        val requests = mutableListOf<JsonObject>()
        val unexpected = mutableListOf<String>()
        val client: OkHttpClient = OkHttpClient.Builder().addInterceptor { chain ->
            // One request at a time: versions are read in parallel, and find-then-remove on the shared
            // answers gave a request the wrong answer about 1 run in 10 (2026-12-26).
            synchronized(left) {
                val req = chain.request()
                val url = req.url.toString()
                hops.remove(url)?.let { return@synchronized respond(req, it) }
                requests += buildJsonObject {
                    put("url", url)
                    put("headers", buildJsonObject { for (n in req.headers.names()) put(n, req.header(n)) })
                    if (req.method != "GET") put("method", req.method)
                    req.body?.let { b -> put("body", Buffer().also { b.writeTo(it) }.readUtf8()) }
                }
                val i = left.indexOfFirst { it["url"]?.jsonPrimitive?.content == url }
                if (i < 0) { unexpected += url; throw java.io.IOException("unexpected request $url") }
                val a = left.removeAt(i)
                val final = (a["finalUrl"] as? JsonPrimitive)?.content
                if (final != null && final != url) {
                    hops[final] = a
                    return@synchronized Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(302).message("fake")
                        .header("Location", final).body(ByteArray(0).toResponseBody(null)).build()
                }
                respond(req, a)
            }
        }.build()

        private fun respond(req: okhttp3.Request, a: JsonObject): Response {
            val body = a["bytesBase64"]?.jsonPrimitive?.content?.let { Base64.getDecoder().decode(it) }
                ?: (a["text"]?.jsonPrimitive?.content ?: "").toByteArray()
            return Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(a.getValue("status").jsonPrimitive.content.toInt()).message("fake")
                .apply { (a["headers"] as? JsonObject)?.forEach { (k, v) -> header(k, v.jsonPrimitive.content) } }
                .body(body.toResponseBody("application/octet-stream".toMediaType())).build()
        }
    }

    private fun str(v: JsonElement?) = (v as? JsonPrimitive)?.takeIf { it !is JsonNull }?.content

    private fun project(r: Resolved): JsonObject {
        val s = OnDeviceResolver.toSource(r, CodecSupport { _, _ -> null })
        return buildJsonObject {
            put("provider", s.provider)
            put("url", s.url)
            put("quality", s.quality)
            put("container", if (s.progressive) "mp4" else if (s.dash) "dash" else "hls")
            put("languages", buildJsonArray { s.languages.forEach { add(JsonPrimitive(it)) } })
            put("audio", buildJsonArray { s.audio.forEach { a -> add(buildJsonObject { put("language", a.language); put("name", a.name) }) } })
            put("subtitles", buildJsonArray { s.subtitles.forEach { t -> add(buildJsonObject { put("url", t.url); put("lang", t.lang); put("label", t.label) }) } })
            put("headers", buildJsonObject { s.headers.forEach { (k, v) -> put(k, v) } })
            // Engine 2 marks a shorter copy with its measured length (spec 6); Node projects it only when set.
            s.durationSec?.let { d -> if (d == Math.floor(d)) put("durationSec", d.toLong()) else put("durationSec", d) }
        }
    }

    private class Ran(val outcome: String, val rows: List<JsonObject>, val error: JsonObject?, val requests: List<JsonObject>,
                      val unexpected: List<String>, val message: String?, val invalid: List<String>)

    private fun run(c: JsonObject, appEngine: Int = 2): Ran = runBlocking {
        val fake = Fake(c["answers"]?.jsonArray ?: JsonArray(emptyList()))
        val t = c.getValue("title").jsonObject
        val title = EngineTitle(str(t["type"])!!, str(t["tmdbId"])!!.toLong(), str(t["season"])?.toInt() ?: 0, str(t["episode"])?.toInt() ?: 0)
        val now = str(c["now"])!!.toLong()
        val runtime = str(c["runtimeMinutes"])?.toDouble()?.toInt()
        val imdb = str(c["imdb"])
        val info = str(t["titleText"]) to str(t["year"])
        val checked = SourceSpec.check(c.getValue("record").jsonObject, appEngine)
        var invalid = emptyList<String>()
        val result: Any = when (checked) {
            is Checked.Newer -> "skipped"
            is Checked.Invalid -> { invalid = checked.errors; "invalid" }
            is Checked.Ok -> JsonSourceEngine(fake.client, EngineDeps(imdbOf = { _, _ -> imdb }, runtimeMinutes = { runtime }, now = { now },
                titleInfo = { _, _ -> info })).resolve(checked.record, title)
        }
        val outcome = when (result) {
            is EngineResult.Rows -> "rows"
            is EngineResult.NotListed -> "notListed"
            is EngineResult.Failed -> "error"
            is EngineResult.WrongFilm -> "wrongFilm"
            else -> result.toString()
        }
        val error = (result as? EngineResult.Failed)?.let { f ->
            buildJsonObject {
                f.status?.let { put("status", it) }
                put("throttled", f.throttled)
                f.retryAfterMs?.let { put("retryAfterSec", it / 1000) }
            }
        }
        Ran(outcome, (result as? EngineResult.Rows)?.rows.orEmpty().map(::project), error, fake.requests, fake.unexpected,
            (result as? EngineResult.Failed)?.message, invalid)
    }

    /** requestsUnordered { from: i }: the first i in order, the rest as a set. */
    private fun sameRequests(want: JsonArray, got: List<JsonObject>, unorderedFrom: Int?): Boolean {
        if (want.size != got.size) return false
        val from = unorderedFrom ?: want.size
        if (want.take(from) != got.take(from)) return false
        return want.drop(from).map { it.toString() }.sorted() == got.drop(from).map { it.toString() }.sorted()
    }

    @Test fun everyRecords2CaseMatchesWithAppEngine2() {
        assertTrue("records2.json has cases", cases.size >= 10)
        matchAll(cases, 2)
        println("[engine-shared2] ${cases.size} of ${cases.size} records2.json cases match (appEngine 2)")
    }

    /** Engine 3 step 1 (engine3 SPEC section 1): every engine 2 case again with source.engine 3 on an engine 3 app. */
    @Test fun everyEngine2CaseAsEngine3MatchesWithAppEngine3() {
        val as3 = cases.filter { str(it.getValue("record").jsonObject.getValue("source").jsonObject["engine"]) == "2" }.map { c ->
            val rec = c.getValue("record").jsonObject
            JsonObject(c + mapOf("name" to JsonPrimitive("${str(c["name"])} as engine 3"),
                "record" to JsonObject(rec + ("source" to JsonObject(rec.getValue("source").jsonObject + ("engine" to JsonPrimitive(3)))))))
        }
        assertEquals(38, as3.size)
        matchAll(as3, 3)
        println("[engine-shared2] ${as3.size} of ${as3.size} engine 2 cases match as engine 3 (appEngine 3)")
    }

    private fun matchAll(cases: List<JsonObject>, appEngine: Int) {
        val failures = mutableListOf<String>()
        for (c in cases) {
            val name = str(c["name"])!!
            val exp = c.getValue("expected").jsonObject
            val r = run(c, appEngine)
            fun check(what: String, want: Any?, got: Any?) { if (want != got) failures += "$name $what\n  want $want\n  got  $got" }
            check("outcome", str(exp["outcome"]), r.outcome)
            check("rows", exp["rows"] ?: JsonArray(emptyList()), JsonArray(r.rows))
            check("error", exp["error"], r.error)
            // Error text equals Node's (brief: same rows, outcome, error text and requests).
            if (exp.containsKey("message")) check("message", str(exp["message"]), r.message)
            val unordered = (exp["requestsUnordered"] as? JsonObject)?.get("from")?.let { str(it)?.toInt() }
            val wantReq = exp["requests"]?.jsonArray ?: JsonArray(emptyList())
            if (!sameRequests(wantReq, r.requests, unordered)) failures += "$name requests\n  want $wantReq\n  got  ${r.requests}"
            check("unexpected requests", emptyList<String>(), r.unexpected)
            (exp["invalid"] as? JsonObject)?.let { inv ->
                val path = str(inv["path"])!!
                val word = str(inv["contains"])
                if (r.invalid.none { it.startsWith("$path:") && (word == null || it.contains(word)) }) failures += "$name invalid\n  want $path ~ $word\n  got  ${r.invalid}"
            }
            if (r.outcome == "error") println("[engine-shared2] $name error: ${r.message}")
        }
        assertTrue(failures.joinToString("\n"), failures.isEmpty())
    }

    // ---- not in the shared fixtures ------------------------------------------------------

    private fun record(limits: String = "") = Json.parseToJsonElement("""
        {"id":"fx2-guard","label":"Fx2Guard","type":"json-source","state":"on","surfaces":{"apk":true},"resolveOn":"device",
         "checks":{"runtime":false},"hostRoutes":[]$limits,
         "source":{"engine":2,"accepts":{"movie":true,"tv":false,"id":"tmdb"},"base":"https://api.example","playbackHeaders":{},
           "requestUrls":{"movie":"{base}/r/{tmdb}"},"pick":{"item":"","titleId":"tmdb"},"output":"master","fields":{"url":"hls"}}}
    """).jsonObject

    private fun deps() = EngineDeps(imdbOf = { _, _ -> null }, runtimeMinutes = { null }, now = { 0L })

    @Test fun aRedirectHopToAPrivateAddressIsRefused() = runBlocking {
        val rec = (SourceSpec.check(record(), 2) as Checked.Ok).record
        for (target in listOf("https://10.0.0.7/list.json", "https://inside.example/list.json")) {
            val reached = mutableListOf<String>()
            val client = OkHttpClient.Builder()
                .dns(object : Dns {
                    override fun lookup(hostname: String): List<InetAddress> =
                        if (hostname == "inside.example") listOf(InetAddress.getByAddress(hostname, byteArrayOf(10, 0, 0, 7))) else Dns.SYSTEM.lookup(hostname)
                })
                .addNetworkInterceptor { chain -> reached += chain.request().url.toString(); throw java.io.IOException("connected") }
                .addInterceptor { chain ->
                    val req = chain.request()
                    if (req.url.toString() == "https://api.example/r/9100") Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(302).message("fake")
                        .header("Location", target).body(ByteArray(0).toResponseBody(null)).build()
                    else chain.proceed(req)
                }.build()
            val r = JsonSourceEngine(client, deps()).resolve(rec, EngineTitle("movie", 9100))
            assertTrue("$target: $r", r is EngineResult.Failed && !r.throttled && r.message.contains("private"))
            assertEquals("$target never connected", emptyList<String>(), reached)
            println("[engine-shared2] redirect to $target: ${(r as EngineResult.Failed).message}")
        }
    }

    /** Review I1: a hop to another origin drops Authorization, Proxy-Authorization and Cookie; a same-origin hop keeps them. */
    @Test fun aCrossOriginRedirectDropsCredentialHeaders() = runBlocking {
        // SourceSpec refuses these headers in a record (decision D3); the engine still drops them
        // on a cross-origin hop, so the record is built past the check here.
        val checked = (SourceSpec.check(Json.parseToJsonElement("""
            {"id":"fx-cred","label":"FxCred","type":"json-source","state":"on","surfaces":{"apk":true},"resolveOn":"device","checks":{"runtime":false},"hostRoutes":[],
             "source":{"engine":1,"accepts":{"movie":true,"tv":false,"id":"tmdb"},"base":"https://api.example",
               "requestUrls":{"movie":"{base}/r/{tmdb}"},"requestHeaders":{"Referer":"https://player.example/"},
               "pick":{"item":"","titleId":"tmdb"},"output":"master","fields":{"url":"hls"},"playbackHeaders":{}}}
        """).jsonObject, 2) as Checked.Ok).record
        val rec = checked.copy(source = JsonObject(checked.source + ("requestHeaders" to Json.parseToJsonElement(
            """{"Authorization":"Basic eA","Cookie":"c=1","Proxy-Authorization":"Basic eQ","Referer":"https://player.example/"}"""))))
        val master = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1400000,RESOLUTION=1280x720\n720/index.m3u8\n"
        val seen = mutableListOf<Pair<String, Map<String, String>>>()
        fun client(hops: Map<String, String>) = OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request()
            val url = req.url.toString()
            seen += url to req.headers.names().associateWith { req.header(it)!! }
            val b = Response.Builder().request(req).protocol(Protocol.HTTP_1_1).message("fake")
            when {
                url in hops -> b.code(302).header("Location", hops.getValue(url)).body(ByteArray(0).toResponseBody(null)).build()
                url.endsWith(".m3u8") -> b.code(200).body(master.toByteArray().toResponseBody(null)).build()
                else -> b.code(200).body("""{"tmdb":"9200","hls":"https://media.example/9200.m3u8"}""".toByteArray().toResponseBody(null)).build()
            }
        }.build()
        val all = setOf("Authorization", "Cookie", "Proxy-Authorization", "Referer")
        // Same origin: every header goes on.
        var r = JsonSourceEngine(client(mapOf("https://api.example/r/9200" to "/r2/9200")), deps()).resolve(rec, EngineTitle("movie", 9200))
        assertTrue("$r", r is EngineResult.Rows)
        assertEquals(listOf("https://api.example/r/9200", "https://api.example/r2/9200"), seen.take(2).map { it.first })
        assertEquals(all, seen[1].second.keys)
        // Another host, then another port: only Referer goes on, and stays dropped on later hops.
        for (to in listOf("https://mirror.example/r/9200", "https://api.example:8443/r/9200")) {
            seen.clear()
            r = JsonSourceEngine(client(mapOf("https://api.example/r/9200" to to, to to "/r3/9200")), deps()).resolve(rec, EngineTitle("movie", 9200))
            assertTrue("$to: $r", r is EngineResult.Rows)
            assertEquals(all, seen[0].second.keys)
            assertEquals(to, setOf("Referer"), seen[1].second.keys)
            assertEquals(to, setOf("Referer"), seen[2].second.keys)
            assertEquals("https://player.example/", seen[1].second["Referer"])
        }
    }

    /** POST + 301/302/303 becomes a GET with no body and no Content-Type (Node safeFetch); 307/308 keep both. */
    @Test fun aRedirectedPostBecomesAGetOn301To303() = runBlocking {
        val rec = (SourceSpec.check(Json.parseToJsonElement("""
            {"id":"fx-post","label":"FxPost","type":"json-source","state":"on","surfaces":{"apk":true},"resolveOn":"device","checks":{"runtime":false},"hostRoutes":[],
             "source":{"engine":2,"accepts":{"movie":true,"tv":false,"id":"tmdb"},"base":"https://api.example","playbackHeaders":{},
               "requests":[{"name":"source","method":"POST","url":"{base}/p/{tmdb}","headers":{"X-Requested-With":"XMLHttpRequest"},"body":{"type":"json","fields":{"id":"{tmdb}"}}}],
               "pick":{"item":"","titleId":"tmdb"},"output":"master","fields":{"url":"hls"}}}
        """).jsonObject, 2) as Checked.Ok).record
        val master = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1400000,RESOLUTION=1280x720\n720/index.m3u8\n"
        for (code in listOf(301, 302, 303, 307, 308)) {
            val seen = mutableListOf<JsonObject>()
            val client = OkHttpClient.Builder().addInterceptor { chain ->
                val req = chain.request()
                val url = req.url.toString()
                seen += buildJsonObject {
                    put("url", url); put("method", req.method)
                    put("headers", buildJsonObject { for (n in req.headers.names()) put(n, req.header(n)) })
                    req.body?.let { b -> put("body", Buffer().also { b.writeTo(it) }.readUtf8()) }
                }
                val b = Response.Builder().request(req).protocol(Protocol.HTTP_1_1).message("fake")
                when {
                    url == "https://api.example/p/9300" -> b.code(code).header("Location", "/q/9300").body(ByteArray(0).toResponseBody(null)).build()
                    url.endsWith(".m3u8") -> b.code(200).body(master.toByteArray().toResponseBody(null)).build()
                    else -> b.code(200).body("""{"tmdb":"9300","hls":"https://media.example/9300.m3u8"}""".toByteArray().toResponseBody(null)).build()
                }
            }.build()
            val r = JsonSourceEngine(client, deps()).resolve(rec, EngineTitle("movie", 9300))
            assertTrue("$code: $r", r is EngineResult.Rows)
            val hop = seen[1]
            assertEquals("$code", "https://api.example/q/9300", str(hop["url"]))
            if (code in 301..303) {
                assertEquals("$code", "GET", str(hop["method"]))
                assertEquals("$code", null, hop["body"])
                assertEquals("$code", setOf("X-Requested-With"), hop.getValue("headers").jsonObject.keys)
            } else {
                assertEquals("$code", "POST", str(hop["method"]))
                assertEquals("$code", "{\"id\":\"9300\"}", str(hop["body"]))
                assertEquals("$code", setOf("X-Requested-With", "Content-Type"), hop.getValue("headers").jsonObject.keys)
            }
        }
    }

    /** Fix brief C1: an address that starts with {v.<name>} saves at every address field. */
    @Test fun anAddressThatStartsWithAValueSaves() {
        fun rec(extra: String) = Json.parseToJsonElement("""
            {"id":"fx-vs","label":"FxVs","type":"json-source","state":"on","surfaces":{"apk":true},"resolveOn":"device","checks":{"runtime":false},"hostRoutes":[],
             "source":{"engine":2,"accepts":{"movie":true,"tv":false,"id":"tmdb"},"base":"https://api.example","playbackHeaders":{},
               "requests":[{"name":"s","url":"{base}/s/{tmdb}","take":{"u":"next","dir":"dir"}},{"name":"g","url":"{v.u}"}],
               "pick":{"item":"","titleId":"id"},"output":"files","fields":{"list":"files","url":"url","urlBase":"{v.dir}/"}$extra}}
        """).jsonObject
        for (extra in listOf("", ""","subtitles":{"list":"subs","urlBase":"{v.dir}/"}""", ""","subtitles":{"list":"subs","request":{"url":"{v.u}/subs"}}""")) {
            val c = SourceSpec.check(rec(extra), 2)
            assertTrue("$extra: $c", c is Checked.Ok)
        }
        // Anything else still has to start with {base}, {v.<name>} or https://.
        val bad = SourceSpec.check(Json.parseToJsonElement(rec("").toString().replace("\"url\":\"{v.u}\"", "\"url\":\"x{v.u}\"")).jsonObject, 2)
        assertTrue("$bad", bad is Checked.Invalid && bad.errors.any { it.startsWith("source.requests.1.url: must start with {base}, {v.<name>} or https://") })
    }

    /** Fix brief C2: a {v.u} address from an answer still passes the guard: no private host, directly or after a redirect. */
    @Test fun aValueAddressOnAPrivateHostIsRefused() = runBlocking {
        val rec = (SourceSpec.check(Json.parseToJsonElement("""
            {"id":"fx-vp","label":"FxVp","type":"json-source","state":"on","surfaces":{"apk":true},"resolveOn":"device","checks":{"runtime":false},"hostRoutes":[],
             "source":{"engine":2,"accepts":{"movie":true,"tv":false,"id":"tmdb"},"base":"https://api.example","playbackHeaders":{},
               "requests":[{"name":"s","url":"{base}/s/{tmdb}","take":{"u":"next"}},{"name":"g","url":"{v.u}"}],
               "pick":{"item":"","titleId":"tmdb"},"output":"master","fields":{"url":"hls"}}}
        """).jsonObject, 2) as Checked.Ok).record
        for (next in listOf("https://10.0.0.7/g", "https://inside.example/g", "https://hop.example/to-private", "http://edge.example/g")) {
            val reached = mutableListOf<String>()
            val client = OkHttpClient.Builder()
                .dns(object : Dns {
                    override fun lookup(hostname: String): List<InetAddress> =
                        if (hostname == "inside.example") listOf(InetAddress.getByAddress(hostname, byteArrayOf(10, 0, 0, 7))) else Dns.SYSTEM.lookup(hostname)
                })
                .addNetworkInterceptor { chain -> reached += chain.request().url.toString(); throw java.io.IOException("connected") }
                .addInterceptor { chain ->
                    val req = chain.request()
                    val b = Response.Builder().request(req).protocol(Protocol.HTTP_1_1).message("fake")
                    when (req.url.toString()) {
                        "https://api.example/s/9400" -> b.code(200).body("""{"next":"$next"}""".toByteArray().toResponseBody(null)).build()
                        "https://hop.example/to-private" -> b.code(302).header("Location", "https://inside.example/g").body(ByteArray(0).toResponseBody(null)).build()
                        else -> chain.proceed(req)
                    }
                }.build()
            val r = JsonSourceEngine(client, deps()).resolve(rec, EngineTitle("movie", 9400))
            val want = if (next.startsWith("http:")) "refused address: https only (FxVp)" else "private"
            assertTrue("$next: $r", r is EngineResult.Failed && !r.throttled && r.message.contains(want))
            assertEquals("$next never connected", emptyList<String>(), reached)
        }
    }

    /** Fix brief C3 (Node safeFetch.nextHop): a 307/308 that would resend a POST body to another origin is refused. */
    @Test fun aCrossOriginRedirectNeverResendsABody() = runBlocking {
        val rec = (SourceSpec.check(Json.parseToJsonElement("""
            {"id":"fx-xb","label":"FxXb","type":"json-source","state":"on","surfaces":{"apk":true},"resolveOn":"device","checks":{"runtime":false},"hostRoutes":[],
             "source":{"engine":2,"accepts":{"movie":true,"tv":false,"id":"tmdb"},"base":"https://api.example","playbackHeaders":{},
               "requests":[{"name":"source","method":"POST","url":"{base}/p/{tmdb}","body":{"type":"json","fields":{"id":"{tmdb}"}}}],
               "pick":{"item":"","titleId":"tmdb"},"output":"master","fields":{"url":"hls"}}}
        """).jsonObject, 2) as Checked.Ok).record
        val master = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1400000,RESOLUTION=1280x720\n720/index.m3u8\n"
        for ((code, to) in listOf(307 to "https://mirror.example/p", 308 to "https://api.example:8443/p", 302 to "https://mirror.example/p")) {
            val seen = mutableListOf<String>()
            val client = OkHttpClient.Builder().addInterceptor { chain ->
                val req = chain.request()
                seen += "${req.method} ${req.url}"
                val b = Response.Builder().request(req).protocol(Protocol.HTTP_1_1).message("fake")
                when {
                    req.url.toString() == "https://api.example/p/9500" -> b.code(code).header("Location", to).body(ByteArray(0).toResponseBody(null)).build()
                    req.url.toString().endsWith(".m3u8") -> b.code(200).body(master.toByteArray().toResponseBody(null)).build()
                    else -> b.code(200).body("""{"tmdb":"9500","hls":"https://media.example/9500.m3u8"}""".toByteArray().toResponseBody(null)).build()
                }
            }.build()
            val r = JsonSourceEngine(client, deps()).resolve(rec, EngineTitle("movie", 9500))
            if (code == 302) {
                assertTrue("$code: $r", r is EngineResult.Rows)
                assertEquals("GET $to", seen[1])
            } else {
                val host = if (code == 307) "mirror.example" else "api.example:8443"
                assertTrue("$code: $r", r is EngineResult.Failed)
                assertEquals("refused: a $code redirect to another origin ($host) would resend the request body", (r as EngineResult.Failed).message)
                assertEquals("$code: the other origin got nothing", listOf("POST https://api.example/p/9500"), seen)
            }
        }
    }

    @Test fun theBudgetEndsASlowAnswer() = runBlocking {
        val rec = (SourceSpec.check(record(""","limits":{"budgetMs":1000,"stepTimeoutMs":15000}"""), 2) as Checked.Ok).record
        assertEquals(1000L, rec.limits.budgetMs)
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            Thread.sleep(4000)
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(200).message("fake")
                .body("{}".toByteArray().toResponseBody(null)).build()
        }.build()
        val t0 = System.nanoTime()
        val r = JsonSourceEngine(client, deps()).resolve(rec, EngineTitle("movie", 9101))
        val ms = (System.nanoTime() - t0) / 1_000_000
        assertTrue("$r", r is EngineResult.Failed && !r.throttled && r.message.contains("budget"))
        assertTrue("ended after ${ms}ms", ms in 900..2500)
        println("[engine-shared2] budget 1000ms: ended in ${ms}ms: ${(r as EngineResult.Failed).message}")
    }
}
