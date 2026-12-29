package com.chitram.app

import com.chitram.app.data.CodecSupport
import com.chitram.app.engine.Checked
import com.chitram.app.engine.ENGINE_VERSION
import com.chitram.app.engine.EngineDeps
import com.chitram.app.engine.EngineResult
import com.chitram.app.engine.EngineTitle
import com.chitram.app.engine.JsonSourceEngine
import com.chitram.app.engine.SourceSpec
import com.chitram.app.resolve.OnDeviceResolver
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
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.util.Base64

/**
 * Engine 3, step 1 (Node twin: test/engine3Step1.test.js). A record with source.engine 3 and
 * no capability block runs exactly as engine 2: every records2.json case is run with engine 2
 * and with engine 3 on an engine 3 app, and both runs give the same outcome, rows, error and
 * requests. A capability block inside an engine 3 source that is not built is an unknown field.
 */
class Engine3Step1Test {
    private val fixture = listOf(
        File("../test/fixtures/engine-shared/records2.json"),
        File("../../test/fixtures/engine-shared/records2.json"),
    ).first { it.exists() }
    private val cases: List<JsonObject> = Json.parseToJsonElement(fixture.readText()).jsonObject.getValue("cases").jsonArray.map { it.jsonObject }

    private class Fake(answers: JsonArray) {
        private val left = answers.map { it.jsonObject }.toMutableList()
        private val hops = mutableMapOf<String, JsonObject>()
        val requests = mutableListOf<JsonObject>()
        val client: OkHttpClient = OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request()
            val url = req.url.toString()
            // Masters are read in parallel: the lists are shared between OkHttp threads.
            synchronized(this) { answer(req, url) }
        }.build()

        private fun answer(req: okhttp3.Request, url: String): Response {
            hops.remove(url)?.let { return respond(req, it) }
            requests += buildJsonObject {
                put("url", url)
                put("headers", buildJsonObject { for (n in req.headers.names()) put(n, req.header(n)) })
                if (req.method != "GET") put("method", req.method)
                req.body?.let { b -> put("body", Buffer().also { b.writeTo(it) }.readUtf8()) }
            }
            val i = left.indexOfFirst { it["url"]?.jsonPrimitive?.content == url }
            if (i < 0) throw java.io.IOException("unexpected request $url")
            val a = left.removeAt(i)
            val final = (a["finalUrl"] as? JsonPrimitive)?.content
            if (final != null && final != url) {
                hops[final] = a
                return Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(302).message("fake")
                    .header("Location", final).body(ByteArray(0).toResponseBody(null)).build()
            }
            return respond(req, a)
        }

