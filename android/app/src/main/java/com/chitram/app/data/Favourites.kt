package com.chitram.app.data

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

/**
 * Favourite servers (docs/provider-architecture.md section 6), stored on this device
 * only: never sent to the server or analytics. Key [KEY], a JSON array of provider ids
 * in lower case, the same content as web localStorage `chitram:favourite-providers:v1`.
 * Ids are kept as stored: an unknown or off provider stays stored and does nothing.
 * Broken stored data means no favourites, never a crash.
 */
class FavouriteStore(private val kv: KeyValue) {
    companion object {
        const val KEY = "favouriteProviders.v1"
        private val ID = Regex("^[a-z0-9]{2,30}$")

        /** Ids in [raw], lower case, in stored order, once each. Anything unreadable gives none. */
        fun parse(raw: String?): List<String> {
            if (raw.isNullOrBlank()) return emptyList()
            val arr = runCatching { Json.parseToJsonElement(raw) as? JsonArray }.getOrNull() ?: return emptyList()
            return arr.mapNotNull { e -> (e as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull?.trim()?.lowercase()?.takeIf { ID.matches(it) } }.distinct()
        }
    }

    private val lock = Any()

    fun ids(): List<String> = synchronized(lock) { parse(runCatching { kv.get(KEY) }.getOrNull()) }

    fun isFavourite(id: String): Boolean = id.lowercase() in ids()

    /** Turns [id] on or off and returns the new state. Other stored ids, unknown ones included, stay. */
    fun toggle(id: String): Boolean = synchronized(lock) {
        val key = id.lowercase()
        val now = ids()
        val on = key !in now
        val next = if (on) now + key else now - key
        runCatching { kv.put(KEY, JsonArray(next.map { JsonPrimitive(it) }).toString()) }
        on
    }
}

/**
 * The favourites the order uses. Read from [FavouriteStore] when a title opens
 * ([begin]), so a change in Settings counts from the next title and never
 * restarts what is playing.
 */
object Favourites {
    @Volatile var active: Set<String> = emptySet()
        private set

    fun begin(store: FavouriteStore) { active = store.ids().toSet() }

    /** Tests. */
    internal fun set(ids: Set<String>) { active = ids.map { it.lowercase() }.toSet() }

    fun of(provider: String?): Boolean = provider != null && provider.lowercase() in active
}
