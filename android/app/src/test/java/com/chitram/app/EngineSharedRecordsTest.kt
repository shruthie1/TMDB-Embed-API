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
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.util.Base64

/**
 * Engine 1 parity: every case in the shared test/fixtures/engine-shared/records.json
 * (written by Node engine 1) run through the Kotlin engine. Answers come from a fake
 * transport keyed by url (an OkHttp interceptor in front of the real client, so the
 * app's `fetch` runs); every request is recorded with only the headers the engine set.
 */
class EngineSharedRecordsTest {
    private val fixture = listOf(
        File("../test/fixtures/engine-shared/records.json"),
        File("../../test/fixtures/engine-shared/records.json"),
    ).first { it.exists() }
    private val cases: List<JsonObject> = Json.parseToJsonElement(fixture.readText()).jsonObject.getValue("cases").jsonArray.map { it.jsonObject }

    private class Fake(answers: JsonArray) {
        private val left = answers.map { it.jsonObject }.toMutableList()
        val requests = mutableListOf<JsonObject>()
        val unexpected = mutableListOf<String>()
        val client: OkHttpClient = OkHttpClient.Builder().addInterceptor { chain ->
            // One request at a time: versions are read in parallel, and find-then-remove on the shared
            // answers gave a request the wrong answer about 1 run in 10 (2026-12-26).
            synchronized(left) {
                val req = chain.request()
                val url = req.url.toString()
                requests += buildJsonObject {
                    put("url", url)
                    put("headers", buildJsonObject { for (n in req.headers.names()) put(n, req.header(n)) })
                }
                val i = left.indexOfFirst { it["url"]?.jsonPrimitive?.content == url }
                if (i < 0) { unexpected += url; throw java.io.IOException("unexpected request $url") }
                val a = left.removeAt(i)
                val body = a["bytesBase64"]?.jsonPrimitive?.content?.let { Base64.getDecoder().decode(it) }
                    ?: (a["text"]?.jsonPrimitive?.content ?: "").toByteArray()
                Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(a.getValue("status").jsonPrimitive.content.toInt()).message("fake")
                    .apply { (a["headers"] as? JsonObject)?.forEach { (k, v) -> header(k, v.jsonPrimitive.content) } }
                    .body(body.toResponseBody("application/octet-stream".toMediaType())).build()
            }
        }.build()
    }

    private fun str(v: JsonElement?) = (v as? JsonPrimitive)?.takeIf { it !is JsonNull }?.content

    /** The row projection from what the app plays: OnDeviceResolver.toSource of the engine's Resolved. */
    internal fun project(r: Resolved): JsonObject {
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
        }
    }

    /** Runs one case; returns (outcome, rows, error, requests, unexpected). */
    private fun run(c: JsonObject): List<Any?> = runBlocking {
        val fake = Fake(c["answers"]?.jsonArray ?: JsonArray(emptyList()))
        val t = c.getValue("title").jsonObject
        val title = EngineTitle(str(t["type"])!!, str(t["tmdbId"])!!.toLong(), str(t["season"])?.toInt() ?: 0, str(t["episode"])?.toInt() ?: 0)
        val now = str(c["now"])!!.toLong()
        val runtime = str(c["runtimeMinutes"])?.toDouble()?.toInt()
        val imdb = str(c["imdb"])
        val checked = SourceSpec.check(c.getValue("record").jsonObject)
        val result: Any = when (checked) {
            is Checked.Newer -> "skipped"
            is Checked.Invalid -> "invalid: ${checked.errors}"
            is Checked.Ok -> JsonSourceEngine(fake.client, EngineDeps(imdbOf = { _, _ -> imdb }, runtimeMinutes = { runtime }, now = { now })).resolve(checked.record, title)
        }
        val outcome = when (result) {
            is EngineResult.Rows -> "rows"
            is EngineResult.NotListed -> "notListed"
            is EngineResult.Failed -> "error"
            is EngineResult.WrongFilm -> "wrongFilm"
            else -> result.toString()
        }
        val rows = (result as? EngineResult.Rows)?.rows.orEmpty().map(::project)
        val error = (result as? EngineResult.Failed)?.let { f ->
            buildJsonObject {
                f.status?.let { put("status", it) }
                put("throttled", f.throttled)
                f.retryAfterMs?.let { put("retryAfterSec", it / 1000) }
            }
        }
        listOf(outcome, rows, error, JsonArray(fake.requests), fake.unexpected, (result as? EngineResult.Failed)?.message)
    }

    @Test fun everySharedRecordCaseMatchesNodeEngine1() {
        assertTrue("records.json has cases", cases.size >= 10)
        val failures = mutableListOf<String>()
        for (c in cases) {
            val name = str(c["name"])
            val exp = c.getValue("expected").jsonObject
            val (outcome, rows, error, requests, unexpected, message) = run(c).let { Six(it) }
            fun check(what: String, want: Any?, got: Any?) { if (want != got) failures += "$name $what\n  want $want\n  got  $got" }
            check("outcome", str(exp["outcome"]), outcome)
            check("rows", exp["rows"] ?: JsonArray(emptyList()), JsonArray(rows as List<JsonObject>))
            check("error", exp["error"], error)
            check("requests", exp["requests"], requests)
            check("unexpected requests", emptyList<String>(), unexpected)
            if (outcome == "error") println("[engine-shared] $name error: $message")
        }
        assertTrue(failures.joinToString("\n"), failures.isEmpty())
        println("[engine-shared] ${cases.size} of ${cases.size} records.json cases match")
    }

    @Test fun engine99IsSkipped() {
        val c = cases.first { str(it["name"]) == "engine-99-skipped" }
        assertEquals("skipped", run(c)[0])
        assertEquals("skipped", str(c.getValue("expected").jsonObject["outcome"]))
    }

    private class Six(l: List<Any?>) {
        val a = l[0]; val b = l[1]; val c = l[2]; val d = l[3]; val e = l[4]; val f = l[5]
        operator fun component1() = a; operator fun component2() = b; operator fun component3() = c
        operator fun component4() = d; operator fun component5() = e; operator fun component6() = f
    }
}
