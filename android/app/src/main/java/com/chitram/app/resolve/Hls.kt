package com.chitram.app.resolve

import com.chitram.app.data.Level

/** One EXT-X-MEDIA audio rendition, in master order. */
data class AudioTrack(val language: String?, val name: String?, val isDefault: Boolean, val tagged: Boolean = false,
    val uri: String? = null, val channels: Int? = null, val codec: String? = null) {
    /** "Telugu" for te/tel, else the rendition NAME. null when neither says anything. */
    val label: String? get() = if (tagged) com.chitram.app.data.Ranking.languageLabel(language)?.takeIf { com.chitram.app.data.Ranking.languageCode(it) != null }
        else Hls.languageLabel(language)
        ?: com.chitram.app.data.Ranking.languageFromTrackName(name) ?: name?.takeUnless { it.isBlank() || it.equals("audio", true) }
}

data class Master(
    val isMaster: Boolean,
    val audio: List<AudioTrack>,
    val levels: List<Level>,
    /** The FIRST variant's CODECS (codecString: display, audio decoder checks). */
    val codecs: String?,
    /** Every variant's CODECS, master order, distinct. The decoder check needs all: ExoPlayer picks any variant it can decode. */
    val variantCodecs: List<String> = emptyList(),
    /** First variant playlist (absolute), or null for a media playlist. */
    val firstVariant: String?,
) {
    /** Neither a variant nor a segment: mapple's 8-byte "#EXTM3U" dead row. */
    val empty: Boolean get() = !isMaster && levels.isEmpty() && firstVariant == null
}

object Hls {
    /** Same measured-dimension tier rule as lib/media/taggedHlsRow.js. */
    fun tier(width: Int, height: Int): String {
        val byHeight = when { height >= 2000 -> 2160; height >= 1400 -> 1440; height >= 1000 -> 1080; height >= 700 -> 720; height >= 460 -> 480; height > 0 -> 360; else -> 0 }
        val byWidth = when { width >= 1800 -> 1080; width >= 1200 -> 720; width >= 800 -> 480; width > 0 -> 360; else -> 0 }
        return maxOf(byHeight, byWidth).takeIf { it > 0 }?.let { "${it}p" } ?: "Auto"
    }
    private val ATTR = Regex("""([A-Z0-9-]+)=("[^"]*"|[^,]*)""")

    fun attrs(line: String): Map<String, String> =
        ATTR.findAll(line.substringAfter(':')).associate { it.groupValues[1] to it.groupValues[2].trim('"') }

    fun resolve(uri: String, base: String): String = resolveAgainst(base, uri) ?: uri

    fun parse(text: String, base: String): Master {
        val lines = text.lines().map { it.trim() }
        val audio = ArrayList<AudioTrack>()
        val levels = ArrayList<Level>()
        var codecs: String? = null
        val variantCodecs = ArrayList<String>()
        var firstVariant: String? = null
        var isMaster = false
        var hasSegments = false
        var pendingInf: Map<String, String>? = null
        for (l in lines) {
            when {
                l.startsWith("#EXT-X-MEDIA:") -> {
                    val a = attrs(l)
                    if (a["TYPE"] == "AUDIO") audio += AudioTrack(a["LANGUAGE"], a["NAME"], a["DEFAULT"] == "YES",
                        uri = a["URI"]?.let { resolve(it, base) }, channels = a["CHANNELS"]?.substringBefore('/')?.toIntOrNull(), codec = a["CODECS"])
                }
                l.startsWith("#EXT-X-STREAM-INF:") -> { isMaster = true; pendingInf = attrs(l) }
                l.startsWith("#EXTINF") -> hasSegments = true
                l.isNotEmpty() && !l.startsWith("#") && pendingInf != null -> {
                    val a = pendingInf!!
                    pendingInf = null
                    if (firstVariant == null) firstVariant = resolve(l, base)
                    if (codecs == null) codecs = a["CODECS"]
                    a["CODECS"]?.takeIf { it.isNotBlank() && it !in variantCodecs }?.let { variantCodecs += it }
                    val h = a["RESOLUTION"]?.substringAfter('x', "")?.toIntOrNull() ?: 0
                    val w = a["RESOLUTION"]?.substringBefore('x')?.toIntOrNull() ?: 0
                    if (h > 0) levels += Level(height = h, width = w, quality = tier(w, h), bandwidth = a["BANDWIDTH"]?.toLongOrNull() ?: 0, codecs = a["CODECS"])
                }
            }
        }
        val sorted = levels.distinctBy { it.height }.sortedByDescending { it.height }
        // A media playlist (no variants) is still playable when it has segments.
        return Master(isMaster || hasSegments, audio, sorted, codecs, variantCodecs, firstVariant)
    }

    /** First segment (or EXT-X-MAP init) of a media playlist, absolute. */
    fun firstSegment(text: String, base: String): String? {
        for (l in text.lines().map { it.trim() }) {
            if (l.startsWith("#EXT-X-MAP:")) attrs(l)["URI"]?.let { return resolve(it, base) }
            if (l.isNotEmpty() && !l.startsWith("#")) return resolve(l, base)
        }
        return null
    }

    /** Same rule as the player's: Ranking.languageLabel is the one canonicaliser. */
    fun languageLabel(code: String?): String? = com.chitram.app.data.Ranking.languageLabel(code)

    /** Audio languages for ranking: default track first only if the master says so; order kept otherwise. */
    fun languages(audio: List<AudioTrack>): List<String> =
        audio.mapNotNull { it.label }.distinctBy { it.lowercase() }
}
