package com.chitram.app.data

/**
 * The favourite servers the weighted order lifts (docs/provider-architecture.md
 * section 6). An admin setting (owner decision 2026-12-26): the `favourite` flag of
 * the live provider records ([ProviderRecords.favourite]). Viewers never see or set it.
 * Read once per title ([begin]), so a live change never reorders what is playing
 * (one exception: [landed]).
 */
object Favourites {
    @Volatile private var fav: Set<String> = emptySet()
    @Volatile private var shares: Map<String, Double> = emptyMap()
    // This title's snapshot was taken before the first config was read (only shipped
    // records: no custom server, no admin order), and nothing was ranked with it yet.
    @Volatile private var beforeConfig = false
    @Volatile private var used = false

    /** The favourite ids of this title's snapshot. A read is a ranking: it fixes the snapshot. */
    val active: Set<String> get() { used = true; return fav }

    /**
     * Admin order shares by provider id ([Lift.adminShares]) of the same records, read
     * with [active]. The server lifts its own rows by admin order; a row found on the
     * device never passed through it, so the device adds the same lift (review 2026-12-26).
     */
    val adminShares: Map<String, Double> get() { used = true; return shares }

    /** Snapshot of the records' favourites that are on for the APK, and their admin order. */
    fun begin() {
        val all = ProviderRecords.all()
        fav = all.filter { it.on && ProviderRecords.favourite(it.id) }.map { it.id }.toSet()
        shares = Lift.adminShares(all)
        beforeConfig = !ProviderRecords.loaded
        used = false
    }

    /**
     * Called by [ProviderRecords.use]. A snapshot taken before the first config is taken
     * again, once, if nothing was ranked with it yet; any other live change waits for the
     * next title. Web twin: weightedOrder.js current().
     */
    internal fun landed() { if (beforeConfig && !used) begin() }

    /** Tests. Also forgets the admin order. */
    internal fun set(ids: Set<String>) { fav = ids.map { it.lowercase() }.toSet(); shares = emptyMap(); beforeConfig = false; used = false }

    /** The admin order share of [provider] in this title's snapshot; 0 when it has no order. */
    fun admin(provider: String?): Double = provider?.let { shares[it.lowercase()] } ?: 0.0

    fun of(provider: String?): Boolean = provider != null && provider.lowercase() in fav
}
