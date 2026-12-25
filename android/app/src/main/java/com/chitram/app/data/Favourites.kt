package com.chitram.app.data

/**
 * The favourite servers the weighted order lifts (docs/provider-architecture.md
 * section 6). An admin setting (owner decision 2026-12-26): the `favourite` flag of
 * the live provider records ([ProviderRecords.favourite]). Viewers never see or set it.
 * Read once per title ([begin]), so a live change never reorders what is playing.
 */
object Favourites {
    @Volatile var active: Set<String> = emptySet()
        private set

    /** Snapshot of the records' favourites that are on for the APK. */
    fun begin() { active = ProviderRecords.all().filter { it.on && ProviderRecords.favourite(it.id) }.map { it.id }.toSet() }

    /** Tests. */
    internal fun set(ids: Set<String>) { active = ids.map { it.lowercase() }.toSet() }

    fun of(provider: String?): Boolean = provider != null && provider.lowercase() in active
}
