package com.chitram.app.data

import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/**
 * Kotlin port of web/lib/backend.js (toSource, sourceHeight, rankSources and the
 * remembered-provider reorder in resolveLive) and web/lib/player/trackChoices.js.
 *
 * Telugu-first: the scarce resource is LANGUAGE, not pixels, so resolution
 * never re-sorts inside a tier (the server's order stands). A row the device
 * cannot decode ranks last.
 *
 * Serializable so resolve.StreamCache keeps rows whole on the device (every tag).
 */
@kotlinx.serialization.Serializable
data class Source(
    val id: String,
    val provider: String,
    val label: String,
    val url: String,
    val progressive: Boolean,
    val quality: String,
    val levels: List<Level>,
    val languages: List<String>,
    val selectableAudio: Boolean,
    val hybrid: Boolean,
    val subtitles: List<SubtitleRef>,
    val videoCodec: String?,
    val codecString: String?,
    val unsupported: Boolean,
    /** Set for a row resolved on this device (its resolver's name); null for backend rows. */
    val onDevice: String? = null,
    /** Sent on every player request for this row (provider Referer/Origin). */
    val headers: Map<String, String> = emptyMap(),
    /** vaplayer host token: appended as ?token= to every request that lacks one. */
    val segmentToken: String? = null,
    /** Actual known rendition languages; null keeps legacy metadata fallback. */
    val audioLanguages: List<String>? = null,
    val providerGroup: String? = null,
    val serverLabel: String? = null,
    val audioTagsOnly: Boolean = false,
    /** "ts-pmt" when the server read [languages] from the segment's PMT tags. */
    val languageSource: String? = null,
    /** Read-only catalog availability, separate from playable language choices. */
    val catalogLanguages: List<String> = emptyList(),
    val netmirrorCatalog: String? = null,
    /** The provider returned usable rows while more catalogs/dubs remain unresolved. */
    val incomplete: Boolean = false,
    /**
     * Languages whose first in-stream rendition has its own uri (web
     * sourceAudioRenditions `uri`). Add-audio tries these donors first (I4).
     */
    val uriLanguages: List<String> = emptyList(),
    /** Upstream url the APK plays first (DirectRoute.directOf); null = the row's `url` only. */
    val directUrl: String? = null,
    /** Headers for [directUrl] (provider Referer/Origin/UA). */
    val directHeaders: Map<String, String> = emptyMap(),
    /** Set while this row plays direct: the proxied url to fall back to (player.DirectRoute). */
    val proxyUrl: String? = null,
    /**
     * [url] is a DASH MPD (media3 DASH, MimeTypes.APPLICATION_MPD). Defaults to
     * false so rows cached before 1.2.50 still parse (StreamCache).
     */
    val dash: Boolean = false,
    /**
     * The row's bytes were refused when it was resolved (first segment 4xx: server
     * `byteCheck.ok == false`, or the device VidBolt check). Kept, never dropped (its
     * language stays visible); it sinks inside its language and fails over with no
     * refresh or re-resolve (mm-om-device.md, O.M 1384528).
     */
    val bytesRefused: Boolean = false,
    /** Preserve each measured rendition, including stereo/surround variants, through caches. */
    val audio: List<RawAudio> = emptyList(),
    /** Seek-bar thumbnails (docs/api/thumbnails.md); null when the row has none. */
    val thumbnails: Thumbnails? = null,
    /** [Ranking.GUESS_FAILED], [Ranking.UNTAGGED_OK] or null (server guessDemotion.js). */
    val langRank: String? = null,
    /** The row's measured length in seconds (server), null when unknown (PlayPolicy.fullLengthKnown). */
    val durationSec: Double? = null,
    /** The server doubts the row's length: below every other row, still pickable (web rankSources). */
    val lengthSuspect: Boolean = false,
    /** The server's facts for the weighted order; null for a device row or an older server (Lift). */
    val rankFacts: Lift.Facts? = null,
    /**
     * Set by OnDeviceResolver when this row came from a resolve that used a local path
     * repair (resolve.RepairBook, client self-heal spec 2.5): its confirmed play proves it.
     */
    val repairId: String? = null,
)

/** Answers "can this device decode this video codec family?" null = unknown. */
fun interface CodecSupport {
    fun supports(videoCodec: String?, codecString: String?): Boolean?
}

/**
 * False only when NO variant decodes here. The row's own codec answers first
 * (unknown stays playable). When it is refused, any other video codec the row
 * lists (each CODECS entry, a level's CODECS, every master variant) that decodes
 * here keeps the row: ExoPlayer picks that variant (HubCloud 1080p HEVC + 720p
 * AVC played on a device without HEVC, 2026-12-19).
 */
fun CodecSupport.anyVariantPlays(videoCodec: String?, codecString: String?, levels: List<Level> = emptyList(),
    variantCodecs: List<String> = emptyList()): Boolean {
    if (supports(videoCodec, codecString) != false) return true
    return (listOfNotNull(codecString) + variantCodecs + levels.mapNotNull { it.codecs })
        .flatMap { it.split(',') }.map { it.trim() }.filter { it.isNotEmpty() }.distinct()
        .any { supports(null, it) == true }
}

object Ranking {
    private val HLS_URL = Regex("""\.m3u8(\?|$)""", RegexOption.IGNORE_CASE)
    private val DASH_URL = Regex("""\.mpd(\?|$)""", RegexOption.IGNORE_CASE)
    private val HLS_PROXY = Regex("""m3u8-proxy|[?&]url=[^&]*m3u8""", RegexOption.IGNORE_CASE)
    private val HEIGHT = Regex("""(\d{3,4})p""")

