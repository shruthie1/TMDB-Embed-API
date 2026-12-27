package com.chitram.app

import com.chitram.app.data.CodecSupport
import com.chitram.app.engine.Checked
import com.chitram.app.engine.EngineDeps
import com.chitram.app.engine.EngineResult
import com.chitram.app.engine.EngineTitle
import com.chitram.app.engine.JsonSourceEngine
import com.chitram.app.engine.SameTitle
import com.chitram.app.engine.SourceSpec
import com.chitram.app.resolve.OnDeviceResolver
import com.chitram.app.resolve.Resolved
import kotlinx.coroutines.awaitCancellation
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
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Engine 3: every device-side case in test/fixtures/engine-shared/records3.json (written by
 * hand from the engine 3 spec) run through the Kotlin engine with appEngine 3. Format notes
 * from the file's "about": fail "reset" or "timeout", several answers per URL (last repeats), 3xx answers
 * returned to the engine, imdbLate, titles[]/now[]/expected[] on one engine, runsOn,
 * expectedDevice, upstreamError (every row incomplete), why, serverLabel and thumbnails.
 */
class EngineShared3Test {
    private val root = Json.parseToJsonElement(listOf(
        File("../test/fixtures/engine-shared/records3.json"),
        File("../../test/fixtures/engine-shared/records3.json"),
    ).first { it.exists() }.readText()).jsonObject
    private val cases: List<JsonObject> = root.getValue("cases").jsonArray.map { it.jsonObject }

    private class Fake(answers: JsonArray) {
        private val left = answers.map { it.jsonObject }.toMutableList()
        private val hops = mutableMapOf<String, JsonObject>()
        val requests = mutableListOf<JsonObject>()
        val unexpected = mutableListOf<String>()
        val client: OkHttpClient = OkHttpClient.Builder().addInterceptor { chain -> synchronized(this) {
            val req = chain.request()
            val url = req.url.toString()
            hops.remove(url)?.let { return@addInterceptor respond(req, it) }
            requests += buildJsonObject {
                put("url", url)
                put("headers", buildJsonObject { for (n in req.headers.names()) put(n, req.header(n)) })
                if (req.method != "GET") put("method", req.method)
                req.body?.let { b -> put("body", Buffer().also { b.writeTo(it) }.readUtf8()) }
            }
            val same = left.withIndex().filter { it.value["url"]?.jsonPrimitive?.content == url }
            if (same.isEmpty()) { unexpected += url; throw java.io.IOException("unexpected request $url") }
            // Several answers for one URL: used in order, the last repeats.
            val a = if (same.size > 1) left.removeAt(same[0].index) else same[0].value
            if ((a["fail"] as? JsonPrimitive)?.content == "reset") throw java.io.IOException("Connection reset")
            // Node's TimeoutError: on OkHttp the step time limit (callTimeout) is InterruptedIOException("timeout").
            if ((a["fail"] as? JsonPrimitive)?.content == "timeout") throw java.io.InterruptedIOException("timeout")
            val final = (a["finalUrl"] as? JsonPrimitive)?.content
            if (final != null && final != url) {
                hops[final] = a
                return@addInterceptor Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(302).message("fake")
                    .header("Location", final).body(ByteArray(0).toResponseBody(null)).build()
            }
            respond(req, a)
        } }.build()

        private fun respond(req: okhttp3.Request, a: JsonObject): Response {
            val body = (a["text"]?.jsonPrimitive?.content ?: "").toByteArray()
            return Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(a.getValue("status").jsonPrimitive.content.toInt()).message("fake")
                .apply { (a["headers"] as? JsonObject)?.forEach { (k, v) -> header(k, v.jsonPrimitive.content) } }
                .body(body.toResponseBody("application/octet-stream".toMediaType())).build()
        }
    }

    private fun str(v: JsonElement?) = (v as? JsonPrimitive)?.takeIf { it !is JsonNull }?.content

    private fun project(r: Resolved, label: String?, also: List<String> = emptyList()): JsonObject {
        val s = OnDeviceResolver.toSource(r, CodecSupport { _, _ -> null })
        return buildJsonObject {
            put("provider", s.provider)
            put("url", s.url)
            put("quality", s.quality)
            put("container", if (s.progressive) "mp4" else if (s.dash) "dash" else "hls")
            put("languages", buildJsonArray { s.languages.forEach { add(JsonPrimitive(it)) } })
            put("audio", buildJsonArray { s.audio.forEach { a -> add(buildJsonObject { put("language", a.language); put("name", a.name) }) } })
            put("subtitles", buildJsonArray { s.subtitles.forEach { t -> add(buildJsonObject { put("url", t.url); put("lang", t.lang); t.label?.let { put("label", it) } }) } })
            put("headers", buildJsonObject { s.headers.forEach { (k, v) -> put(k, v) } })
            s.durationSec?.let { d -> if (d == Math.floor(d)) put("durationSec", d.toLong()) else put("durationSec", d) }
            // L4: no serverLabel when the engine 3 source has no built setting on (engine 2 path).
            label?.let { put("serverLabel", it) }
            // Wave 2 alsoCompare: row fields this case also compares, null when absent.
            if ("videoCodec" in also) put("videoCodec", s.videoCodec)
            if ("selectableAudio" in also) put("selectableAudio", s.selectableAudio)
            r.thumbnails?.let { t ->
                put("thumbnails", buildJsonObject {
                    put("vtt", t.vtt)
                    t.sprite?.let { put("sprite", it) }
                    put("headers", buildJsonObject { t.headers.forEach { (k, v) -> put(k, v) } })
                })
            }
        }
    }

