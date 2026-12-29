package com.chitram.app

import com.chitram.app.data.Level
import com.chitram.app.data.SubtitleRef
import com.chitram.app.data.Thumbnails
import com.chitram.app.resolve.AudioTrack
import com.chitram.app.resolve.Resolved
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import java.io.File

/**
 * Saved expected rows for the replay tests. The compiled resolvers that once gave the "old" side of
 * each replay are gone; their answers on every recorded case were saved first (outcome, message,
 * every row field, requests) and each replay now compares the engine with those saved rows, by the
 * same rules as before. The files hold signed addresses, so they live with the private cassettes in
 * ~/.chitram-fixtures/saved-rows (-Dchitram.savedRows or CHITRAM_SAVED_ROWS), never in the repo.
 * A cassette whose saved rows are missing fails the test: the check never turns into a skip.
 */
object SavedRows {
    val root: File = File(System.getProperty("chitram.savedRows") ?: System.getenv("CHITRAM_SAVED_ROWS")
        ?: File(System.getProperty("user.home"), ".chitram-fixtures/saved-rows").path)

    /** One row the compiled resolver gave; [quality] and [progressive] are set for the row kinds that carried them beside the row. */
    class Item(val r: Resolved, val quality: String? = null, val progressive: Boolean? = null)
    class Saved(val outcome: String, val message: String?, val rows: List<Item>, val requests: List<String> = emptyList(), val misses: List<String> = emptyList())

    fun file(suite: String, case: String): File = File(File(root, suite), case.replace('/', '~') + ".json")

    /** The saved answer of the compiled resolver for [case] of [suite]. */
    fun load(suite: String, case: String): Saved {
        val f = file(suite, case)
        if (!f.isFile) throw AssertionError("no saved rows for $suite/$case (${f.path}): the replay cannot compare")
        return decode(Json.parseToJsonElement(f.readText()) as JsonObject)
    }

    /** A saved document as written by the compiled side of a replay that keeps its own row format (VidBolt). */
    fun loadRaw(suite: String, case: String): JsonObject {
        val f = file(suite, case)
        if (!f.isFile) throw AssertionError("no saved rows for $suite/$case (${f.path}): the replay cannot compare")
        return Json.parseToJsonElement(f.readText()) as JsonObject
    }

    private fun encode(s: Saved): JsonObject = buildJsonObject {
        put("outcome", s.outcome); put("message", s.message)
        put("rows", buildJsonArray { s.rows.forEach { i -> add(buildJsonObject { put("r", resolved(i.r)); put("quality", i.quality); put("progressive", i.progressive) }) } })
        put("requests", strs(s.requests)); put("misses", strs(s.misses))
    }

    private fun decode(o: JsonObject): Saved = Saved(o.s("outcome")!!, o.s("message"),
        o.arr("rows").map { it as JsonObject; Item(resolvedOf(it["r"] as JsonObject), it.s("quality"), (it["progressive"] as? JsonPrimitive)?.booleanOrNull) },
        o.strList("requests"), o.strList("misses"))

    private fun strs(l: List<String>) = buildJsonArray { l.forEach { add(JsonPrimitive(it)) } }
    private fun map(m: Map<String, String>) = buildJsonObject { m.forEach { (k, v) -> put(k, v) } }

    private fun resolved(r: Resolved): JsonObject = buildJsonObject {
        put("provider", r.provider); put("label", r.label); put("url", r.url); put("headers", map(r.headers)); put("segmentToken", r.segmentToken)
        put("audio", buildJsonArray { r.audio.forEach { a -> add(buildJsonObject {
            put("language", a.language); put("name", a.name); put("isDefault", a.isDefault); put("tagged", a.tagged); put("uri", a.uri); put("channels", a.channels); put("codec", a.codec)
        }) } })
        put("levels", buildJsonArray { r.levels.forEach { l -> add(buildJsonObject {
            put("height", l.height); put("quality", l.quality); put("bandwidth", l.bandwidth); put("codecs", l.codecs); put("width", l.width)
        }) } })
        put("codecs", r.codecs); put("muxed", r.muxed); put("key", r.key)
        put("subtitles", buildJsonArray { r.subtitles.forEach { s -> add(buildJsonObject { put("url", s.url); put("lang", s.lang); put("id", s.id); put("label", s.label) }) } })
        put("languages", strs(r.languages)); put("audioTagsOnly", r.audioTagsOnly); put("catalogLanguages", strs(r.catalogLanguages))
        put("netmirrorCatalog", r.netmirrorCatalog); put("incomplete", r.incomplete); put("dash", r.dash); put("videoCodec", r.videoCodec)
        put("variantCodecs", strs(r.variantCodecs)); put("segmentRefused", r.segmentRefused); put("progressive", r.progressive)
        put("thumbnails", r.thumbnails?.let { t -> buildJsonObject { put("vtt", t.vtt); put("sprite", t.sprite); put("headers", map(t.headers)) } } ?: JsonNull)
        put("durationSec", r.durationSec); put("repairId", r.repairId); put("quality", r.quality)
    }

    private fun resolvedOf(o: JsonObject): Resolved = Resolved(
        provider = o.s("provider")!!, label = o.s("label")!!, url = o.s("url")!!, headers = o.strMap("headers"), segmentToken = o.s("segmentToken"),
        audio = o.arr("audio").map { it as JsonObject; AudioTrack(it.s("language"), it.s("name"), it.b("isDefault"), it.b("tagged"), it.s("uri"), it.i("channels"), it.s("codec")) },
        levels = o.arr("levels").map { it as JsonObject; Level(it.i("height") ?: 0, it.s("quality"), it.l("bandwidth") ?: 0, it.s("codecs"), it.i("width") ?: 0) },
        codecs = o.s("codecs"), muxed = o.b("muxed"), key = o.s("key"),
        subtitles = o.arr("subtitles").map { it as JsonObject; SubtitleRef(it.s("url") ?: "", it.s("lang"), it.s("id"), it.s("label")) },
        languages = o.strList("languages"), audioTagsOnly = o.b("audioTagsOnly"), catalogLanguages = o.strList("catalogLanguages"),
        netmirrorCatalog = o.s("netmirrorCatalog"), incomplete = o.b("incomplete"), dash = o.b("dash"), videoCodec = o.s("videoCodec"),
        variantCodecs = o.strList("variantCodecs"), segmentRefused = o.b("segmentRefused"), progressive = o.b("progressive"),
        thumbnails = (o["thumbnails"] as? JsonObject)?.let { Thumbnails(it.s("vtt")!!, it.s("sprite"), it.strMap("headers")) },
        durationSec = (o["durationSec"] as? JsonPrimitive)?.doubleOrNull, repairId = o.s("repairId"), quality = o.s("quality"),
    )

    private fun JsonObject.s(k: String): String? = (this[k] as? JsonPrimitive)?.takeIf { it !is JsonNull }?.contentOrNull
    private fun JsonObject.b(k: String): Boolean = (this[k] as? JsonPrimitive)?.booleanOrNull == true
    private fun JsonObject.i(k: String): Int? = (this[k] as? JsonPrimitive)?.intOrNull
    private fun JsonObject.l(k: String): Long? = (this[k] as? JsonPrimitive)?.longOrNull
    private fun JsonObject.arr(k: String): List<JsonElement> = (this[k] as? JsonArray).orEmpty()
    private fun JsonObject.strList(k: String): List<String> = arr(k).map { (it as JsonPrimitive).content }
    private fun JsonObject.strMap(k: String): Map<String, String> = (this[k] as? JsonObject).orEmpty().mapValues { (it.value as JsonPrimitive).content }
}