    // Locale understands bibliographic "cze" but not terminologic "ces" on
    // every Android/JVM version. Map the ISO3 code through the ISO2 locale first.
    private val iso3ToIso2: Map<String, String> = java.util.Locale.getISOLanguages().mapNotNull { code ->
        runCatching { java.util.Locale(code).isO3Language to code }.getOrNull()
    }.toMap()
    private val LANGUAGE_CODE = Regex("^[a-z]{2,3}$")
    // BCP-47 region or script subtag: IN, Hant, 419. Anything else (Telugu-Hindi, eng-sub) is not stripped.
    private val SUBTAG = Regex("^(?:[a-z]{2}|[a-z]{4}|\\d{3})$")
    // A regional variety the web player names apart from its base language.
    private val KEEP_REGION = setOf("pt-br")
    /** Lower-case English display name -> display name, for every ISO 639 language. */
    private val knownNames: Map<String, String> = java.util.Locale.getISOLanguages().mapNotNull { code ->
        codeName(code)?.let { it.lowercase(java.util.Locale.ROOT) to it }
    }.toMap()
    /**
     * Lower-case English name -> first ISO 639 code with that name, in getISOLanguages order:
     * [languageCode]'s scan, built once. Fire TV 1.2.99: the scan built ~188 Locales per call.
     */
    private val codeByName: Map<String, String> = HashMap<String, String>().also { m ->
        for (code in java.util.Locale.getISOLanguages()) codeName(code)?.let { m.putIfAbsent(it.lowercase(java.util.Locale.ROOT), code) }
    }
    private val WORD = Regex("[A-Za-z]+")
    private val INDEX_PREFIX = Regex("^\\[\\d+]\\s*")
    private val NOT_A_LANGUAGE = Regex("^(?:track|audio|default|unknown|und|original)(?:\\s*[-#]?\\s*\\d+)?$", RegexOption.IGNORE_CASE)

    /** English name for a 2-3 letter lower-case ISO 639 code, or null when the JVM does not know it. */
    private fun codeName(code: String): String? {
        val iso2 = iso3ToIso2[code] ?: code
        val display = java.util.Locale(iso2).getDisplayLanguage(java.util.Locale.ENGLISH)
            // CLDR (JDK 17, newer Android ICU) names bn "Bangla"; the server and web say "Bengali" (review R2-M1).
            .let { if (it.equals("Bangla", true)) "Bengali" else it }
        return display.takeUnless { it.isBlank() || it.equals(iso2, true) || it.equals(code, true) }
    }

    /** Display name for a bare code or full language name in any case; null when not a known language. */
    private fun knownLanguage(key: String): String? =
        (if (LANGUAGE_CODE.matches(key)) codeName(key) else null) ?: knownNames[key] ?: NAME_ALIASES[key]?.let(::codeName)

    // CLDR (JDK 17, newer Android ICU) says "Bangla" for bn; the server and web say "Bengali".
    private val NAME_ALIASES = mapOf("bengali" to "bn", "bangla" to "bn", "oriya" to "or", "odia" to "or")

    /**
     * Provider codes and display labels share one language identity in menus.
     * te, tel, Telugu, TELUGU and tel-IN all give "Telugu". Mirrors the server's
     * canonicalLanguage: a region/script subtag is stripped only when it is 2
     * letters, 4 letters or 3 digits and the base is a known language, so
     * Telugu-Hindi is never split. pt-BR stays as given. Unknown values are kept raw.
     */
    fun languageLabel(value: String?): String? = value?.let { v -> memo(labelMemo, v, ::labelOf) }

    /**
     * [f] of [v], worked out once per value: a label depends only on the value and the
     * JVM's locale names. Fire TV 1.2.99 (Leo): ranking 33 rows of 29 languages called
     * it for each language on each comparison. Values are language strings, a small set;
     * past [MEMO_MAX] a new value is worked out each time, never stored.
     */
    private fun memo(table: java.util.concurrent.ConcurrentHashMap<String, Any>, v: String, f: (String) -> String?): String? {
        table[v]?.let { return if (it === NONE) null else it as String }
        val out = f(v)
        if (table.size < MEMO_MAX) table[v] = out ?: NONE
        return out
    }
    private val NONE = Any()
    private const val MEMO_MAX = 4096
    private val labelMemo = java.util.concurrent.ConcurrentHashMap<String, Any>()
    private val canonMemo = java.util.concurrent.ConcurrentHashMap<String, Any>()

    private fun labelOf(value: String): String? {
        val raw = value.trim().takeIf(String::isNotEmpty) ?: return null
        val key = raw.lowercase(java.util.Locale.ROOT).replace('_', '-')
        if (key.substringBefore('-') in setOf("und", "mul", "zxx", "unknown")) return null
        if (key in KEEP_REGION) return raw
        knownLanguage(key)?.let { return it }
        val sep = key.indexOf('-')
        if (sep > 0 && SUBTAG.matches(key.substring(sep + 1))) knownLanguage(key.substring(0, sep))?.let { return it }
        return raw
    }

    /**
     * The known language a value names, or null (server streamSchema
     * knownLanguage): no raw fallback, so "Hindi dubbed" or "Dual" is null.
     */
    fun knownLanguageName(value: String?): String? {
        val raw = value?.trim()?.takeIf(String::isNotEmpty) ?: return null
        val key = raw.lowercase(java.util.Locale.ROOT).replace('_', '-')
        if (key in setOf("und", "unknown", "original", "mul", "zxx")) return null
        knownLanguage(key)?.let { return it }
        val sep = key.indexOf('-')
        if (sep > 0 && SUBTAG.matches(key.substring(sep + 1))) knownLanguage(key.substring(0, sep))?.let { return it }
        return null
    }

