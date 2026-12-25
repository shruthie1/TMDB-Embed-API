package com.chitram.app.data

/**
 * UI grouping never changes the provider identity used for routes, headers or playback reports.
 * A provider's own group (its record) wins over the row's: a saved row or an older server may
 * still say MultiMovies for a server that has had its own group since 2026-12-26.
 */
object ProviderFamilies {
    fun group(source: Source): String =
        ProviderRecords.group(source.provider) ?: source.providerGroup ?: source.provider
    /**
     * The row's server name. Without one, the record label of a grouped provider (it tells
     * the rows of one group apart); an ungrouped provider shows its own name, as before.
     */
    fun label(source: Source): String? = source.serverLabel ?: ProviderRecords.get(source.provider)?.takeIf { it.group != null }?.label
}
