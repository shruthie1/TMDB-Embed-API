package com.chitram.app.data

import com.chitram.app.BuildConfig
import kotlinx.serialization.Serializable

/** Same versioned descriptor compiled into web and Android from discovery.v1.json. */
@Serializable
data class DiscoveryContract(
    val version: Int,
    val leadingRows: List<Descriptor>,
    val genreRows: List<Genre>,
    val tailRows: List<Descriptor>,
    val personalizedAfter: String,
    /** The home hero row: TMDB trending today in the viewer's languages (web /api/rows/hero). */
    val hero: Hero = Hero(),
) {
    /** [count] slides; an open Home asks again at expiry, never sooner than [minRefreshSec]. */
    @Serializable data class Hero(val kind: String = "hero", val count: Int = 6, val minRefreshSec: Int = 60)
    @Serializable data class Descriptor(val kind: String, val label: String, val thin: Int = 1,
        val type: String = "movie", val sort: String = "popularity.desc",
        /** A chart (top10): never deduped, so its rank badges are the real order. Its titles still claim later rows. */
        val ranked: Boolean = false,
        /** Show and claim only the first [limit] titles (Top 10); 0 = no cap. */
        val limit: Int = 0)
    @Serializable data class Genre(val id: Int, val label: String)
    companion object {
        val bundled: DiscoveryContract by lazy {
            Api.json.decodeFromString(serializer(), BuildConfig.DISCOVERY_CONTRACT).also {
                require(it.version == 1) { "Unsupported discovery contract" }
            }
        }
    }
}