    /**
     * The language a file's own tag names, or null. te, tel and tel-IN give Telugu; an ISO 639-2
     * code with no two-letter code counts too when the platform names it (HubCloud 656908, live
     * 2026-12-27: `bho` -> Bhojpuri was dropped from the row, so it said 6 languages of 7).
     * und, mul, zxx, placeholders and codes the platform cannot name (qaa) give null.
     */
    fun tagLanguage(tag: String?): String? {
        if (isoBase(tag)?.let(::notOneLanguage) == true) return null
        val label = languageLabel(tag)?.takeIf(::isKnownAudioLanguage) ?: return null
        if (languageCode(label) != null) return label
        return isoLanguageName(tag)?.takeIf(::isKnownAudioLanguage)
    }

    private val ISO_CODE_TAG = Regex("^([a-z]{2,3})(?:-(?:[a-z]{2}|[a-z]{4}|\\d{3}))?$")

    /**
     * The English name of a structured ISO 639 code (bho, BHO, bho-IN -> Bhojpuri), or null when
     * the platform cannot name it (qaa) or it is not one language ([NOT_ONE_LANGUAGE]). The app's one code-to-name
     * function ([codeName], JVM Locale names); the server's isoLanguageName pins the same names
     * (test/fixtures/jvmLanguageNames.json). Codes only: never call it on free text, where
     * "no", "it" or "my" are ISO codes too.
     */
    fun isoLanguageName(value: String?): String? {
        val base = isoBase(value) ?: return null
        if (notOneLanguage(base)) return null
        return codeName(base)
    }

    private fun isoBase(value: String?): String? =
        value?.trim()?.lowercase(java.util.Locale.ROOT)?.replace('_', '-')?.let { ISO_CODE_TAG.matchEntire(it)?.groupValues?.get(1) }

    /**
     * Codes that are not one spoken language get no name (76c71ec behaviour): ISO 639-2 collective
     * codes (a language family, Bihari and its 2-letter bh included), und, mul, zxx, mis and qaa-qtz.
     * The same list as the server (utils/streamSchema.js NOT_ONE_LANGUAGE) and web subtitles.js.
     */
    val NOT_ONE_LANGUAGE = setOf(
        "afa", "alg", "apa", "art", "ath", "aus", "bad", "bai", "bat", "ber", "bih", "bnt", "btk", "cai", "cau", "cel",
        "cmc", "cpe", "cpf", "cpp", "crp", "cus", "day", "dra", "fiu", "gem", "him", "ijo", "inc", "ine", "ira", "iro", "kar", "khi", "kro",
        "map", "mkh", "mno", "mun", "myn", "nah", "nai", "nic", "nub", "oto", "paa", "phi", "pra", "roa", "sai", "sal", "sem", "sgn", "sio",
        "sit", "sla", "smi", "son", "ssa", "tai", "tup", "tut", "wak", "wen", "ypk", "znd",
        "mis", "mul", "und", "zxx",
    )
    private val NOT_ONE_LANGUAGE_2 = mapOf("bh" to "bih")
    private val LOCAL_USE = Regex("^q[a-t][a-z]$")
    private fun notOneLanguage(base: String) = base in NOT_ONE_LANGUAGE || base in NOT_ONE_LANGUAGE_2 || LOCAL_USE.matches(base)

    /** ISO 639-1 code for a language in any spelling (Telugu, tel, tel-IN -> te), or null. */
    fun languageCode(value: String?): String? {
        val name = languageLabel(value) ?: return null
        return codeByName[name.lowercase(java.util.Locale.ROOT)]
    }

    /** The one audio-language comparison key: lower-case canonical label, null for unknown/und. */
    fun canonLang(value: String?): String? = value?.let { v -> memo(canonMemo, v) { languageLabel(it)?.lowercase(java.util.Locale.ROOT)?.replace('_', '-') } }

    /** True when both values name the same known language (te == Telugu == tel-IN). */
    fun sameLanguage(a: String?, b: String?): Boolean {
        val x = canonLang(a) ?: return false
        return x == canonLang(b)
    }

    /** False for placeholders such as "Audio", "Track 2", "und" or "Original". */
    fun isKnownAudioLanguage(value: String?): Boolean = !value.isNullOrBlank() && !NOT_A_LANGUAGE.matches(value.trim())

    /**
     * Language named in a track label (web languageFromTrackName): 'Telugu 5.1',
     * 'TEL - Stereo', '[2] Telugu (AAC)', 'HE-AAC Telugu'. Pass 1: the first word
     * that is a full language name in any case wins, anywhere in the label.
     * Pass 2, only when pass 1 found nothing: an ALL-CAPS 2-3 letter code that is
     * not an audio/codec word (HE, AAC, DD, CH ...). Lower-case short words such as
     * 'per', 'it' or 'de' never count. With no such word the cleaned label is kept
     * when it is not a placeholder.
     */
    fun languageFromTrackName(name: String?): String? {
        val cleaned = name.orEmpty().replace(INDEX_PREFIX, "").trim()
        val tokens = WORD.findAll(cleaned).map { it.value }.toList()
        for (token in tokens) {
            val word = token.lowercase(java.util.Locale.ROOT)
            (knownNames[word] ?: NAME_ALIASES[word]?.let(::codeName))?.let { return it }
        }
        for (token in tokens) {
            if (token.length in 2..3 && token == token.uppercase(java.util.Locale.ROOT) && token !in CODEC_WORDS) {
                codeName(token.lowercase(java.util.Locale.ROOT))?.let { return it }
            }
        }
        return cleaned.takeIf(::isKnownAudioLanguage)
    }

