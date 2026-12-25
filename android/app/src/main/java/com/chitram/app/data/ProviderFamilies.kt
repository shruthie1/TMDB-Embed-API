package com.chitram.app.data

/**
 * UI grouping never changes the provider identity used for routes, headers or playback reports.
 * The row's own providerGroup and serverLabel (from the server) win; the provider record fills in.
 */
object ProviderFamilies {
    /** Asked directly since 2026-12-25: its own group, also for a saved row or an older server that still says MultiMovies. */
    private fun hubcloud(source: Source) = source.provider.equals("hubcloud", ignoreCase = true)
    fun group(source: Source): String =
        if (hubcloud(source)) ProviderRecords.group(source.provider) ?: "HubCloud"
        else source.providerGroup ?: ProviderRecords.group(source.provider) ?: source.provider
    /**
     * The row's server name. Without one, the record label of a grouped provider (it tells
     * the rows of one group apart); an ungrouped provider shows its own name, as before.
     */
    fun label(source: Source): String? = source.serverLabel ?: ProviderRecords.get(source.provider)?.takeIf { it.group != null }?.label
}
