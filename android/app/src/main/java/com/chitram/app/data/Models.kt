package com.chitram.app.data

import kotlinx.serialization.Serializable
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/** A card in a row or search result. Shape of /api/rows/:kind and /api/search. */
@Serializable
data class Title(
    val tmdbId: Long,
    val mediaType: String = "movie",
    val title: String = "",
    val poster: String? = null,
    val backdrop: String? = null,
    val year: Int? = null,
    val rating: Double? = null,
    val originalLang: String? = null,
    val overview: String? = null,
) {
    val key: String get() = "$mediaType:$tmdbId"
}

@Serializable
data class SeasonInfo(val number: Int, val name: String = "", val episodes: Int = 0)

/** /api/title/:type/:id/full */
@Serializable
data class TitleFull(
    val tmdbId: Long,
    val mediaType: String = "movie",
    val title: String = "",
    val overview: String? = null,
    val poster: String? = null,
    val backdrop: String? = null,
    val year: Int? = null,
    val rating: Double? = null,
    val genres: List<String> = emptyList(),
    val cast: List<String> = emptyList(),
    val runtimeMin: Int? = null,
    val originalLang: String? = null,
    /** TMDB original_title when the API sends it; Castle tries it after `title`. */
    val originalTitle: String? = null,
    val tagline: String? = null,
    val seasons: Int? = null,
    val seasonList: List<SeasonInfo> = emptyList(),
    /** Cast with photos, in billing order (web CastRow). */
    val credits: List<Credit> = emptyList(),
    val director: List<String> = emptyList(),
    val writers: List<String> = emptyList(),
    val country: List<String> = emptyList(),
    /** For providers keyed by imdb (vaplayer resolves on the device). */
    val imdbId: String? = null,
    /** TMDB title logo path (server pickLogo: original language, en, none); null shows the text title. */
    val logo: String? = null,
    /**
     * The answer carried a `logo` field (Api.decodeFull). False for the short record
     * /full sends when TMDB fails (web lib/catalog.js), which says nothing about the
     * logo: LogoBook then notes nothing, so the next open asks again.
     */
    @kotlinx.serialization.Transient val logoKnown: Boolean = false,
) {
    fun asTitle() = Title(tmdbId, mediaType, title, poster, backdrop, year, rating, originalLang, overview)
}

/** One cast member in /api/title/:type/:id/full `credits`. */
@Serializable
data class Credit(val id: Long, val name: String = "", val character: String? = null, val profile: String? = null)

/** /api/person/:id */
@Serializable
data class Person(val id: Long, val name: String = "", val profile: String? = null, val knownFor: String? = null, val bio: String? = null)

@Serializable
data class PersonResponse(val person: Person? = null, val titles: List<Title> = emptyList())

@Serializable
data class Episode(
    val episode: Int,
    val season: Int,
    val title: String = "",
    val overview: String? = null,
    val still: String? = null,
    val runtimeMin: Int? = null,
    val airDate: String? = null,
    val rating: Double? = null,
)

@Serializable
data class SeasonResponse(val season: Int = 0, val episodes: List<Episode> = emptyList())

@Serializable
data class Level(val height: Int = 0, val quality: String? = null, val bandwidth: Long = 0, val codecs: String? = null, val width: Int = 0)

@Serializable
data class SubtitleRef(val url: String = "", val lang: String? = null, val id: String? = null, val label: String? = null)

/**
 * One measured audio track/rendition (utils/streamSchema.js audio[]). Every field
 * is optional so cached JSON with only `language` still parses.
 */
@Serializable
data class RawAudio(
    val language: String? = null,
    val languageCode: String? = null,
    val name: String? = null,
    val uri: String? = null,
    val channels: Double? = null,
    val codec: String? = null,
    @kotlinx.serialization.SerialName("default") val isDefault: Boolean = false,
)

