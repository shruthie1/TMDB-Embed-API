package com.chitram.app.data

import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.serializer

/** Public catalogue state. Legacy servers omit status; lists remain backwards compatible. */
@Serializable
data class CatalogTitles(
    val titles: List<Title> = emptyList(),
    val status: String = "success",
    val stale: Boolean = false,
    val fetchedAt: Long? = null,
    val expiresAt: Long? = null,
    /** /api/search only: matching people (SearchModel.people draws the line). Other catalogs omit it. */
    val people: List<SearchPerson> = emptyList(),
) {
    val degraded: Boolean get() = stale || status == "degraded"
}

/** One of a person's best-known titles, as /api/search sends it. */
@Serializable
data class KnownTitle(val tmdbId: Long, val mediaType: String = "movie", val title: String = "", val year: Int? = null)

/**
 * A person result from /api/search (web lib/catalog.js fromPerson). [rank] is the
 * person's place in the merged ranked list; null sorts after the titles.
 */
@Serializable
data class SearchPerson(
    val tmdbId: Long,
    val name: String = "",
    val profile: String? = null,
    val knownFor: String? = null,
    val knownForTitles: List<KnownTitle> = emptyList(),
    val rank: Int? = null,
)

/** Private device cache, never viewer history. Freshness belongs to each pool, not a global clock. */
class CatalogSnapshotStore(private val kv: KeyValue, private val now: () -> Long = System::currentTimeMillis) {
    @Serializable data class Snapshot(val titles: List<Title>, val fetchedAt: Long, val expiresAt: Long)
    private val key = "catalog-snapshots:v1"
    private val serializer = MapSerializer(String.serializer(), Snapshot.serializer())
    private var loaded: Map<String, Snapshot>? = null
    private fun read(): Map<String, Snapshot> {
        val current = loaded ?: kv.get(key)?.takeIf { it.length <= MAX_CHARS }?.let {
            runCatching { Api.json.decodeFromString(serializer, it) }.getOrNull()
        }.orEmpty()
        val time = now()
        return current.filterValues { time - it.fetchedAt in 0..MAX_STALE_MS }.also { loaded = it }
    }

    @Synchronized fun get(pool: String): Snapshot? = read()[pool]
    @Synchronized fun fresh(pool: String): Boolean = get(pool)?.let { now() < it.expiresAt } == true
    @Synchronized fun put(pool: String, result: CatalogTitles) {
        // An outage must never renew a last-good pool's age or replace its contents.
        if (result.degraded || result.status !in setOf("success", "empty")) return
        val time = now()
        val fetched = (result.fetchedAt ?: time).coerceAtMost(time)
        if (time - fetched > MAX_STALE_MS) return
        val expires = minOf(result.expiresAt ?: (fetched + FRESH_MS), fetched + FRESH_MS)
        val next = (read() + (pool to Snapshot(result.titles.take(MAX_TITLES), fetched, expires)))
            .entries.sortedByDescending { it.value.fetchedAt }.take(MAX_POOLS).associate { it.toPair() }.toMutableMap()
        var encoded = Api.json.encodeToString(serializer, next)
        while (encoded.length > MAX_CHARS && next.isNotEmpty()) {
            next.remove(next.minBy { it.value.fetchedAt }.key)
            encoded = Api.json.encodeToString(serializer, next)
        }
        loaded = next.toMap()
        kv.put(key, encoded)
    }
    companion object {
        const val FRESH_MS = 6L * 60 * 60 * 1000
        const val MAX_STALE_MS = 48L * 60 * 60 * 1000
        const val MAX_POOLS = 64
        const val MAX_TITLES = 40
        const val MAX_CHARS = 1_500_000
    }
}

/** Jobs may finish after cancellation; commit only when the request generation is still current. */
class CatalogGeneration {
    private var value = 0L
    fun next(): Long = ++value
    fun current(id: Long): Boolean = value == id
}

/** Local, explainable preference ranking; raw viewing signals never leave the device. */
object DiscoveryRanking {
    fun recommendations(titles: List<Title>, langs: List<String>, seed: Title?, finished: Set<String>,
        seedKeys: Set<String> = setOfNotNull(seed?.key)): List<Title> = titles.distinctBy { it.key }
        .filterNot { it.key in finished || it.key in seedKeys }
        .sortedByDescending { t ->
            val at = langs.indexOf(t.originalLang)
            (if (at < 0) 0 else (langs.size - at) * 10) +
                (if (seed?.originalLang != null && t.originalLang == seed.originalLang) 2 else 0)
        }
}