    // ALL-CAPS label words that are audio/codec/accessibility terms, never language codes.
    private val CODEC_WORDS = setOf("HE", "LC", "AAC", "AC", "EAC", "DD", "DDP", "DTS", "ATMOS", "CH", "SD", "HD",
        "SDH", "DV", "PCM", "HI", "AD", "VO", "ORI", "LAT", "ALT", "BR", "IN", "MA",
        // 2026-12-19, server utils/streamSchema.js: no 2-letter it/id/ar codes. In an ALL-CAPS
        // label "IT", "ID" and "AR" are far more often English words than Italian, Indonesian
        // or Arabic; ITA, IND and ARA (and the full names) still name them.
        "IT", "ID", "AR")

    // Words a label may carry beside its language and still name only that
    // language: codec, channel and track words. Not BR, LAT or IN: those qualify
    // the language (Portuguese BR, Spanish LAT). Same list as server streamSchema.js
    // and web languageSources.js TRACK_WORDS.
    private val TRACK_WORDS = setOf("he", "lc", "aac", "ac", "eac", "dd", "ddp", "dts", "atmos", "ch", "sd", "hd", "sdh",
        "dv", "pcm", "hi", "ad", "vo", "ori", "alt", "ma", "e", "stereo", "mono", "surround", "audio", "track",
        "dolby", "digital", "plus", "original", "main", "default", "kbps")

    /**
     * The ONE language a label names ('Telugu 5.1', 'Hindi AAC 2.0', 'TEL'), or null.
     * Strict form of languageFromTrackName, same as server and web trackNameLanguage:
     * a word is a language when it is a full name in any case, or an ALL-CAPS 2-3
     * letter code not in CODEC_WORDS. Null when the label names two languages or
     * carries any other word ('Portuguese (Brazil)'), so nothing is lost.
     */
    fun trackNameLanguage(name: String?): String? {
        val cleaned = name.orEmpty().replace(INDEX_PREFIX, "").trim()
        val found = LinkedHashSet<String>()
        for (token in WORD.findAll(cleaned).map { it.value }) {
            val word = token.lowercase(java.util.Locale.ROOT)
            val lang = knownNames[word] ?: NAME_ALIASES[word]?.let(::codeName)
                ?: if (token.length in 2..3 && token == token.uppercase(java.util.Locale.ROOT) && token !in CODEC_WORDS) codeName(word) else null
            if (lang != null) found += lang else if (word !in TRACK_WORDS) return null
        }
        return found.singleOrNull()
    }

    /** A label that names a real language (Telugu, tel-IN, pt-BR); false for raw text such as 'Telugu 5.1'. */
    private fun resolved(label: String?): Boolean =
        label != null && (languageCode(label) != null || label.lowercase(java.util.Locale.ROOT).replace('_', '-') in KEEP_REGION)

    /**
     * Final-review I1 (2026-11-21): providers copy an und rendition's NAME into the
     * tag ('Telugu 5.1'). A tag that is a real language wins; else the tag read as a
     * label; else the label. Null when none names one.
     */
    private fun tagOrNameLanguage(language: String?, label: String?): String? {
        val tag = languageLabel(language)?.takeIf(::isKnownAudioLanguage)
        if (resolved(tag)) return tag
        return tag?.let(::trackNameLanguage) ?: trackNameLanguage(label)
    }

    /** Language of one player track: tag, then tag and label read as labels (I1), then the raw tag, then the label. */
    fun trackLanguage(language: String?, label: String?): String? =
        tagOrNameLanguage(language, label)
            ?: languageLabel(language)?.takeIf(::isKnownAudioLanguage) ?: languageFromTrackName(label)

    /**
     * Preference matching only: a track is in [want] when its tag OR the language
     * read from its label is [want]. Display keeps tag-wins (trackLanguage).
     */
    fun trackMatches(language: String?, label: String?, want: String?): Boolean =
        sameLanguage(languageLabel(language)?.takeIf(::isKnownAudioLanguage), want) || sameLanguage(languageFromTrackName(label), want) ||
            sameLanguage(tagOrNameLanguage(language, label), want)

    // A languages[] entry such as 'Telugu 5.1' (I1) resolves through its text.
    private fun languageLabels(values: List<String>): List<String> =
        values.mapNotNull { v -> languageLabel(v)?.let { l -> if (resolved(l)) l else trackNameLanguage(l) ?: l } }
            .distinctBy { it.lowercase() }

    /** Decided by `container`, not the url: every url is proxy-wrapped. */
    fun isHls(s: RawStream): Boolean {
        val c = s.container?.lowercase().orEmpty()
        if (c.isNotEmpty()) return c == "hls"
        val u = s.url.orEmpty()
        return HLS_URL.containsMatchIn(u) || HLS_PROXY.containsMatchIn(u)
    }

    /** A DASH MPD row: `container: "dash"`, or an .mpd url when no container is given. Played as MPD, never progressive. */
    fun isDash(s: RawStream): Boolean {
        val c = s.container?.lowercase().orEmpty()
        if (c.isNotEmpty()) return c == "dash"
        return DASH_URL.containsMatchIn(s.url.orEmpty())
    }