/** One stream in /api/streams. Canonical shape from utils/streamSchema.js. */
@Serializable
data class RawStream(
    val url: String? = null,
    val provider: String? = null,
    val name: String? = null,
    val title: String? = null,
    val quality: String? = null,
    val levels: List<Level> = emptyList(),
    val languages: List<String> = emptyList(),
    val subtitles: List<SubtitleRef> = emptyList(),
    val container: String? = null,
    val selectableAudio: Boolean = false,
    val hybrid: Boolean = false,
    val codecs: String? = null,
    val videoCodec: String? = null,
    /** null: legacy/unknown metadata; []: provider explicitly found no renditions. */
    val audio: List<RawAudio>? = null,
    val providerGroup: String? = null,
    val serverLabel: String? = null,
    val audioTagsOnly: Boolean = false,
    /** "ts-pmt": [languages] were read from the segment's PMT tags (server vidrock). */
    val languageSource: String? = null,
    /** Availability labels from a catalog, never proof of selectable audio. */
    val catalogLanguages: List<String> = emptyList(),
    val netmirrorCatalog: String? = null,
    /**
     * Upstream url and its request headers, sent when the server's provider
     * config (lib/routing/providerRoutes.js) says a client may skip the VM
     * proxy. `url` stays proxied for older builds. Header values are read as
     * JSON elements so one odd value can never fail the whole parse.
     */
    val directUrl: String? = null,
    val directHeaders: Map<String, kotlinx.serialization.json.JsonElement> = emptyMap(),
    val route: RawRoute? = null,
    /** Server byte check of the row (providers/multimovies.js firstSegmentRefused): ok=false sinks it. */
    val byteCheck: RawByteCheck? = null,
    /**
     * Server lib/media/guessDemotion.js: "guess-failed" (a Telugu label that is a
     * guess and failed 2+ times on this title) or "untagged-ok" (an untagged row
     * that played or passed its byte check). Read by [Ranking.tier].
     */
    val langRank: String? = null,
    /** The row's measured length in seconds (server); null when unknown (PlayPolicy.fullLengthKnown). */
    val durationSec: Double? = null,
    /** The server doubts the row's length: it sorts below every other row ([Ranking.rank]). */
    val lengthSuspect: Boolean = false,
    /** Seek-bar thumbnails `{vtt, sprite?, headers}` (docs/api/thumbnails.md). Read as JSON so an odd value never fails the parse. */
    val thumbnails: kotlinx.serialization.json.JsonElement? = null,
    /** Server `rankFacts` {bad, learned, step} of the weighted order (lib/ordering/lift.js). Read as JSON: an odd value never fails the parse. */
    val rankFacts: kotlinx.serialization.json.JsonElement? = null,
)

/**
 * Seek-bar thumbnails of one row (docs/api/thumbnails.md): a WebVTT track of
 * `url#xywh=` tiles and its sprite, fetched direct with [headers] (HubCloud's
 * video host answers 302 to google.com without its Referer).
 */
@Serializable
data class Thumbnails(val vtt: String, val sprite: String? = null, val headers: Map<String, String> = emptyMap()) {
    companion object {
        private val HEADER_NAMES = listOf("Referer", "Origin", "User-Agent")
        private fun https(value: String?): String? = value?.takeIf { it.length <= 4096 && it.none { c -> c <= ' ' || c == '\u007f' } }
            ?.toHttpUrlOrNull()
            ?.takeIf { it.scheme == "https" && it.username.isEmpty() && it.password.isEmpty() }?.newBuilder()?.fragment(null)?.build()?.toString()

        /** The server field, or null when it is missing or not an https VTT. Only Referer, Origin and User-Agent are kept. */
        fun from(raw: kotlinx.serialization.json.JsonElement?): Thumbnails? {
            val o = raw as? kotlinx.serialization.json.JsonObject ?: return null
            fun str(e: kotlinx.serialization.json.JsonElement?) = (e as? kotlinx.serialization.json.JsonPrimitive)?.takeIf { it.isString }?.content
            val vtt = https(str(o["vtt"])) ?: return null
            val given = o["headers"] as? kotlinx.serialization.json.JsonObject
            val headers = HEADER_NAMES.mapNotNull { name ->
                str(given?.entries?.firstOrNull { it.key.equals(name, true) }?.value)
                    ?.takeIf { it.length <= 1024 && it.none { c -> c == '\r' || c == '\n' || c == '\u0000' } }?.let { name to it }
            }.toMap()
            return Thumbnails(vtt, https(str(o["sprite"])), headers)
        }
    }
}

/** `byteCheck` of a row: ok=false means the server saw its bytes refused (e.g. "segment http 403"). */
@Serializable
data class RawByteCheck(val ok: Boolean? = null, val reason: String? = null)

/** Per-client route for one row: "direct" or "proxy". */
@Serializable
data class RawRoute(val web: String? = null, val apk: String? = null, val proxyOnly: Boolean = false)

@Serializable
data class StreamsResponse(
    val success: Boolean = false,
    val count: Int = 0,
    val partial: Boolean = false,
    val providerTimings: Map<String, Long?> = emptyMap(), // a provider that timed out reports null
    val streams: List<RawStream> = emptyList(),
    /** Providers that threw (strings today; any shape is kept so a change never breaks the parse). */
    val providerErrors: List<kotlinx.serialization.json.JsonElement> = emptyList(),
    /** Provider-specific responses may include usable rows plus an incomplete/error reason. */
    val providerError: String? = null,
    /** Another film with this name exists within a year, or the lookup has not answered: the length rule is strict (PlayPolicy.strictLength). */
    val sameNameFilm: Boolean = false,
    /** The server's same-name lookup: "found", "none", "pending" or "failed" (PlayPolicy.sameNameOf). Null on tv and older answers. */
    val sameNameState: String? = null,
) {
    /**
     * A9: the VM sent only the ready rows (`partial`, PRIMARY_PROVIDERS) or a
     * provider threw. Ask once more with ?full=1, as web/lib/backend.js does.
     */
    val wantsFull: Boolean get() = partial || providerErrors.isNotEmpty() || !providerError.isNullOrEmpty()
}
