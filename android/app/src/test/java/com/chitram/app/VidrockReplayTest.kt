package com.chitram.app

import com.chitram.app.engine.Checked
import com.chitram.app.engine.SourceSpec
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.util.Base64
import java.util.zip.GZIPInputStream
import java.util.zip.GZIPOutputStream

/**
 * GAPS step 9: the app engine runs the shared json-source record of the server whose answer
 * holds keyed link values (decode.field), replayed from the wave 2 cassettes, against the server
 * engine's rows on the same cassettes (/api/streams rows from tools/provider-fixtures/run-case.js
 * --mode replay). Both live in the repo as a clean fixture (test resources fixtures/<id>-replay:
 * <case>/cassette.json.gz and node.json, made by tools/provider-fixtures/replay-fixture.js: example
 * hosts, no tokens, paths or addresses), so the test runs in a clean checkout. No network. The table
 * goes to build/<id>-replay.md.
 *
 * [hookRun] false: the cassette's link values are opened here and the record runs without its
 * decode block (every other key exercised). true: the record as served, with its decode hook.
 */
abstract class SharedRecordReplay(private val id: String, private val hookRun: Boolean) {
    private val root = File(System.getProperty("user.dir")).let { if (File(it, "lib/providers/records.json").isFile) it else it.parentFile.parentFile }
    private fun wave2(): File? = File(root, "android/app/src/test/resources/fixtures/$id-replay").takeIf { it.isDirectory }
    private fun str(v: JsonElement?) = (v as? JsonPrimitive)?.takeIf { it.isString }?.content

    fun shared(): JsonObject = Json.parseToJsonElement(File(root, "lib/providers/records.json").readText()).jsonObject
        .getValue("providers").jsonArray.map { it.jsonObject }.first { str(it["id"]) == id }

    /** The record the device runs: served fields only, resolveOn both; without hooks, no secrets or decode block. */
    open fun deviceRecord(): JsonObject {
        val rec = shared()
        val src = rec.getValue("source").jsonObject
        val s2 = served(if (hookRun) src else JsonObject(src - "secrets" - "decode"))
        return JsonObject(rec - "config" + ("source" to s2) + ("resolveOn" to JsonPrimitive("both")))
    }

    /** The served config section the hook run reads its secrets from. */
    open fun servedConfig(): JsonObject = (shared()["config"] as? JsonObject) ?: JsonObject(emptyMap())

    /** Opens one keyed value (test fixture transform only, for the hook-free run). */
    abstract fun openValue(value: String, rec: JsonObject): String

    /** A copy of the cassette: global-fetch answers also as http (node-fetch and OkHttp readers), link values opened when [hookRun] is false. */
    private fun prepared(src: File, rec: JsonObject): File {
        val c = Json.parseToJsonElement(GZIPInputStream(src.inputStream()).readBytes().toString(Charsets.UTF_8)).jsonObject
        val entries = c.getValue("entries").jsonArray.map { it.jsonObject }
        val httpUrls = entries.filter { str(it["kind"]) == "http" }.mapNotNull { str(it["url"]) }.toSet()
        val twins = entries.filter { str(it["kind"]) == "fetch" && str(it["url"]) !in httpUrls }.map { e ->
            val headers = (e["headers"] as? JsonArray).orEmpty().mapNotNull { it as? JsonArray }
            val gz = headers.any { str(it[0])?.equals("content-encoding", true) == true && str(it[1])?.contains("gzip") == true }
            var body = Base64.getDecoder().decode(str(e["body"]).orEmpty())
            if (gz && body.isNotEmpty()) body = runCatching { GZIPInputStream(body.inputStream()).readBytes() }.getOrDefault(body)
            if (!hookRun && str(e["url"])?.contains("/api/") == true && (e["status"] as? JsonPrimitive)?.content == "200") body = openAnswer(body, rec)
            JsonObject(e + ("kind" to JsonPrimitive("http")) + ("body" to JsonPrimitive(Base64.getEncoder().encodeToString(body))) +
                ("headers" to JsonArray(headers.filterNot { Regex("^(content-encoding|content-length|transfer-encoding)$", RegexOption.IGNORE_CASE).matches(str(it[0]).orEmpty()) })))
        }
        val out = JsonObject(c + ("entries" to JsonArray(entries + twins)))
        val f = File.createTempFile("$id-", ".json.gz").apply { deleteOnExit() }
        GZIPOutputStream(f.outputStream()).use { it.write(out.toString().toByteArray()) }
        return f
    }