    fun toSource(s: RawStream, i: Int, codecs: CodecSupport): Source? {
        val url = s.url
        if (url.isNullOrEmpty()) return null
        val provider = s.provider ?: s.name ?: "Unknown"
        // A provider whose record is off shows no server rows (a saved or late answer included).
        if (!ProviderRecords.on(provider)) return null
        // Direct first for every provider (owner rule 2026-12-19, DirectRoute.directOf).
        val direct = com.chitram.app.player.DirectRoute.directOf(provider, url, s.directUrl,
            s.directHeaders.mapNotNull { (k, v) -> (v as? kotlinx.serialization.json.JsonPrimitive)?.content?.let { k to it } }.toMap(),
            serverProxyOnly = s.route?.proxyOnly == true)
        // Tag first (language, then languageCode). A tag that is not a real language
        // ('Telugu 5.1', a name copied in by the provider, I1) is read as a label, then
        // the name is; only then does the raw tag stand, as before. A name-only value
        // counts only when it is a real ISO language, so 'Commentary' never becomes one.
        val trackLanguages = s.audio?.mapNotNull { t ->
            (if (s.audioTagsOnly) tagLanguage(t.languageCode ?: t.language)
                else tagOrNameLanguage(t.language, t.name) ?: tagOrNameLanguage(t.languageCode, null)
                ?: trackLanguage(t.language, null) ?: trackLanguage(t.languageCode, null)
                ?: languageFromTrackName(t.name)?.takeIf { languageCode(it) != null })?.let { it to t }
        }
        val audioLanguages = trackLanguages?.map { it.first }?.distinctBy { it.lowercase() }
        // The first rendition of each language decides, as on web (renditions.find).
        val uriLanguages = trackLanguages.orEmpty().distinctBy { canonLang(it.first) ?: it.first.lowercase() }
            .filter { !it.second.uri.isNullOrBlank() }.map { it.first }
        val languages = when {
            s.audioTagsOnly -> audioLanguages.orEmpty()
            !audioLanguages.isNullOrEmpty() -> audioLanguages
            s.selectableAudio && audioLanguages != null -> emptyList()
            else -> languageLabels(s.languages)
        }
        return Source(
            // Supplemental replies have different indexes than aggregate replies.
            // URL+quality identity keeps catalogs distinct and contains no ':' menu delimiter.
            id = if (provider.equals("netmirror", true)) "netmirror-" + java.net.URLEncoder.encode(
                kotlinx.serialization.json.JsonArray(listOf(kotlinx.serialization.json.JsonPrimitive(url),
                    kotlinx.serialization.json.JsonPrimitive(s.quality ?: "Auto"))).toString(), "UTF-8")
                else "${s.provider ?: "src"}-$i",
            provider = provider,
            label = s.title ?: s.provider ?: "Stream",
            url = url,
            progressive = !isHls(s) && !isDash(s),
            dash = isDash(s),
            quality = s.quality ?: "Auto",
            levels = s.levels,
            languages = languages,
            selectableAudio = s.selectableAudio && s.audio?.isNotEmpty() != false,
            hybrid = s.hybrid,
            subtitles = s.subtitles.filter { it.url.isNotEmpty() },
            videoCodec = s.videoCodec,
            codecString = s.codecs,
            unsupported = !codecs.anyVariantPlays(s.videoCodec, s.codecs, s.levels),
            audioLanguages = audioLanguages,
            audio = s.audio.orEmpty(),
            audioTagsOnly = s.audioTagsOnly,
            languageSource = s.languageSource,
            providerGroup = s.providerGroup,
            serverLabel = s.serverLabel,
            catalogLanguages = languageLabels(s.catalogLanguages),
            netmirrorCatalog = s.netmirrorCatalog,
            uriLanguages = uriLanguages,
            bytesRefused = refusedBy(s.byteCheck),
            directUrl = direct?.first,
            directHeaders = direct?.second.orEmpty(),
            thumbnails = Thumbnails.from(s.thumbnails),
            langRank = s.langRank?.takeIf { it == GUESS_FAILED || it == UNTAGGED_OK },
            durationSec = s.durationSec?.takeIf { it.isFinite() && it > 0 },
            lengthSuspect = s.lengthSuspect,
            rankFacts = factsOf(s.rankFacts),
        )
    }

    /** The server's `rankFacts`, each number finite or left out; null when the row has none. */
    internal fun factsOf(e: kotlinx.serialization.json.JsonElement?): Lift.Facts? {
        val o = e as? kotlinx.serialization.json.JsonObject ?: return null
        fun n(k: String) = (o[k] as? kotlinx.serialization.json.JsonPrimitive)?.takeIf { !it.isString }
            ?.let { runCatching { it.content.toDouble() }.getOrNull() }?.takeIf { it.isFinite() }
        return Lift.Facts(bad = n("bad"), learned = n("learned"), step = n("step"))
    }

    /** Known playable choices, excluding catalogue-only or unselectable audio. */
    fun playableAudioLanguages(source: Source): List<String> {
        // A muxed row (several PMT-tagged tracks in one TS) offers each: the TsAudioSwap plays the one picked.
        val offered = if (source.selectableAudio) source.audioLanguages ?: source.languages
            else if (com.chitram.app.resolve.TsAudioSwap.wanted(source)) source.languages
            else (source.audioLanguages?.takeIf { it.isNotEmpty() } ?: source.languages).take(1)
        return offered.mapNotNull(::languageLabel).filter(::isKnownAudioLanguage).distinctBy { it.lowercase() }
    }

    /** Pixel height of a source's best level. 0 when unknown. */
    fun height(s: Source): Int {
        val fromLevels = s.levels.maxOfOrNull { it.height } ?: 0
        if (fromLevels > 0) return fromLevels
        return HEIGHT.find(s.quality)?.groupValues?.get(1)?.toInt() ?: 0
    }

