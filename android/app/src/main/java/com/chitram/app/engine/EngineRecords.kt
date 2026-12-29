package com.chitram.app.engine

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
 *
 * The APK ships the same entries (data/ShippedEngineRecords.kt, written by
 * tools/build-provider-files.js), so the records run with no server and nothing
 * saved. A served list replaces them per record ([pick]).
 */
object EngineRecords {
    /** Where skip lines go. Tests replace it. Set before the first [use]: the shipped records are checked then. */
    @Volatile var log: (String) -> Unit = { android.util.Log.i("Chitram", it) }
    private val logged = java.util.Collections.synchronizedSet(HashSet<String>())
    @Volatile private var records: List<EngineRecord> = emptyList()
    @Volatile private var skips: Map<String, String> = emptyMap()

    /** The resolve-config `providers` list, read from the raw document; null when absent or not JSON. */
    fun providersOf(body: String?): JsonElement? =
        body?.let { runCatching { Json.parseToJsonElement(it).jsonObject["providers"] }.getOrNull() }

    /** The resolve-config `version`, read from the raw document; null when absent. */
    fun versionOf(body: String?): Int? =
        body?.let { runCatching { (Json.parseToJsonElement(it).jsonObject["version"] as? JsonPrimitive)?.takeIf { p -> !p.isString }?.content?.toIntOrNull() }.getOrNull() }

    /** The shipped entries, parsed once. */
    private val shipped: List<JsonObject> by lazy {
        com.chitram.app.data.ShippedEngineRecords.LIST.mapNotNull { runCatching { Json.parseToJsonElement(it) as? JsonObject }.getOrNull() }
    }

    /**
     * Replaces the records from a served `providers` list of config [version] (null: unknown, taken
     * as current). Not a list (missing, broken): the shipped records. Never throws.
     */
    fun use(list: JsonElement?, version: Int? = null) {
        val (ok, skipped) = checked(entries(list, version))
        records = ok
        skips = skipped
    }

    /** The records [use] would run for this list and [version], without changing what runs. Never throws. */
    fun select(list: JsonElement?, version: Int? = null): List<EngineRecord> = checked(entries(list, version)).first

    private fun entries(list: JsonElement?, version: Int?): List<JsonObject> {
        val served = (list as? JsonArray)?.mapNotNull { it as? JsonObject }
        val newer = version == null || version >= com.chitram.app.data.ShippedEngineRecords.VERSION
        return if (served == null) shipped else pick(served, shipped, newer)
    }

    /**
     * Served entries over the shipped ones, per id:
     * - served off (state not on, or surfaces.apk false): off, whatever its version;
     * - served list older than the APK's ([newer] false): the shipped entry, and shipped ids it lacks stay;
     * - served list as new or newer: the served entry; a served device entry this app cannot run
     *   (invalid, newer engine, secrets) falls back to the shipped one; an id it lacks is gone.
     */
    private fun pick(served: List<JsonObject>, shipped: List<JsonObject>, newer: Boolean): List<JsonObject> {
        val mine = shipped.associateBy { text(it["id"]) }
        val seen = HashSet<String>()
        val out = ArrayList<JsonObject>()
        for (e in served) {
            val id = text(e["id"])
            val own = id?.let { mine[it] }
            if (id == null || !seen.add(id) || own == null || off(e)) { out += e; continue }
            out += when {
                !newer -> own
                !forDevice(e) || runs(e) -> e
                else -> own.also { if (logged.add("$id|shipped")) runCatching { log("[engine] $id: served record not runnable here; shipped record runs") } }
            }
        }
        if (!newer) for (e in shipped) if (text(e["id"]) !in seen) out += e
        return out
    }

    private fun off(e: JsonObject): Boolean =
        (text(e["state"])?.let { it != "on" } ?: false) ||
            ((e["surfaces"] as? JsonObject)?.get("apk") as? JsonPrimitive)?.let { !it.isString && it.content == "false" } == true

    private fun forDevice(e: JsonObject): Boolean = text(e["type"]) == "json-source" && text(e["resolveOn"]).let { it == "device" || it == "both" }

    /** The same rules as [run]: public secrets only, every private field held, the record checks Ok. */
    private fun runs(e: JsonObject): Boolean {
        val src = e["source"] as? JsonObject
        if (!secretsRunHere(src)) return false
        val id = text(e["id"])
        if (src != null && id != null && EngineSecrets.missingPrivate(id, src) != null) return false
        return runCatching { SourceSpec.check(e) is Checked.Ok }.getOrDefault(false)
    }

    /** Spec 9 F10 with the public-secret rule (EngineSecrets): only engine 3 secrets read from a served config field run here. */
    private fun secretsRunHere(src: JsonObject?): Boolean =
        src?.containsKey("secrets") != true || (JsonSourceEngine.versionOf(src) >= 3 && EngineSecrets.allPublic(src))

    private fun checked(list: List<JsonObject>): Pair<List<EngineRecord>, Map<String, String>> {
        val ok = ArrayList<EngineRecord>()
        val skipped = LinkedHashMap<String, String>()
        for (entry in list) {
            if (text(entry["type"]) != "json-source") continue
            val resolveOn = text(entry["resolveOn"])
            if (resolveOn != "device" && resolveOn != "both") continue
            // Spec 9 F10: a record with secrets is server only: skipped, logged `<id>: server only (secrets)`.
            // Public-secret rule (EngineSecrets): an engine 3 secret read from a served config field runs here.
            val src = entry["source"] as? JsonObject
            if (!secretsRunHere(src)) {
                val sid = text(entry["id"]) ?: "?"
                skipped[sid] = "server only (secrets)"
                if (logged.add("$sid|secrets")) runCatching { log("[engine] skip $sid: server only (secrets)") }
                continue
            }
            // A private field this app holds no compiled value for: skipped (the value is never served).
            val pid = text(entry["id"])
            val missing = if (src != null && pid != null) EngineSecrets.missingPrivate(pid, src) else null
            if (pid != null && missing != null) {
                skipped[pid] = "private field $missing has no value in this app"
                if (logged.add("$pid|private")) runCatching { log("[engine] skip $pid: private field $missing has no value in this app") }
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
        return ok to skipped
    }

    /** Records the device runs: resolveOn device or both, state on, surfaces.apk true. */
    fun device(): List<EngineRecord> = records

    /** id -> why, for every served device record this app skipped. */
    fun skipped(): Map<String, String> = skips

    private fun on(entry: JsonObject): Boolean =
        text(entry["state"]) == "on" && ((entry["surfaces"] as? JsonObject)?.get("apk") as? JsonPrimitive)?.let { !it.isString && it.content == "true" } == true

    private fun text(v: JsonElement?): String? = (v as? JsonPrimitive)?.takeIf { it.isString }?.content

    // Last: every property above is set before the shipped records are read.
    init { use(null) }
}