    private fun openAnswer(body: ByteArray, rec: JsonObject): ByteArray {
        val j = runCatching { Json.parseToJsonElement(body.toString(Charsets.UTF_8)) }.getOrNull() as? JsonObject ?: return body
        return JsonObject(j.mapValues { (_, v) ->
            val o = v as? JsonObject ?: return@mapValues v
            val u = str(o["url"])
            if (u.isNullOrEmpty()) o else JsonObject(o + ("url" to JsonPrimitive(openValue(u, rec))))
        }).toString().toByteArray()
    }

    private fun nodeRan(o: JsonObject): Wave1Replay.Ran = Wave1Replay.Ran(str(o["outcome"])!!, str(o["message"]),
        (o["rows"] as JsonArray).map { it.jsonObject }.map { r ->
            fun set(k: String) = (r[k] as? JsonArray).orEmpty().mapNotNull { str(it) }.toSet()
            Wave1Replay.Row(str(r["url"])!!, set("languages"), set("audio"), set("subtitles"),
                (r["qualities"] as? JsonArray).orEmpty().mapNotNull { (it as? JsonPrimitive)?.content?.toIntOrNull() }.toSet(),
                (r["headers"] as? JsonObject).orEmpty().mapValues { str(it.value).orEmpty() }, null, false)
        }, emptyList(), emptyList())

    /** The prepared cassette for wave 2 case [name], or null when the fixtures are not on this machine. */
    fun cassette(name: String): Wave1Replay.Cassette? {
        val f = wave2()?.let { File(it, "$name/cassette.json.gz") }?.takeIf { it.isFile } ?: return null
        return Wave1Replay.Cassette(prepared(f, shared()))
    }