    fun tier(s: Source, preferred: String): Int {
        val playable = if (s.selectableAudio) s.audioLanguages ?: s.languages else s.languages
        // A Telugu label that is a guess and failed twice on this title is not
        // counted as the language; the row keeps its label (web sourceTier).
        val pref = playable.any { sameLanguage(it, preferred) } && s.langRank != GUESS_FAILED
        return when {
            s.hybrid -> 0
            pref && s.selectableAudio -> 1
            pref -> 2
            s.langRank != null -> 3
            s.selectableAudio -> 3
            else -> 4
        }
    }

    /** Server labels (lib/media/guessDemotion.js); same strings in web backend.js. */
    const val UNTAGGED_OK = "untagged-ok"
    const val GUESS_FAILED = "guess-failed"

    /** Inside tier 3: working untagged rows, then the failed guess, then the rest. */
    fun langRankOrder(s: Source): Int = when (s.langRank) { UNTAGGED_OK -> 0; GUESS_FAILED -> 1; else -> 2 }

    /**
     * Today's order (the sort below), then the weighted order on top (Lift,
     * docs/provider-architecture.md section 6): favourite, admin order and direct-here lift move a
     * row up inside its group while the lift covers the cost. Group: every key the sort
     * puts above the server's order (lengthSuspect, unsupported, Telugu or not, and
     * langRankOrder outside Telugu). With no favourite and every row direct (or every
     * row proxied) the list is today's.
     */
    fun rank(sources: List<Source>, preferred: String): List<Source> {
        val base = baseRank(sources, preferred)
        if (base.size < 2) return base
        val tiers = IntArray(base.size) { tier(base[it], preferred) }
        val group = { i: Int -> val s = base[i]; listOf(s.lengthSuspect, s.unsupported, if (tiers[i] <= 2) 0 else 1 + langRankOrder(s)) }
        return lifted(base, group) { i, j ->
            val row = base[i]; val above = base[j]
            when {
                // An on-device row whose record says rankLast keeps today's rule: it goes after the other rows.
                rankLast(row) && !rankLast(above) -> Double.POSITIVE_INFINITY
                else -> (if (tiers[i] <= 2 && tiers[j] <= 2) TIER_COST * maxOf(0, tiers[i] - tiers[j]) else 0.0) +
                    (if (row.progressive && !above.progressive) HLS_COST else 0.0)
            }
        }
    }

    /** Passing a better Telugu tier (0, 1, 2) costs this much per tier. */
    const val TIER_COST = 0.5
    /** Passing an HLS row with a progressive one costs this much. */
    const val HLS_COST = 0.5

    /** True when this row plays direct on the APK: a direct route, and the record does not need the proxy. */
    fun directHere(s: Source): Boolean =
        (s.onDevice != null || !s.directUrl.isNullOrEmpty() || s.proxyUrl != null) && ProviderRecords.get(s.provider)?.needsProxy != true

    /**
     * Favourite weight if the row's provider is a favourite, plus its admin order share
     * of the admin weight ([Favourites.adminShares]), plus direct weight if it plays
     * direct here. Web twin: weightedOrder.js rowLift.
     */
    fun deviceLift(s: Source, w: Map<String, Double> = Lift.weights, favourites: Set<String> = Favourites.active,
                   admin: Map<String, Double> = Favourites.adminShares): Double =
        (if (s.provider.lowercase() in favourites) w.getValue("favourite") else 0.0) +
            (admin[s.provider.lowercase()] ?: 0.0) * w.getValue("admin") +
            (if (directHere(s)) w.getValue("direct") else 0.0)

    /** The row's facts: the server's, else the step from its height. A refused row is known bad. */
    fun facts(s: Source): Lift.Facts {
        val f = s.rankFacts ?: Lift.Facts(bad = 0.0, step = Lift.qualityStep(height(s)).toDouble())
        return if (s.bytesRefused) f.copy(bad = maxOf(f.bad ?: 0.0, Lift.BAD_FULL)) else f
    }

    private fun lifted(base: List<Source>, group: (Int) -> Any, extra: (Int, Int) -> Double): List<Source> {
        val w = Lift.weights
        val fav = Favourites.active
        val admin = Favourites.adminShares
        val items = base.indices.map { i -> Lift.Item(group(i), deviceLift(base[i], w, fav, admin), facts(base[i])) }
        if (items.all { it.lift == items[0].lift }) return base
        return Lift.order(items, w, extra).map { base[it] }
    }

    private fun baseRank(sources: List<Source>, preferred: String): List<Source> =
        sources.sortedWith(
            // A lengthSuspect row (server) goes below every other row, any language (web rankSources).
            compareBy<Source> { if (it.lengthSuspect) 1 else 0 }
                .thenBy { if (it.unsupported) 1 else 0 }
                .thenBy { tier(it, preferred) }
                // Another language never rises above a failed guess (web rankSources).
                .thenBy { langRankOrder(it) }
                // A row whose bytes were refused sinks inside its tier (server: "row sinks").
                .thenBy { if (it.bytesRefused) 1 else 0 }
                // Same tier: an on-device rankLast row goes after the other device and
                // backend rows (client.rankLast: its token is bound to an IP that can change under CGNAT).
                .thenBy { if (rankLast(it)) 1 else 0 }
                .thenBy { if (it.progressive) 1 else 0 },
            // Within a tier the server's order stands (web backend.js rankSources):
            // the server ranks by learned playback outcomes and already weights
            // quality, so a height re-sort here would throw that away. Stable sort.
        )

