package com.chitram.app.data

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull

/**
 * The provider records the app reads (docs/provider-architecture.md sections 1, 8).
 * Shipped values ([ShippedProviders]) first; the `providers` list of the last good
 * resolve-config replaces them ([use], called by ResolveConfigStore). A bad or missing
 * field keeps the shipped value; a provider missing from the list keeps its shipped
 * record. Lookups ignore case. The map is immutable and swapped whole, so any thread
 * may read it.
 */
object ProviderRecords {
    val SHIPPED: Map<String, ProviderRecord> = ShippedProviders.LIST.associateBy { it.id }

    @Volatile private var byId: Map<String, ProviderRecord> = SHIPPED

    fun all(): Collection<ProviderRecord> = byId.values
    fun get(id: String?): ProviderRecord? = id?.let { byId[it.lowercase()] }
    /** The record's label, or null for an unknown provider (never an invented one). */
    fun label(id: String?): String? = get(id)?.label
    fun group(id: String?): String? = get(id)?.group
    /** False only when a record says the provider is off for the APK. An unknown provider is not turned off here. */
    fun on(id: String?): Boolean = get(id)?.on ?: true

    /**
     * Ids whose served record says `favourite: true` (an admin setting, owner decision
     * 2026-12-26). Kept beside the records because [ProviderRecord] is generated
     * (ShippedProviders.kt); read it as [ProviderRecord.favourite]. Default: none.
     */
    @Volatile private var favs: Set<String> = emptySet()

    fun favourite(id: String?): Boolean = id != null && id.lowercase() in favs

    /** True once a config's records were used; before that every record is the shipped one. */
    @Volatile var loaded = false
        private set

    /** Makes [records] (a parsed config's list) and its [favourites] the current ones. */
    fun use(records: Map<String, ProviderRecord>, favourites: Set<String> = emptySet()) {
        byId = records; favs = favourites; loaded = true
        Favourites.landed()
    }

    /** Tests: the shipped records, as before any config was read. */
    internal fun resetToShipped() { byId = SHIPPED; favs = emptySet(); loaded = false }

    /**
     * The ids of [list] whose entry has a boolean `favourite` that is true and that are in
     * [records]. Not an array, a missing, string or other value: not a favourite. A
     * duplicate id keeps the first entry, as [parse] does.
     */
    fun favourites(list: JsonElement?, records: Map<String, ProviderRecord>): Set<String> {
        val arr = list as? JsonArray ?: return emptySet()
        val out = LinkedHashSet<String>()
        val seen = HashSet<String>()
        for (e in arr) {
            val o = e as? JsonObject ?: continue
            val id = o.str("id")?.takeIf { ID.matches(it) } ?: continue
            if (!seen.add(id)) continue
            if (o.bool("favourite") == true && id in records) out += id
        }
        return out
    }

    private val ID = Regex("^[a-z0-9]{2,30}$")
    private val RESOLVE_ON = setOf("server", "device", "both")
    private val STATES = setOf("off", "testing", "on")

    /**
     * [base] overlaid with the served `providers` list. Not an array: [base] unchanged.
     * An entry without a valid id is skipped; a duplicate id keeps the first entry.
     * A provider the app does not ship is added only with a valid label.
     */
    fun parse(list: JsonElement?, base: Map<String, ProviderRecord> = SHIPPED): Map<String, ProviderRecord> {
        val arr = list as? JsonArray ?: return base
        val out = LinkedHashMap(base)
        val seen = HashSet<String>()
        for (e in arr) {
            val o = e as? JsonObject ?: continue
            val id = o.str("id")?.takeIf { ID.matches(it) } ?: continue
            if (!seen.add(id)) continue
            val old = base[id] ?: o.label()?.let { ProviderRecord(id, it, null, null, false, "server", false, true, false) } ?: continue
            out[id] = overlay(old, o)
        }
        return out
    }

    private fun overlay(d: ProviderRecord, o: JsonObject): ProviderRecord {
        val client = o["client"] as? JsonObject
        return d.copy(
            label = o.label() ?: d.label,
            group = if (o["group"] == JsonNull) null else o.str("group")?.takeIf { it.length <= 60 } ?: d.group,
            order = if (o["order"] == JsonNull) null else o.prim("order")?.takeIf { !it.isString }?.intOrNull ?: d.order,
            on = on(d.on, o.str("state")?.takeIf { it in STATES }, (o["surfaces"] as? JsonObject)?.bool("apk")),
            resolveOn = o.str("resolveOn")?.takeIf { it in RESOLVE_ON } ?: d.resolveOn,
            needsProxy = (o["needsProxy"] as? JsonObject)?.bool("apk") ?: d.needsProxy,
            race = client?.bool("race") ?: d.race,
            muxedTs = client?.bool("muxedTs") ?: d.muxedTs,
            retryFirst404 = client?.bool("retryFirst404") ?: d.retryFirst404,
            rankLast = client?.bool("rankLast") ?: d.rankLast,
            audioHalf = client?.bool("audioHalf") ?: d.audioHalf,
        )
    }

    /**
     * `state == on && surfaces.apk`. A missing or bad half never turns a provider on:
     * it keeps the shipped value, and the valid half can only turn it off.
     */
    private fun on(shipped: Boolean, state: String?, apk: Boolean?): Boolean = when {
        state != null && apk != null -> state == "on" && apk
        state != null -> state == "on" && shipped
        apk != null -> apk && shipped
        else -> shipped
    }

    private fun JsonObject.label(): String? = str("label")?.takeIf { it.length <= 60 && it.none { c -> c.isISOControl() } }
    private fun JsonObject.prim(k: String): JsonPrimitive? = (this[k] as? JsonPrimitive)?.takeIf { it !is JsonNull }
    private fun JsonObject.str(k: String): String? = prim(k)?.takeIf { it.isString }?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }
    private fun JsonObject.bool(k: String): Boolean? = prim(k)?.takeIf { !it.isString }?.booleanOrNull
}

/** The admin's favourite flag of this provider in the live records ([ProviderRecords.favourite]). */
val ProviderRecord.favourite: Boolean get() = ProviderRecords.favourite(id)