    fun run(): Int {
        val dir = wave2()
        val base = dir?.let { File(it, "node.json") }
        assertTrue("replay fixture in the repo: fixtures/$id-replay", dir != null && base!!.isFile)
        val node = Json.parseToJsonElement(base!!.readText()).jsonObject
        val entry = deviceRecord()
        val checked = SourceSpec.check(entry)
        assertEquals("device record check: $checked", true, checked is Checked.Ok)
        val rec = (checked as Checked.Ok).record
        val table = StringBuilder("case | server outcome | app outcome | rows server/app | lost rows | lost langs | lost subs | lost qualities | lost headers | gained\n")
        table.append("---|---|---|---|---|---|---|---|---|---\n")
        val perRow = StringBuilder()
        var lost = 0
        var caseOnly = 0
        for ((name, v) in node) {
            val cas = File(dir, "$name/cassette.json.gz")
            assertTrue("fixture case $name", cas.isFile)
            val c = Wave1Replay.Cassette(prepared(cas, shared()))
            val old = nodeRan(v.jsonObject)
            val served = servedConfig()
            val new = Wave1Replay.runEngine(c, rec, c.title, if (hookRun) { _, field -> served[field] } else null)
            val d = Wave1Replay.Diff(old, new)
            // The server's stream schema writes a region tag in lower case ("Portuguese (br)"); the app keeps
            // the site's case ("Portuguese (BR)"). Same url, same words: counted as case-only, not lost.
            val appSubs = new.rows.flatMap { it.subtitles }
            val subsLost = d.lostSubtitles.filter { o -> appSubs.none { it.equals(o, ignoreCase = true) } }
            caseOnly += d.lostSubtitles.size - subsLost.size
            lost += d.lost - d.lostSubtitles.size + subsLost.size
            // Outcome kind must match when the server gave no row (not listed stays not listed; an error stays an error).
            if (old.rows.isEmpty() && old.outcome != new.outcome && !(old.outcome == "failed" && new.outcome == "threw")) lost++
            table.append("$name | ${old.outcome} | ${new.outcome}${new.message?.let { " (${it.take(60)})" } ?: ""} | ${old.rows.size}/${new.rows.size} | ${d.lostRows.size} | ${d.lostLanguages.size} | " +
                "${subsLost.size} | ${d.lostQualities.size} | ${d.lostHeaders.size} | ${d.gained.size}${if (d.gained.isNotEmpty()) " " + d.gained.take(3).joinToString("; ") { it.take(50) } else ""}\n")
            for ((who, r) in listOf("server" to old, "app" to new)) for (row in r.rows)
                perRow.append("$name | $who | ${row.url.substringAfter("://").substringBefore('/')} | langs ${row.languages.sorted()} audio ${row.audio.sorted()} | subs ${row.subtitles.size} | headers ${row.headers.keys.sorted()} | q ${row.qualities.sorted()}\n")
            if (d.lostSubtitles.isNotEmpty()) perRow.append("$name | subtitles differing (case-only ${d.lostSubtitles.size - subsLost.size}) ${d.lostSubtitles.take(3)} | app has ${new.rows.flatMap { it.subtitles }.toSet().minus(old.rows.flatMap { it.subtitles }.toSet()).take(3)}\n")
            if (new.misses.isNotEmpty()) perRow.append("$name | app misses ${new.misses.size}: ${new.misses.take(2).joinToString { it.take(80) }}\n")
        }
        val out = File("build/$id-replay${if (hookRun) "" else "-nohook"}.md")
        out.parentFile.mkdirs()
        out.writeText(table.toString() + "\nsubtitle tags differing only in letter case (not lost): $caseOnly\n\ncase | side | host | languages | subtitles | header names | qualities\n---|---|---|---|---|---|---\n" + perRow)
        println(out.readText())
        return lost
    }
}

/** The hook-free run: link values opened by the fixture, every other key on the app engine. */
class VidrockReplayTest : SharedRecordReplay("vidrock", hookRun = false) {
    override fun openValue(value: String, rec: JsonObject): String {
        // Fixture transform: base64url, 12 byte IV, body, 16 byte tag, AES-256-GCM, key = the record's config key (hex).
        val key = (rec["config"] as JsonObject)["key"].let { (it as JsonPrimitive).content }
        val buf = Base64.getDecoder().decode(value.replace('-', '+').replace('_', '/').let { it + "=".repeat((4 - it.length % 4) % 4) })
        val c = javax.crypto.Cipher.getInstance("AES/GCM/NoPadding")
        c.init(javax.crypto.Cipher.DECRYPT_MODE, javax.crypto.spec.SecretKeySpec(key.chunked(2).map { it.toInt(16).toByte() }.toByteArray(), "AES"),
            javax.crypto.spec.GCMParameterSpec(128, buf.copyOfRange(0, 12)))
        return String(c.doFinal(buf.copyOfRange(12, buf.size)), Charsets.UTF_8)
    }

    @Test fun appEngineLosesNothingAgainstServerEngine() = assertEquals(0, run())
}

/** clientDoc.deviceSource: the app never receives heal.startHost (where the server starts a title). */
internal fun served(src: JsonObject): JsonObject {
    val heal = src["heal"] as? JsonObject ?: return src
    return JsonObject(src + ("heal" to JsonObject(heal - "startHost")))
}

/** The record as served: secrets read from the served config field, the decode hook on each link value. */
class VidrockHookReplayTest : SharedRecordReplay("vidrock", hookRun = true) {
    override fun openValue(value: String, rec: JsonObject): String = value

    @Test fun appEngineWithTheHookLosesNothingAgainstServerEngine() = assertEquals(0, run())
}

/**
 * General rule for private settings (CastleTV row 144 on every hook): a served key that does not open the
 * link values is tried once more with the key this APK ships; nothing is lost.
 */
class VidrockBadServedKeyReplayTest : SharedRecordReplay("vidrock", hookRun = true) {
    override fun openValue(value: String, rec: JsonObject): String = value
    override fun servedConfig(): JsonObject {
        val c = super.servedConfig()
        val k = (c["key"] as JsonPrimitive).content
        return JsonObject(c + ("key" to JsonPrimitive(k.map { if (it == '0') '1' else '0' }.joinToString(""))))
    }

    @Test fun aBadServedKeyFallsBackToTheShippedKey() = assertEquals(0, run())
}