    /**
     * Server modal only: playable Telugu first, then descending quality.
     * Progressive/HLS breaks equal-quality ties; unsupported rows remain last.
     * Label it with [labels] so numbering runs once across the whole menu.
     */
    /**
     * The server's byte check proves the row dead only when the origin answered
     * 403, 404 or 410 (FirstSegment.REFUSED_CODES). A timeout, network error or
     * other status says nothing about the row (1.2.83: cineverse, gdmirror and
     * vidrift sank on `timeout`). Such a row keeps its place.
     */
    fun refusedBy(c: RawByteCheck?): Boolean {
        if (c?.ok != false) return false
        val code = Regex("""\bhttp (\d{3})\b""").find(c.reason ?: return false)?.groupValues?.get(1)?.toIntOrNull()
        return code in com.chitram.app.resolve.FirstSegment.REFUSED_CODES
    }

    /**
     * The server menu: the sort below, then the same weighted order as [rank]
     * (favourites and direct play), so menu and playback agree. Group: lengthSuspect,
     * unsupported, Telugu or not.
     */
    fun menuOrder(sources: List<Source>): List<Source> {
        val base = baseMenuOrder(sources)
        if (base.size < 2) return base
        val telugu = BooleanArray(base.size) { i -> playableAudioLanguages(base[i]).any { lang -> sameLanguage(lang, "Telugu") } }
        return lifted(base, { i -> listOf(base[i].lengthSuspect, base[i].unsupported, telugu[i]) }) { i, j ->
            if (base[i].progressive && !base[j].progressive) HLS_COST else 0.0
        }
    }

    private fun baseMenuOrder(sources: List<Source>): List<Source> =
        sources.sortedWith(
            // A lengthSuspect row is listed last, still pickable (web menuOrder.orderMenuChoices).
            compareBy<Source> { if (it.lengthSuspect) 1 else 0 }
                .thenBy { if (it.unsupported) 1 else 0 }
                .thenBy { if (playableAudioLanguages(it).any { lang -> sameLanguage(lang,"Telugu") }) 0 else 1 }
                .thenBy { if (it.bytesRefused) 1 else 0 }
                .thenByDescending { height(it) }
                .thenBy { if (it.progressive) 1 else 0 },
        )

    /**
     * Gap 9.10: rows from two or more providers, each labelled Telugu, on the same
     * master (host + path, query dropped). One of them may be a mislabelled dub.
     * Only a log line for review (`[lang] shared-telugu-master <host/path>
     * providers=A,B`): no tag is changed without evidence.
     */
    fun sharedTeluguMasters(rows: List<Source>): List<String> =
        rows.filter { r -> r.languages.any { sameLanguage(it, "Telugu") } }
            .groupBy { r -> r.url.toHttpUrlOrNull()?.let { "${it.host}${it.encodedPath}" } ?: r.url.substringBefore('?') }
            .mapNotNull { (master, rs) ->
                val providers = rs.map { it.provider }.distinctBy { it.lowercase() }
                if (providers.size < 2) null else "[lang] shared-telugu-master $master providers=${providers.joinToString(",")}"
            }

    /**
     * Honour the remembered provider by ORDER, never over the viewer's language
     * (A8): rows in the preferred language (tier 0-2) stay ahead of the rest.
     * Inside each part the best selectable-audio row stays first, then the
     * pinned provider's rows, then the others; unsupported last.
     * `manual`: the viewer picked that provider by hand, so it leads its part,
     * ahead of the best selectable-audio row. Gap 8.5 (owner rule "language still
     * wins"): a manual pick in another language never leads a row in the viewer's.
     */
    fun applyPin(sources: List<Source>, provider: String?, preferred: String = "Telugu", manual: Boolean = false): List<Source> {
        if (provider.isNullOrEmpty()) return sources
        val wanted = { s: Source -> s.provider.equals(provider, ignoreCase = true) }
        val ok = sources.filter { !it.unsupported }
        val last = sources.filter { it.unsupported }
        fun order(rows: List<Source>): List<Source> {
            if (manual) return rows.filter(wanted) + rows.filterNot(wanted)
            val best = rows.firstOrNull { it.selectableAudio }
            return listOfNotNull(best) + rows.filter { wanted(it) && it !== best } + rows.filter { !wanted(it) && it !== best }
        }
        // A row whose bytes were refused never leads a live one, pinned or not
        // (O.M 1384528: REFRESH pinned multimovies and played the dead VidBolt row again).
        fun part(rows: List<Source>): List<Source> = order(rows).let { o -> o.filterNot { it.bytesRefused } + o.filter { it.bytesRefused } }
        val (inLang, other) = ok.partition { tier(it, preferred) <= 2 }
        // Labelled rows (untagged-ok, guess-failed) keep the ranked order: a pin
        // or an audio menu never lifts another language over them.
        val (held, rest) = other.partition { it.langRank != null }
        // A lengthSuspect row stays below every other row, pinned or not.
        return (part(inLang) + held + part(rest) + last).let { o -> o.filterNot { it.lengthSuspect } + o.filter { it.lengthSuspect } }
    }

    fun fromResponse(r: StreamsResponse, preferred: String, codecs: CodecSupport, pin: String? = null, extra: List<Source> = emptyList(), manual: Boolean = false): List<Source> =
        merge(r.streams.mapIndexedNotNull { i, s -> toSource(s, i, codecs) }, extra, preferred, pin, manual)

    /** Backend rows plus on-device rows, ranked together. A row id appears once. */
    fun merge(sources: List<Source>, extra: List<Source>, preferred: String, pin: String? = null, manual: Boolean = false): List<Source> {
        val ids = extra.map { it.id }.toSet()
        return applyPin(rank(sources.filter { it.id !in ids } + extra, preferred), pin, preferred, manual)
    }

