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

    /**
     * Admin order shares by provider id ([Lift.adminShares]) of the same records, read
     * with [active]. The server lifts its own rows by admin order; a row found on the
     * device never passed through it, so the device adds the same lift (review 2026-12-26).
     */
    @Volatile var adminShares: Map<String, Double> = emptyMap()
        private set

    /** Snapshot of the records' favourites that are on for the APK, and their admin order. */
    fun begin() {
        val all = ProviderRecords.all()
        active = all.filter { it.on && ProviderRecords.favourite(it.id) }.map { it.id }.toSet()
        adminShares = Lift.adminShares(all)
    }

    /** Tests. Also forgets the admin order. */
    internal fun set(ids: Set<String>) { active = ids.map { it.lowercase() }.toSet(); adminShares = emptyMap() }

    /** The admin order share of [provider] in this title's snapshot; 0 when it has no order. */
    fun admin(provider: String?): Double = provider?.let { adminShares[it.lowercase()] } ?: 0.0

    fun of(provider: String?): Boolean = provider != null && provider.lowercase() in active
}