        private fun respond(req: okhttp3.Request, a: JsonObject): Response {
            val body = a["bytesBase64"]?.jsonPrimitive?.content?.let { Base64.getDecoder().decode(it) }
                ?: (a["text"]?.jsonPrimitive?.content ?: "").toByteArray()
            return Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(a.getValue("status").jsonPrimitive.content.toInt()).message("fake")
                .apply { (a["headers"] as? JsonObject)?.forEach { (k, v) -> header(k, v.jsonPrimitive.content) } }
                .body(body.toResponseBody("application/octet-stream".toMediaType())).build()
        }
    }

    private fun str(v: JsonElement?) = (v as? JsonPrimitive)?.takeIf { it !is JsonNull }?.content

    private fun withEngine(record: JsonObject, n: Int): JsonObject {
        val source = record.getValue("source").jsonObject
        return JsonObject(record + ("source" to JsonObject(source + ("engine" to JsonPrimitive(n)))))
    }

    /** One run as plain text: outcome, rows, error, message, requests. Only the engine number in a message may differ. */
    private fun run(c: JsonObject, record: JsonObject): String = runBlocking {
        val fake = Fake(c["answers"]?.jsonArray ?: JsonArray(emptyList()))
        val t = c.getValue("title").jsonObject
        val title = EngineTitle(str(t["type"])!!, str(t["tmdbId"])!!.toLong(), str(t["season"])?.toInt() ?: 0, str(t["episode"])?.toInt() ?: 0)
        val now = str(c["now"])!!.toLong()
        val runtime = str(c["runtimeMinutes"])?.toDouble()?.toInt()
        val imdb = str(c["imdb"])
        val info = str(t["titleText"]) to str(t["year"])
        val out = when (val checked = SourceSpec.check(record)) {
            is Checked.Newer -> "skipped ${checked.needs}"
            is Checked.Invalid -> "invalid ${checked.errors}"
            is Checked.Ok -> when (val r = JsonSourceEngine(fake.client, EngineDeps(imdbOf = { _, _ -> imdb }, runtimeMinutes = { runtime }, now = { now },
                titleInfo = { _, _ -> info })).resolve(checked.record, title)) {
                is EngineResult.Rows -> "rows ${r.proof} " + buildJsonArray {
                    r.rows.forEach { row ->
                        val s = OnDeviceResolver.toSource(row, CodecSupport { _, _ -> null })
                        add(buildJsonObject {
                            put("provider", s.provider); put("url", s.url); put("quality", s.quality)
                            put("progressive", s.progressive); put("dash", s.dash)
                            put("languages", buildJsonArray { s.languages.forEach { add(JsonPrimitive(it)) } })
                            put("audio", buildJsonArray { s.audio.forEach { a -> add(buildJsonObject { put("language", a.language); put("name", a.name) }) } })
                            put("subtitles", buildJsonArray { s.subtitles.forEach { x -> add(buildJsonObject { put("url", x.url); put("lang", x.lang); put("label", x.label) }) } })
                            put("headers", buildJsonObject { s.headers.forEach { (k, v) -> put(k, v) } })
                            put("durationSec", s.durationSec)
                        })
                    }
                }
                is EngineResult.Failed -> "error ${r.status} ${r.throttled} ${r.retryAfterMs} ${r.message}"
                else -> r.toString()
            }
        }
        // requestsUnordered { from: i } (parallel reads): the first i in order, the rest as a set, as EngineShared2Test.
        val from = ((c.getValue("expected").jsonObject["requestsUnordered"] as? JsonObject)?.get("from")?.let { str(it)?.toInt() }) ?: fake.requests.size
        val req = synchronized(fake) { fake.requests.toList() }.let { all -> all.take(from).map { it.toString() } + all.drop(from).map { it.toString() }.sorted() }
        "$out requests $req".replace(Regex("engine [23]\\b"), "engine N")
    }

    @Test fun appRunsEngine3() {
        assertEquals(3, ENGINE_VERSION)
        val rec = cases.first { str(it["name"]) == "engine-3-skipped" }.getValue("record").jsonObject
        assertTrue(SourceSpec.check(withEngine(rec, 3)) is Checked.Ok)
        assertEquals(Checked.Newer("fx2-future", 4), SourceSpec.check(rec))
        // An engine 2 app still skips an engine 3 record.
        assertEquals(Checked.Newer("fx2-future", 3), SourceSpec.check(withEngine(rec, 3), 2))
    }

    @Test fun everyRecords2CaseAsEngine3EqualsEngine2() {
        assertEquals(44, cases.size)
        val failures = mutableListOf<String>()
        var rows = 0
        for (c in cases) {
            val record = c.getValue("record").jsonObject
            val two = run(c, withEngine(record, 2))
            val three = run(c, withEngine(record, 3))
            if (two.startsWith("rows")) rows++
            if (two != three) failures += "${str(c["name"])}\n  engine 2 $two\n  engine 3 $three"
        }
        assertTrue(failures.joinToString("\n"), failures.isEmpty())
        assertTrue("rows cases $rows", rows >= 24)
        println("[engine3-step1] ${cases.size} of ${cases.size} records2.json cases equal as engine 3 ($rows with rows)")
    }

    private val base3: JsonObject = Json.parseToJsonElement("""
        {"id":"fx3","label":"Fx3","type":"json-source","state":"testing","checks":{"runtime":true},"hostRoutes":[],
         "source":{"engine":3,"accepts":{"movie":true,"tv":false,"id":"tmdb"},"base":"https://api.t.example",
           "requestUrls":{"movie":"{base}/f/{tmdb}"},"pick":{"item":"","titleId":"id"},"output":"files","fields":{"list":"files","url":"url"}}}
    """).jsonObject

    private fun withSourceKey(rec: JsonObject, k: String, v: JsonElement): JsonObject =
        JsonObject(rec + ("source" to JsonObject(rec.getValue("source").jsonObject + (k to v))))

    @Test fun capabilityBlocksInsideEngine3SourceNotBuiltAreUnknown() {
        assertTrue(SourceSpec.check(base3) is Checked.Ok)
        val blocks = SourceSpec.CAPABILITY_BLOCKS - "pick"
        assertEquals(18, blocks.size)
        // Engine 3 section 2: the built blocks are checked by their own rules; a block not built
        // is an unknown field, as any other key (wave 0 fault 8: no hand-kept not-built list).
        // Wave 2: "languages" is built (keys.md W4, W14, W15, W22).
        val notBuilt = setOf("session", "throttle", "playback")
        // App gdcine: "delegate" is built as hand-over parts, checked whole by their own rules (HandOverParts.check).
        val handOver = setOf("delegate")
        assertEquals(blocks.toSet(), com.chitram.app.engine.Capabilities.BUILT + notBuilt + handOver)
        for (k in blocks) {
            val got = SourceSpec.check(withSourceKey(base3, k, JsonObject(emptyMap())))
            if (k in notBuilt) assertEquals(Checked.Invalid("fx3", listOf("source.$k: unknown field")), got)
            else if (k in handOver) assertTrue("$k: $got", got is Checked.Invalid && "source.$k: unknown field" !in got.errors &&
                got.errors.any { it.startsWith("source.$k.") })
            else assertTrue("$k: $got", got is Checked.Ok || (got is Checked.Invalid && "source.$k: unknown field" !in got.errors))
            // Engine 2 is unchanged: the same key is unknown there.
            assertEquals(Checked.Invalid("fx3", listOf("source.$k: unknown field")),
                SourceSpec.check(withEngine(withSourceKey(base3, k, JsonObject(emptyMap())), 2)))
        }
    }

    @Test fun blockAtTopLevelIsRefusedAsInEngine2() {
        val rec = JsonObject(base3 + ("gate" to JsonObject(emptyMap())))
        assertEquals(Checked.Invalid("fx3", listOf("gate: a capability block lives inside source and needs source.engine 3")), SourceSpec.check(rec))
    }

    @Test fun budgetMsSaysTheRecordEngineLikeNode() {
        assertEquals(Checked.Invalid("fx3", listOf("source.budgetMs: not with engine 3: set limits.budgetMs (clamped)")),
            SourceSpec.check(withSourceKey(base3, "budgetMs", JsonPrimitive(1000))))
    }
}