    /**
     * A9: rows of the ?full=1 answer join the list on screen. A row already
     * shown (same provider and url) stays as it is, so a source that started
     * keeps its id; new rows get ids that cannot collide; then one re-rank.
     */
    fun mergeMore(sources: List<Source>, more: StreamsResponse, preferred: String, codecs: CodecSupport, pin: String? = null, manual: Boolean = false): List<Source> {
        val seen = sources.map { it.provider.lowercase() to it.url }.toHashSet()
        val ids = sources.map { it.id }.toHashSet()
        val fresh = more.streams.mapIndexedNotNull { i, s -> toSource(s, i, codecs) }
            .filter { seen.add(it.provider.lowercase() to it.url) }
            .map { s -> var id = "${s.id}-full"; var n = 2; while (id in ids) id = "${s.id}-full${n++}"; ids += id; s.copy(id = id) }
        if (fresh.isEmpty()) return sources
        return merge(sources, fresh, preferred, pin, manual)
    }

    /**
     * 1.2.65: [mergeMore], and the ?full=1 answer also refreshes rows already shown.
     * A full row that is the same file (provider + FileTags.fileKey) as a shown row
     * gives it its languages and languageSource (FileTags.mergeLanguages: file tags
     * are never replaced by labels) and is not added again. Ids stay, so the playing
     * row is never switched. Returns (list, provider of each updated row).
     */
    fun mergeMoreLanguages(sources: List<Source>, more: StreamsResponse, preferred: String, codecs: CodecSupport, pin: String? = null, manual: Boolean = false, runtimeMin: Int? = null,
                           fileKeyOf: (String) -> String = com.chitram.app.resolve.FileTags::fileKey): Pair<List<Source>, List<String>> {
        fun key(s: Source) = s.provider.lowercase() to fileKeyOf(s.directUrl ?: s.url)
        val out = sources.toMutableList()
        // Each shown row keyed once (Fire TV 1.2.99, Leo: once per full row was 4080 url parses per merge).
        // An update below changes languages, bytesRefused or length, never provider or url, so the keys hold.
        val at = HashMap<Pair<String, String>, MutableList<Int>>()
        out.forEachIndexed { j, s -> at.getOrPut(key(s)) { ArrayList(1) } += j }
        val updated = ArrayList<String>()
        // Raw indexes of full rows that are the same file as a shown row: they update it, never join.
        val absorbed = HashSet<Int>()
        var rerank = false
        more.streams.forEachIndexed { i, raw ->
            val f = toSource(raw, i, codecs) ?: return@forEachIndexed
            if (f.provider.equals("netmirror", true)) return@forEachIndexed
            val hits = at[key(f)] ?: return@forEachIndexed
            absorbed += i
            for (j in hits) {
                com.chitram.app.resolve.FileTags.mergeLanguages(out[j], f)?.let { out[j] = it; updated += it.provider }
                // The full answer's byte check reaches the row already shown (same id, nothing dropped).
                if (f.bytesRefused && !out[j].bytesRefused) {
                    out[j] = out[j].copy(bytesRefused = true)
                    rerank = true
                    android.util.Log.i("Chitram", "[bytes] full follow-up: ${out[j].provider} bytes refused (${raw.byteCheck?.reason ?: "?"}), row sinks, kept")
                }
                // So do its length facts (durationSec, lengthSuspect): kept, the row re-ranks.
                com.chitram.app.resolve.FileTags.mergeLength(out[j], f, runtimeMin)?.let {
                    out[j] = it
                    rerank = true
                    android.util.Log.i("Chitram", "[runtime] full follow-up: ${it.provider} length ${it.durationSec?.let { s -> Math.round(s / 60) }}m${if (it.lengthSuspect) " suspect" else ""}, kept")
                }
            }
        }
        val changed = if (updated.isEmpty() && !rerank) sources else applyPin(rank(out, preferred), pin, preferred, manual)
        return mergeMore(changed, more.copy(streams = more.streams.filterIndexed { i, _ -> i !in absorbed }), preferred, codecs, pin, manual) to updated
    }

    /** An on-device row whose record says `client.rankLast`. [Source.onDevice] holds the resolver's name; records match it ignoring case. */
    fun rankLast(s: Source): Boolean = s.onDevice != null && ProviderRecords.get(s.onDevice)?.rankLast == true

    /** Server menu labels: "CastleTV 1", "CastleTV 2" when a name repeats. */
    fun labels(sources: List<Source>): List<String> {
        val total = sources.groupingBy { it.provider }.eachCount()
        val shown = HashMap<String, Int>()
        return sources.map { s ->
            if ((total[s.provider] ?: 0) < 2) s.provider
            else {
                val n = (shown[s.provider] ?: 0) + 1
                shown[s.provider] = n
                "${s.provider} $n"
            }
        }
    }

    /**
     * Audio choices from OTHER sources (trackChoices.audioChoices "whole-source").
     * Each language appears once; a non-switchable source offers its first language,
     * a muxed one (TsAudioSwap.wanted) each of its PMT-tagged languages.
     * In-file tracks are added by the player, ahead of these.
     */
    fun otherSourceLanguages(sources: List<Source>, currentId: String?, exclude: Set<String>): List<Pair<String, Source>> {
        val seen = exclude.mapNotNull(::languageLabel).map { it.lowercase() }.toMutableSet()
        val out = ArrayList<Pair<String, Source>>()
        for (s in sources) {
            if (s.id == currentId || s.unsupported) continue
            val offered = if (s.selectableAudio) s.audioLanguages ?: s.languages
                else if (com.chitram.app.resolve.TsAudioSwap.wanted(s)) s.languages else s.languages.take(1)
            for (raw in offered) {
                val lang = languageLabel(raw) ?: continue
                if (!seen.add(lang.lowercase())) continue
                out += lang to s
            }
        }
        return out
    }
}