    private class Ran(val outcome: String, val rows: List<JsonObject>, val incomplete: List<Boolean>, val error: JsonObject?,
                      val requests: List<JsonObject>, val message: String?, val why: String?, val invalid: List<String>)

    private fun title(t: JsonObject) =
        EngineTitle(str(t["type"])!!, str(t["tmdbId"])!!.toLong(), str(t["season"])?.toInt() ?: 0, str(t["episode"])?.toInt() ?: 0)

    /** One case: one engine for every title in it, state kept between titles. */
    private fun run(c: JsonObject): Pair<List<Ran>, List<String>> = runBlocking {
        val fake = Fake(c["answers"]?.jsonArray ?: JsonArray(emptyList()))
        val titles = (c["titles"] as? JsonArray)?.map { it.jsonObject } ?: listOf(c.getValue("title").jsonObject)
        val nows = (c["now"] as? JsonArray)?.map { str(it)!!.toLong() } ?: List(titles.size) { str(c["now"])!!.toLong() }
        val runtime = str(c["runtimeMinutes"])?.toDouble()?.toInt()
        val imdb = str(c["imdb"])
        val late = (c["imdbLate"] as? JsonPrimitive)?.content == "true"
        var now = nows[0]
        var info: Pair<String?, String?> = null to null
        val checked = SourceSpec.check(c.getValue("record").jsonObject, 3)
        val engine = JsonSourceEngine(fake.client, EngineDeps(
            imdbOf = { _, _ -> if (late) awaitCancellation() else imdb },
            runtimeMinutes = { runtime }, now = { now }, titleInfo = { _, _ -> info }))
        val out = ArrayList<Ran>()
        for ((i, t) in titles.withIndex()) {
            now = nows[i]
            info = str(t["titleText"]) to str(t["year"])
            val before = fake.requests.size
            var invalid = emptyList<String>()
            val result: Any = when (checked) {
                is Checked.Newer -> "skipped"
                is Checked.Invalid -> { invalid = checked.errors; "invalid" }
                is Checked.Ok -> engine.resolve(checked.record, title(t))
            }
            val outcome = when (result) {
                is EngineResult.Rows -> "rows"
                // Node reads titleMiss first: a wrong film marked not listed (lengthProof.wrongFilm) is "wrongFilm".
                is EngineResult.NotListed -> if (result.wrongFilm) "wrongFilm" else "notListed"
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
            val rows = (result as? EngineResult.Rows)
            val also = (c["alsoCompare"] as? JsonArray)?.mapNotNull { str(it) }.orEmpty()
            out += Ran(outcome, rows?.rows.orEmpty().mapIndexed { j, r -> project(r, rows!!.serverLabels.getOrNull(j), also) },
                rows?.rows.orEmpty().map { it.incomplete }, error, synchronized(fake) { fake.requests.drop(before) },
                (result as? EngineResult.Failed)?.message, (result as? EngineResult.NotListed)?.why, invalid)
        }
        out to fake.unexpected
    }

    /**
     * Master output not read in turn: the engine reads every master at once (readMasters async), so
     * the order of those reads is a race and carries no meaning; Node's single thread fixes one order.
     */
    private fun parallelMasters(c: JsonObject): Boolean {
        val src = (c["record"] as? JsonObject)?.get("source") as? JsonObject ?: return false
        val mode = str(((src["sources"] as? JsonObject))?.get("mode"))
        return str(src["output"]) == "master" && mode != "inTurn"
    }

    private fun sameRequests(want: JsonArray, got: List<JsonObject>, unorderedFrom: Int?, parallel: Boolean = false): Boolean {
        if (want.size != got.size) return false
        // Parallel master reads: from the first difference on, the same requests in any order.
        if (parallel && unorderedFrom == null) {
            val first = want.indices.firstOrNull { want[it] != got[it] } ?: return true
            return sameRequests(want, got, first)
        }
        val from = unorderedFrom ?: want.size
        if (want.take(from) != got.take(from)) return false
        // Compared as values (header order inside a request is not compared, as in the ordered part).
        val rest = got.drop(from).toMutableList<JsonElement>()
        return want.drop(from).all { w -> rest.indexOfFirst { it == w }.takeIf { it >= 0 }?.let { rest.removeAt(it); true } == true }
    }

    @Test fun everyDeviceRecords3CaseMatches() {
        val failures = mutableListOf<String>()
        var ran = 0
        var skipped = 0
        for (c in cases) {
            val name = str(c["name"])!!
            if (str(c["runsOn"]) == "server") { skipped++; continue }
            ran++
            val expAll = c["expectedDevice"] ?: c.getValue("expected")
            val exps = (expAll as? JsonArray)?.map { it.jsonObject } ?: listOf(expAll.jsonObject)
            val (got, unexpected) = run(c)
            for ((i, exp) in exps.withIndex()) {
                val r = got[i]
                val tag = if (exps.size > 1) "$name[$i]" else name
                fun check(what: String, want: Any?, have: Any?) { if (want != have) failures += "$tag $what\n  want $want\n  got  $have" }
                check("outcome", str(exp["outcome"]), r.outcome)
                check("rows", exp["rows"] ?: JsonArray(emptyList()), JsonArray(r.rows))
                check("error", exp["error"], r.error)
                if (exp.containsKey("message")) check("message", str(exp["message"]), r.message)
                if (exp.containsKey("why")) check("why", str(exp["why"]), r.why)
                // upstreamError: the partial answer; on the app every row is marked incomplete.
                check("incomplete", r.incomplete.map { exp.containsKey("upstreamError") }, r.incomplete)
                val unordered = (exp["requestsUnordered"] as? JsonObject)?.get("from")?.let { str(it)?.toInt() }
                val wantReq = exp["requests"]?.jsonArray ?: JsonArray(emptyList())
                if (!sameRequests(wantReq, r.requests, unordered, parallelMasters(c))) failures += "$tag requests\n  want $wantReq\n  got  ${r.requests}"
                (exp["invalid"] as? JsonObject)?.let { inv ->
                    val path = str(inv["path"])!!
                    val word = str(inv["contains"])
                    if (r.invalid.none { it.startsWith("$path:") && (word == null || it.contains(word)) }) failures += "$tag invalid\n  want $path ~ $word\n  got  ${r.invalid}"
                }
            }
            if (unexpected.isNotEmpty()) failures += "$name unexpected requests $unexpected"
        }
        File("build/engine-shared3-failures.txt").writeText(failures.joinToString("\n"))
        println("[engine-shared3] ran $ran, skipped $skipped server-only, ${failures.size} mismatches")
        assertTrue(failures.joinToString("\n"), failures.isEmpty())
    }

    /**
     * Lead decision L3: the validation texts the SPEC did not give are Node's texts
     * (jsonSource3Check.js). Each device case's full error list equals Node's message after "<id>: ".
     */
    private val nodeTexts = linkedMapOf(
        "e3-unknown-block-key" to "source.find.mode: not built yet",
        "e3-block-in-engine2" to "source.hosts: unknown field",
        "on-bad-value" to "source.sources.on: one of 'server', 'device', 'both'",
        "cooldown-maxsec-0-invalid" to "source.gate.coolDown.maxSec: whole seconds 1 to 86400",
        "imdb-waitms-4001-invalid" to "source.ids.imdb.waitMs: whole milliseconds 1 to 4000",
        "retry-times-4-invalid" to "source.find.retry.times: 1 to 3",
        "relays-only-with-master-invalid" to "source.hosts.relays: only with output master",
        "relays-list-with-path-invalid" to "source.hosts.relays.list: 1 to 4 https origins with no path",
        "badhost-without-relays-invalid" to "source.hosts.badHostMs: only with hosts.relays",
        "search-needs-sametitle-invalid" to "source.find.titleSearch: needs pageProof.sameTitle on the same side", // SPEC 10 R3
        "script-names-bad-invalid" to "source.requests.0.extract.names.play: a NAME of letters, digits and _",
        "decode-hook-unknown-invalid" to "source.decode.hook: unknown hook; registered: sealedPage",
        "decode-secret-not-named-invalid" to "source.decode.secrets.1: not named in source.secrets",
        "decode-hook-at-decode-point-invalid" to "source.hooks.decode: unknown hook; registered: none",
        "idonpage-with-titleid-invalid" to "source.pageProof.idOnPage: not with pick.titleId: one place for the id",
        "episode-filmkind-without-kind-invalid" to "source.pageProof.episodeOnPage.filmKind: required with kind",
        "sources-hedge-without-askeach-invalid" to "source.sources.mode: hedge needs sources.askEach",
        "sources-race-not-built" to "source.sources.mode: not built yet",
        "hedge-afterms-99-invalid" to "source.sources.afterMs: whole milliseconds 100 to 60000",
        "hedge-afterms-60001-invalid" to "source.sources.afterMs: whole milliseconds 100 to 60000",
        "askeach-17-values-invalid" to "source.sources.askEach.list: 1 to 16 distinct short words",
        "askeach-value-before-fromstep-invalid" to "source.requests.0.url.movie: no earlier step takes this value: {v.src} in template {base}/s/{v.src}",
        "thumbs-with-files-invalid" to "source.fields.thumbs: only with output master and fields.list",
        "heal-without-followmove-invalid" to "source.heal.redirectMove: needs hosts.followMove",
        "mix-series-without-id-invalid" to "source.pick.titleId: a series needs proof: pick.titleId, or a choose.where comparing with {tmdb} or {imdb}",
    )

    @Test fun validationTextsEqualNode() {
        val failures = mutableListOf<String>()
        for ((name, want) in nodeTexts) {
            val c = cases.firstOrNull { str(it["name"]) == name }
            if (c == null) { failures += "$name: case missing in records3.json"; continue }
            // runsOn "server" (decode with secrets): the device refuses source.secrets first; Node checks the text.
            if (str(c["runsOn"]) == "server") continue
            val got = (SourceSpec.check(c.getValue("record").jsonObject, 3) as? Checked.Invalid)?.errors
            if (got != listOf(want)) failures += "$name\n  want [$want]\n  got  $got"
        }
        assertTrue(failures.joinToString("\n"), failures.isEmpty())
    }

    /** Lead decision L1: `pick.on` is an unknown field, as in Node. */
    @Test fun pickOnIsUnknownLikeNode() {
        val c = cases.first { str(it["name"]) == "e3-none-equals-e2" }
        val rec = c.getValue("record").jsonObject
        val src = rec.getValue("source").jsonObject
        val pick = (src["pick"] as? JsonObject) ?: JsonObject(emptyMap())
        val bad = JsonObject(rec + ("source" to JsonObject(src + ("pick" to JsonObject(pick + ("on" to JsonPrimitive("server")))))))
        val got = (SourceSpec.check(bad, 3) as? Checked.Invalid)?.errors
        assertTrue("$got", got == listOf("source.pick.on: unknown field"))
    }

    /**
     * Wave 1 K14: with `lengthProof.onDevice: false` the app keeps every row whose length mismatches.
     * The two shared wrong-film cases, turned off for the device, give rows and read no variant playlist.
     */
    @Test fun onDeviceFalseKeepsAMismatchedRow() {
        for ((name, rows) in listOf("pageruntime-wrong-film" to 1, "persource-all-wrong-wrongfilm" to 2)) {
            val c = cases.first { str(it["name"]) == name }
            val rec = c.getValue("record").jsonObject
            val src = rec.getValue("source").jsonObject
            val lp = src.getValue("lengthProof").jsonObject
            val off = JsonObject(c + ("record" to JsonObject(rec + ("source" to JsonObject(src + ("lengthProof" to JsonObject(lp + ("onDevice" to JsonPrimitive(false)))))))))
            val (before, _) = run(c)
            assertTrue("$name: the shared case is a wrong film", before[0].outcome == "wrongFilm")
            val (got, unexpected) = run(off)
            val r = got[0]
            assertTrue("$name: ${r.outcome} ${r.message} ${r.why}", r.outcome == "rows" && r.rows.size == rows && unexpected.isEmpty())
            assertTrue("$name: no length read ${r.requests}", r.rows.none { it.containsKey("durationSec") } &&
                r.requests.none { it["url"]?.jsonPrimitive?.content?.endsWith("/720/index.m3u8") == true })
        }
    }

    @Test fun everyTitleVectorMatches() {
        val failures = mutableListOf<String>()
        val vectors = root.getValue("titleVectors").jsonArray.map { it.jsonObject }
        for (v in vectors) {
            val now = str(v["now"])!!.toLong()
            val rows = v.getValue("rows").jsonArray.map { it as? JsonObject }
            val year = str(v["year"])?.toIntOrNull()
            val got = SameTitle.matches(rows, str(v["title"])!!, year, str(v["yearSlack"])?.toInt() ?: 0,
                { r -> str(r["title"]) ?: "" }, { r -> SameTitle.year(r["year"], now) })
            val want = v.getValue("expected").jsonArray.map { it.jsonPrimitive.content.toInt() }
            if (got != want) failures += "${str(v["name"])}: want $want got $got"
        }
        println("[engine-shared3] ${vectors.size - failures.size} of ${vectors.size} title vectors match")
        assertTrue(failures.joinToString("\n"), failures.isEmpty())
    }
}
