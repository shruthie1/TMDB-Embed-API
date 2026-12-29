package com.chitram.app.old53ec

// Copy of the 53ec1ae engine file (app 1.2.112, ENGINE_VERSION 2): the installed app's reader, for the old-app guard tests only. Do not edit.

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject

/**
 * Served json-source records the device runs (resolve-config `providers` list).
 * Fed from ResolveConfig beside ProviderRecords.use. A record that needs a newer
 * engine, or that this app finds invalid, is skipped alone and logged once; every
 * other record stays. A skip is not a provider failure: the title gets VM rows,
 * as if the record said resolveOn server (review clients.md F5).
 */
object EngineRecords {
    @Volatile private var records: List<EngineRecord> = emptyList()
    @Volatile private var skips: Map<String, String> = emptyMap()
    private val logged = java.util.Collections.synchronizedSet(HashSet<String>())

    /** Where skip lines go. Tests replace it. */
    @Volatile var log: (String) -> Unit = { android.util.Log.i("Chitram", it) }

    /** The resolve-config `providers` list, read from the raw document; null when absent or not JSON. */
    fun providersOf(body: String?): JsonElement? =
        body?.let { runCatching { Json.parseToJsonElement(it).jsonObject["providers"] }.getOrNull() }

    /** Replaces the records from a served `providers` list. Never throws. */
    fun use(list: JsonElement?) {
        val ok = ArrayList<EngineRecord>()
        val skipped = LinkedHashMap<String, String>()
        for (e in (list as? JsonArray).orEmpty()) {
            val entry = e as? JsonObject ?: continue
            if (text(entry["type"]) != "json-source") continue
            val resolveOn = text(entry["resolveOn"])
            if (resolveOn != "device" && resolveOn != "both") continue
            // Spec 9 F10: a record with secrets is server only: skipped, logged `<id>: server only (secrets)`.
            if ((entry["source"] as? JsonObject)?.containsKey("secrets") == true) {
                val sid = text(entry["id"]) ?: "?"
                skipped[sid] = "server only (secrets)"
                if (logged.add("$sid|secrets")) runCatching { log("[engine] skip $sid: server only (secrets)") }
                continue
            }
            val result = runCatching { SourceSpec.check(entry) }.getOrElse { Checked.Invalid(text(entry["id"]) ?: "?", listOf("check failed: ${it.javaClass.simpleName}")) }
            val (id, why) = when (result) {
                is Checked.Ok -> {
                    val r = result.record
                    if (ok.any { it.id == r.id } || skipped.containsKey(r.id)) r.id to "duplicate id"
                    else { if (on(entry)) ok.add(r); continue }
                }
                is Checked.Newer -> result.id to "needs engine ${result.needs}, app has $ENGINE_VERSION"
                is Checked.Invalid -> result.id to "invalid: ${result.errors.take(5).joinToString("; ")}"
            }
            skipped[id] = why
            if (logged.add("$id|$why")) runCatching { log("[engine] skip $id: $why") }
        }
        records = ok
        skips = skipped
    }

    /** Records the device runs: resolveOn device or both, state on, surfaces.apk true. */
    fun device(): List<EngineRecord> = records

    /** id -> why, for every served device record this app skipped. */
    fun skipped(): Map<String, String> = skips

    private fun on(entry: JsonObject): Boolean =
        text(entry["state"]) == "on" && ((entry["surfaces"] as? JsonObject)?.get("apk") as? JsonPrimitive)?.let { !it.isString && it.content == "true" } == true

    private fun text(v: JsonElement?): String? = (v as? JsonPrimitive)?.takeIf { it.isString }?.content
}
