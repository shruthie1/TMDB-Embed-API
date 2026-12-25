package com.chitram.app.data

/** UI grouping never changes the provider identity used for routes, headers or playback reports. */
object ProviderFamilies {
    private val mm=mapOf("multimovies" to "VidBolt", "vidrift" to "Vidrift", "insertunit" to "Insertunit", "vidout" to "VIDOUT", "gdmirror" to "GD mirror", "cineverse" to "Cineverse", "nexus" to "Nexus")
    /** Asked directly since 2026-12-25: its own group, also for a saved row or an older server that still says MultiMovies. */
    private fun hubcloud(source: Source) = source.provider.equals("hubcloud", ignoreCase = true)
    fun group(source: Source): String = if(hubcloud(source)) "HubCloud" else source.providerGroup ?: if(source.provider.lowercase() in mm) "MultiMovies" else source.provider
    fun label(source: Source): String? = source.serverLabel ?: if(hubcloud(source)) "HubCloud" else mm[source.provider.lowercase()]
}
