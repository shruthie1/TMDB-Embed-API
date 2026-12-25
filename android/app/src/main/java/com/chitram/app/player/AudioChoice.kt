package com.chitram.app.player

import com.chitram.app.data.Source

object AudioChoice {
    /** One audio track that matches the wanted language: its place and channel count. */
    data class Track(val group: Int, val index: Int, val channels: Int, val selected: Boolean)

    /**
     * Owner 2026-12-19: Telugu 5.1 over Telugu 2.0 when the device can play it.
     * The most channels within [maxChannels]; equal counts keep the selected
     * track, then list order. When none fits, the fewest channels. A channel
     * count of -1 (unset) counts as 2.
     */
    fun best(tracks: List<Track>, maxChannels: Int): Track? {
        if (tracks.isEmpty()) return null
        fun ch(t: Track) = if (t.channels > 0) t.channels else 2
        val fits = tracks.filter { ch(it) <= maxChannels }
        if (fits.isEmpty()) return tracks.minByOrNull { ch(it) }
        val top = fits.maxOf { ch(it) }
        val atTop = fits.filter { ch(it) == top }
        return atTop.firstOrNull { it.selected } ?: atTop.first()
    }

    /**
     * Channels this device plays, by media3's own rule (DefaultTrackSelector
     * 1.5.x isAudioFormatWithinAudioChannelCountConstraints, AAC): a TV is not
     * constrained; a phone needs API 32+ and a spatializer that is supported,
     * available and enabled. Else 2. So an emulator phone is 2: the likely
     * reason an earlier emulator run picked 2ch over 5.1.
     */
    fun deviceMaxChannels(context: android.content.Context, isTv: Boolean): Int {
        if (isTv) return 8
        if (android.os.Build.VERSION.SDK_INT < 32) return 2
        return runCatching {
            val am = context.getSystemService(android.media.AudioManager::class.java) ?: return 2
            val sp = am.spatializer
            if (sp.immersiveAudioLevel != android.media.Spatializer.SPATIALIZER_IMMERSIVE_LEVEL_NONE && sp.isAvailable && sp.isEnabled) 8 else 2
        }.getOrDefault(2)
    }

    /**
     * The audio languages to try, best first: [lead] (the player pick, else
     * prefs.preferredAudio), then the saved [langs] codes in the viewer order.
     * With none saved, every supported Indian language, Telugu first (web audioLanguageOrder).
     */
    fun order(lead: String?, langs: List<String>): List<String> {
        // English counts only when it is the one saved language; with any Indian
        // language saved it is left out, so an Indian title starts as before and an
        // English film keeps its Telugu dub first (2026-12-25, web audioLanguageOrder).
        val saved = if (langs.size > 1) langs.filter { it != "en" } else langs
        val base = saved.ifEmpty { com.chitram.app.data.LanguagePrefs.LANGS.map { it.code }.filter { it != "en" } }
            .map { com.chitram.app.data.LanguagePrefs.label(it) }
        return (listOfNotNull(lead) + base).distinctBy { it.lowercase() }
    }

    /**
     * Every item in the first language of [order] that any item matches. Empty when
     * none does: then media3's own pick (the manifest DEFAULT) stands. 2026-12-20:
     * langs te,ta,hi on a hi+ta row played Hindi because only Telugu was tried.
     */
    fun <T> firstInOrder(order: List<String>, items: List<T>, matches: (T, String) -> Boolean): List<T> {
        for (want in order) {
            val hit = items.filter { matches(it, want) }
            if (hit.isNotEmpty()) return hit
        }
        return emptyList()
    }

    /** The first language of [order] that [carried] (a muxed row's file languages) holds; null when none. */
    fun firstCarried(order: List<String>, carried: List<String>): String? =
        order.firstOrNull { w -> carried.any { com.chitram.app.data.Ranking.sameLanguage(it, w) } }

    fun knownLanguage(value: String?): Boolean = com.chitram.app.data.Ranking.isKnownAudioLanguage(value)
    fun languages(source: Source): List<String> = com.chitram.app.data.Ranking.playableAudioLanguages(source)
    fun index(sources: List<Source>): Map<String, List<Source>> = buildMap {
        for (source in sources) for (language in languages(source)) {
            val rows = get(language).orEmpty()
            if (rows.none { it.id == source.id }) put(language, rows + source)
        }
    }
    fun candidates(sources: List<Source>, language: String, tried: Set<String> = emptySet()): List<Source> =
        index(sources).entries.firstOrNull { com.chitram.app.data.Ranking.sameLanguage(it.key, language) }?.value.orEmpty()
            .filter { !it.unsupported && it.id !in tried }

    fun source(key: String, sources: List<Source>): Pair<Source, String?>? {
        if (!key.startsWith("src:")) return null
        val rest = key.removePrefix("src:")
        val source = sources.sortedByDescending { it.id.length }.firstOrNull { rest == it.id || rest.startsWith("${it.id}:") } ?: return null
        val language = rest.removePrefix(source.id).removePrefix(":").takeIf { it.isNotBlank() }
        val offered = languages(source)
        val canonical = com.chitram.app.data.Ranking.languageLabel(language)
        if (language != null && (canonical == null || offered.none { com.chitram.app.data.Ranking.sameLanguage(it, canonical) })) return null
        return source to canonical
    }
}
