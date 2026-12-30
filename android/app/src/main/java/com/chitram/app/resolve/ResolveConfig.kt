package com.chitram.app.resolve

import com.chitram.app.data.KeyValue
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.longOrNull
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.CacheControl
import okhttp3.OkHttpClient
import okhttp3.Request
import java.util.concurrent.TimeUnit

/**
 * Everything a provider site can change without notice: hosts, endpoint paths,
 * the mapple front list, the vaplayer token regex, timeouts. The values below are
 * the defaults the app ships with (read from providers/mapple.js and
 * providers/vaplayer.js on 2026-11-20). The backend can override any field via
 * GET /api/resolve-config, so a site change is a server edit, not an app update.
 *
 * Parsed by hand from a JsonElement: any field may be missing or wrong and only
 * that field falls back to the default. No reflection, so R8 cannot strip it.
 */
data class MappleConfig(
    val enabled: Boolean = true,
    val bases: List<String> = listOf("https://mapple.fun"),
    val watchPath: String = "/watch/{type}/{id}",
    val sessionPath: String = "/api/ui/bootstrap",
    val mediaSessionPath: String = "/api/media-session",
    val encryptPath: String = "/api/media/prepare",
    val encryptEndpoint: String = "stream-encrypted",
    val fronts: List<String> = listOf("s25", "mapple", "s2", "s28", "s27", "s10", "s19", "s4", "s12", "s6", "s7", "s8", "s16"),
    /** The site player's own per-front timeouts; other fronts get defaultFrontTimeoutMs. */
    val frontTimeoutMs: Map<String, Long> = mapOf("mapple" to 8000L, "s10" to 12000L, "s2" to 22000L, "s25" to 24000L, "s28" to 25000L),
    /** 8s: s12 took 3.5s on a Mac and more on a phone; 5s cut it off (2026-11-20). */
    val defaultFrontTimeoutMs: Long = 8000,
    /** 4: s25, s2 and s28 carry 22-25s caps, so 3 slots could all hold slow fronts; not more, the home-IP rate limit is unmeasured (2026-11-21). */
    val frontParallelism: Int = 4,
    /** A failed front is tried last for this long (doubling per repeat, max 10 min). */
    val frontCooldownMs: Long = 60_000,
    /**
     * How long a hit WITHOUT the preferred audio waits for a front that has it.
     * Not a cut-off: while fronts are still running the hit keeps waiting, up to
     * betterWaitMaxMs (the larger of the two wins). A fixed 2500ms accepted
     * Kubera's Hindi-only "mapple" front before the Telugu front (s12, 9th of 13,
     * 3 in parallel) had started.
     */
    val betterWaitMs: Long = 2500,
    /** Ceiling for that wait, so a title with no Telugu anywhere still plays. */
    val betterWaitMaxMs: Long = 12000,
    val stepTimeoutMs: Long = 8000,
    val budgetMs: Long = 25000,
    /** 5 h: the requestToken lives 6 h (expiresIn 21599999, measured 2026-11-21). An earlier server-side expiry is refreshed once per resolve. */
    val sessionTtlMs: Long = 5 * 60 * 60 * 1000L,
    val unavailableMarker: String = "playback-unavailable",
    val userAgent: String = MAPPLE_UA,
    val powMaxIterations: Int = 20_000_000,
) {
    companion object {
        const val MAPPLE_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36"
    }
}

data class VaplayerConfig(
    val enabled: Boolean = true,
    val wrapperBases: List<String> = listOf("https://vaplayer.ru"),
    val vaSrcPath: String = "/embed/va_src.php",
    val embedMoviePath: String = "/embed/movie/{imdb}",
    val embedTvPath: String = "/embed/tv/{imdb}/{season}/{episode}",
    /** api.php. After a wrapper heal it follows the new host as streamdata.<host>. */
    val apiUrl: String = "https://streamdata.vaplayer.ru/api.php",
    val playerOrigin: String = "https://nextgencloudfabric.com",
    val apiTokenRegex: String = "\"apiToken\":\"([^\"]+)\"",
    val generatePath: String = "/generate.php",
    val tokenPlaceholder: String = "__TOKEN__",
    val plaintextOffset: Int = 12,
    val userAgent: String = VA_UA,
    val stepTimeoutMs: Long = 8000,
    val budgetMs: Long = 20000,
    /** Fetch the first segment once at resolve time, so a 403 (CGNAT) fails fast. */
    val probeSegment: Boolean = true,
) {
    companion object {
        const val VA_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
    }
}

/** TV discovery is public configuration; OTP and issued sessions stay on the device. */
data class NetmirrorConfig(
    val enabled: Boolean = true,
    val domains: List<String> = listOf("https://mobiledetects.com", "https://mobiledetect.app", "https://mobidetect.art", "https://mobidetect.cc", "https://mobidetect.click", "https://mobidetect.ink", "https://mobidetect.live", "https://mobidetect.pro", "https://mobidetect.shop", "https://mobidetect.site", "https://mobidetect.space", "https://mobidetect.store", "https://mobidetect.vip", "https://mobidetect.wiki", "https://mobidetect.xyz", "https://mobidetects.art", "https://mobidetects.cc", "https://mobidetects.info", "https://mobidetects.ink", "https://mobidetects.live", "https://mobidetects.pro", "https://mobidetects.store", "https://mobidetects.top", "https://mobidetects.xyz"),
    val budgetMs: Long = 50_000,
    val maxCalls: Int = 24,
    val budgetWindowMs: Long = 5 * 60 * 1000L,
    val cooldownMs: Long = 10 * 60 * 1000L,
    val apiTtlMs: Long = 10 * 60 * 1000L,
    /** Safety net only: the token is kept until an answer says `status:"otp"` (POC 2026-11-22). */
    val sessionTtlMs: Long = 24 * 60 * 60 * 1000L,
    val metadataTtlMs: Long = 7 * 24 * 60 * 60 * 1000L,
    val playerTtlMs: Long = 30_000,
)

/** CastleTV API host list (VM heal first when the VM served it) and the AES key suffix. */
data class CastleApiVersions(val search: String = "v1.1.0", val details: String = "v1.9.9", val video: String = "v2.0.1")
data class VidriftConfig(val bases: List<String> = listOf("https://embed.vidrift.net", "https://embed.vidrift.in"), val moviePath: String = "/embed/movie/{id}", val tvPath: String = "/embed/tv/{id}/{s}/{e}")
data class OneTouchConfig(val bases: List<String> = listOf("https://api3.devcorp.me"), val front: String = "https://onetouchtv.xyz", val key: String = "im72charPasswordofdInitVectorStm", val iv: String = "im72charPassword")

data class CastleConfig(
    val bases: List<String> = listOf("https://api.hlowb.com"),
    val keySuffix: String = "T!BgJB",
    val apiVersions: CastleApiVersions = CastleApiVersions(),
)

/** VidBolt hosts (VM heal first when the VM served it) and the JSON resolve path. */
data class MultiMoviesConfig(
    val bases: List<String> = listOf("https://vidbolt.xyz", "https://vidbolt.pro"),
    val resolvePath: String = "/api/resolve",
)

data class VidoutConfig(
    val enabled: Boolean = true,
    val base: String = "https://vidout.pages.dev",
    val catalogue: String = "https://raw.githubusercontent.com/Watchout2025/api/refs/heads/main/hls",
    val userAgent: String = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    val budgetMs: Long = 12_000,
    val stepTimeoutMs: Long = 6000,
)

data class HubcloudConfig(
    val enabled: Boolean = true,
    /** hdplay4u.tv answers 301 to this host since 2026-12-23 (measured from the VM). */
    val base: String = "https://hdplay4u.net",
    val userAgent: String = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    val budgetMs: Long = 12_000L,
    /** `sealSecrets`: X for the `__PA_PLAY__.k` v2 blob, 64 lowercase hex each, first is current. Shared with the server. */
    val sealSecrets: List<String> = listOf("f7329be5140bfa12d1865b74cb5b39a310bf83344e86a977dce89065d549f926"),
)

/** One showsst mirror: its API host and its player host. */
data class ShowsstMirror(val api: String, val player: String)

data class ShowsstConfig(val mirrors: List<ShowsstMirror> = MIRRORS) {
    companion object {
        val MIRRORS = listOf(
            ShowsstMirror("https://q.vidgold.vip", "https://vidqueen.st"),
            ShowsstMirror("https://m.vidgold.vip", "https://player.vidmario.net"),
        )
    }
}

/**
 * `tmdb.apiKey` (2026-12-19): the key the phone uses to ask TMDB for an IMDb id
 * when our server is down (ImdbLookup). Added by the server at serve time only.
 * toString never shows the key, so a logged config cannot leak it.
 */
data class TmdbAuth(val apiKey: String = "") {
    val present: Boolean get() = apiKey.isNotEmpty()
    override fun toString(): String = if (present) "TmdbAuth(set)" else "TmdbAuth(none)"
}

/** The engine entries of a config with no `providers` list: the records the APK ships (ResolveConfig.engineEntries). */
private val SHIPPED_ENGINE_RUNS: Map<String, Pair<String, JsonObject?>> by lazy { ResolveConfig.engineRuns(null, null) }
private val SHIPPED_ENGINE_ENTRIES: Map<String, String> by lazy { SHIPPED_ENGINE_RUNS.mapValues { it.value.first } }
private val SHIPPED_ENGINE_SOURCES: Map<String, JsonObject> by lazy { ResolveConfig.sourcesOf(SHIPPED_ENGINE_RUNS) }

/**
 * Served `deviceRepair` block (client self-heal spec S5, 7.4): may this device repair a
 * provider's paths from the site's scripts, and report a proven repair. Absent block:
 * local repair on, reporting on, mapple only (spec DECISION 6). `enabled:false` stops
 * attempts and drops every local repair.
 */
data class DeviceRepairConfig(
    val enabled: Boolean = true,
    val report: Boolean = true,
    val providers: Set<String> = DEFAULT_PROVIDERS,
) {
    fun allows(provider: String) = enabled && provider in providers
    companion object {
        val DEFAULT_PROVIDERS = setOf("mapple")
        /** Providers this build can repair; NetMirror never (CLAUDE.md rule 5). */
        val REPAIRABLE = setOf("mapple", "vaplayer")
    }
}

data class ResolveConfig(
    val version: Int = 20,
    val ttlSec: Long = 300L,
    val mapple: MappleConfig = MappleConfig(),
    val vaplayer: VaplayerConfig = VaplayerConfig(),
    val netmirror: NetmirrorConfig = NetmirrorConfig(),
    val castletv: CastleConfig = CastleConfig(),
    val multimovies: MultiMoviesConfig = MultiMoviesConfig(),
    val vidout: VidoutConfig = VidoutConfig(),
    val hubcloud: HubcloudConfig = HubcloudConfig(),
    val showsst: ShowsstConfig = ShowsstConfig(),
    val vidrift: VidriftConfig = VidriftConfig(),
    val onetouchtv: OneTouchConfig = OneTouchConfig(),
    /** Every section of the served document that says `enabled:false`, whatever its name. */
    val disabled: Set<String> = emptySet(),
    /**
     * The whole `routes` block over the baked table: DirectRoute's proxy-only decision and the
     * apk word `off` in [enabled] (player/RouteTable.kt reads none as off too).
     */
    val routeTable: com.chitram.app.player.RouteTable = com.chitram.app.player.RouteTable.BAKED,
    /**
     * On-device providers resolved when a details page opens (prewarm.md), so Play
     * reuses that work. `<provider>.prewarm` in the section of each server with a record; no boolean `prewarm`
     * (field or section missing, bad type) means the built-in default.
     */
    val prewarm: Set<String> = DEFAULT_PREWARM,
    /** At least one section carried a boolean `prewarm`; false: every flag is the built-in default. */
    val prewarmExplicit: Boolean = false,
    /** TMDB key for the direct IMDb-id fallback; kept apart from the saved body so the static copy cannot erase it. */
    val tmdb: TmdbAuth = TmdbAuth(),
    /** Provider records: shipped, overlaid with the served `providers` list (data/ProviderRecords.kt). */
    val providers: Map<String, com.chitram.app.data.ProviderRecord> = com.chitram.app.data.ProviderRecords.SHIPPED,
    /** Weights of the weighted order (`ordering`, data/Lift.kt): each bad or missing one is the shipped default. */
    val ordering: Map<String, Double> = com.chitram.app.data.Lift.DEFAULTS,
    /** Provider ids the admin marked `favourite` in the served `providers` list (data/Favourites.kt). */
    val favourites: Set<String> = emptySet(),
    val deviceRepair: DeviceRepairConfig = DeviceRepairConfig(),
    /**
     * Engine records by id, as text: the record the app runs for that id (EngineRecords.select and
     * OnDeviceResolver.engineFor: served, shipped, or the shipped engine 3 record), else the served
     * json-source entry it skips. Part of the fingerprint: an edited record drops the rows and jobs
     * the app kept for it. Default: the records the APK ships.
     */
    val engineEntries: Map<String, String> = SHIPPED_ENGINE_ENTRIES,
    /** The `source` of each record in [engineEntries], by id (the record run, else the served entry). */
    val engineSources: Map<String, JsonObject> = SHIPPED_ENGINE_SOURCES,
    /** Every object section of the served document, by name (empty: nothing served). */
    val sections: Map<String, JsonObject> = emptyMap(),
) {
    /**
     * 1.2.65: hosts the phone's resolvers connect to first, for a DNS warm-up (HedgedDns.warm).
     * Enabled providers only. Built-in resolvers: their own config (NetMirror's first domain only,
     * no domain sweep). Engine records: the record's base and host lists, and the section fields
     * it reads its hosts from (heal.startHost.seedField, hosts.pairs.fromConfig.field, heal.fields).
     */
    fun hosts(): List<String> {
        val urls = ArrayList<String>()
        if (enabled("mapple")) urls += mapple.bases
        if (enabled("vaplayer")) urls += vaplayer.wrapperBases + vaplayer.apiUrl + vaplayer.playerOrigin
        if (enabled("netmirror")) urls += netmirror.domains.take(1)
        for ((id, src) in engineSources) {
            if (!enabled(id)) continue
            val heal = src["heal"] as? JsonObject
            val fields = listOfNotNull(
                ((heal?.get("startHost") as? JsonObject)?.get("seedField") as? JsonPrimitive)?.contentOrNull,
                (((src["hosts"] as? JsonObject)?.get("pairs") as? JsonObject)?.get("fromConfig") as? JsonObject)?.let { (it["field"] as? JsonPrimitive)?.contentOrNull },
            ) + (heal?.get("fields") as? JsonObject)?.keys.orEmpty()
            urls += urlsIn(src["base"]) + urlsIn(src["hosts"]) + fields.flatMap { urlsIn(sectionField(id, it)) }
        }
        return urls.mapNotNull { runCatching { java.net.URI(it).host }.getOrNull() }.distinct()
    }

    /** Field [field] of section [id]: served, else as this APK ships it (the value the engine reads, ServedConfig.field). */
    private fun sectionField(id: String, field: String): JsonElement? =
        sections[id]?.get(field) ?: (SHIPPED_SECTIONS[id] as? JsonObject)?.get(field)

    /**
     * On/off: the record (`providers[p].on`), the apk route word `off`, and a section `enabled:false`.
     * The section read stays: a server that retired a provider sends `{enabled:false}` and no
     * `providers` entry (clientDoc.js configDoc), so this app's shipped record would stay on.
     */
    fun enabled(provider: String): Boolean = provider !in disabled && route(provider) != "off" && providers[provider]?.on != false

    /** The apk route word for [provider]: off, direct, proxy or device (served block over the baked table). */
    private fun route(provider: String): String? = routeTable.providers[provider]?.apk

    fun fingerprint(provider: String): String {
        val typed: Any? = when(provider) {
            "mapple" -> mapple; "vaplayer" -> vaplayer; "netmirror" -> netmirror
            "castletv" -> castletv; "multimovies" -> multimovies; "vidout" -> vidout; "hubcloud" -> hubcloud; "showsst" -> showsst; "vidrift" -> vidrift; "onetouchtv" -> onetouchtv
            else -> null
        }
        // The engine record the app runs for this id: its whole text, so any edit changes the fingerprint.
        // A typed section beside it still counts (the record reads served config fields).
        val record = engineEntries[provider]?.let { "engine:$it" }
        val section: Any = if (typed != null && record != null) "$typed|$record" else typed ?: record ?: "builtin"
        return java.security.MessageDigest.getInstance("SHA-256").digest("$provider|${enabled(provider)}|${route(provider)}|$section".toByteArray())
            .joinToString("") { "%02x".format(it) }
    }

    companion object {
        /** Owner 2026-11-22: the Telugu workhorses that resolve on the device. */
        val DEFAULT_PREWARM = setOf("mapple", "vidrift", "multimovies", "castletv", "netmirror")
        private val json = Json { ignoreUnknownKeys = true; isLenient = true }
        /** The sections the APK ships with its engine records (ServedConfig reads the same text). */
        private val SHIPPED_SECTIONS: JsonObject by lazy {
            runCatching { json.parseToJsonElement(com.chitram.app.data.ShippedEngineRecords.SECTIONS) as JsonObject }.getOrDefault(JsonObject(emptyMap()))
        }
        /** Every https URL string in [e], through lists and objects. */
        private fun urlsIn(e: JsonElement?): List<String> = when (e) {
            is JsonPrimitive -> listOfNotNull(e.takeIf { it.isString }?.content?.takeIf { it.startsWith("https://") })
            is JsonArray -> e.flatMap { urlsIn(it) }
            is JsonObject -> e.values.flatMap { urlsIn(it) }
            else -> emptyList()
        }
        private val SECTIONS = listOf("mapple", "vaplayer", "netmirror", "castletv", "multimovies", "vidout", "hubcloud", "showsst", "vidrift", "onetouchtv")

        /**
         * A JSON object with at least one known provider section. A 200 such as
         * `{"error":"x"}` is not a config and must not be cached (review M8).
         */
        fun hasConfigShape(text: String): Boolean = runCatching {
            (json.parseToJsonElement(text) as? JsonObject)?.let { o -> SECTIONS.any { o[it] is JsonObject } } == true
        }.getOrDefault(false)

        /** Defaults overlaid with whatever valid fields `text` carries. Throws only on non-JSON. */
        fun parse(text: String): ResolveConfig {
            val root = json.parseToJsonElement(text) as? JsonObject ?: return ResolveConfig()
            val d = ResolveConfig()
            val providers = com.chitram.app.data.ProviderRecords.parse(root["providers"])
            val runs = engineRuns(root["providers"], root.int("version"))
            return ResolveConfig(
                version = root.int("version") ?: d.version,
                ttlSec = root.long("ttlSec")?.coerceIn(60, 7 * 86400L) ?: d.ttlSec,
                mapple = (root["mapple"] as? JsonObject)?.let { mapple(it) } ?: d.mapple,
                vaplayer = (root["vaplayer"] as? JsonObject)?.let { vaplayer(it) } ?: d.vaplayer,
                netmirror = (root["netmirror"] as? JsonObject)?.let { netmirror(it) } ?: d.netmirror,
                castletv = (root["castletv"] as? JsonObject)?.let { o ->
                    val versions = (o["apiVersions"] as? JsonObject)
                    fun version(k: String, fallback: String) = versions?.str(k)?.takeIf { Regex("v[0-9]+(?:\\.[0-9]+){1,3}").matches(it) } ?: fallback
                    CastleConfig(bases = o.hosts("bases") ?: d.castletv.bases, keySuffix = o.str("keySuffix") ?: d.castletv.keySuffix,
                        apiVersions = CastleApiVersions(version("search",d.castletv.apiVersions.search),version("details",d.castletv.apiVersions.details),version("video",d.castletv.apiVersions.video)))
                } ?: d.castletv,
                multimovies = (root["multimovies"] as? JsonObject)?.let { o ->
                    MultiMoviesConfig(bases = o.hosts("bases") ?: d.multimovies.bases, resolvePath = o.path("resolvePath") ?: d.multimovies.resolvePath)
                } ?: d.multimovies,
                vidout = (root["vidout"] as? JsonObject)?.let { vidout(it) } ?: d.vidout,
                hubcloud = (root["hubcloud"] as? JsonObject)?.let { o ->
                    HubcloudConfig(o.bool("enabled") ?: d.hubcloud.enabled, endpoint(o,"base",d.hubcloud.base),
                        agent(o,d.hubcloud.userAgent),o.long("budgetMs")?.coerceIn(1000,12_000) ?: d.hubcloud.budgetMs,
                        // An absent, empty or all-invalid list keeps the built-in secret.
                        o.strings("sealSecrets")?.map { it.lowercase() }?.filter { Regex("[0-9a-f]{64}").matches(it) }
                            ?.distinct()?.take(8)?.takeIf { it.isNotEmpty() } ?: d.hubcloud.sealSecrets)
                } ?: d.hubcloud,
                vidrift = (root["vidrift"] as? JsonObject)?.let { vidrift(it) } ?: d.vidrift,
                onetouchtv = (root["onetouchtv"] as? JsonObject)?.let { onetouchtv(it) } ?: d.onetouchtv,
                // v5 documents still advertise retired ShowsSt endpoints. Other
                // sections remain backwards compatible with old/offline config.
                showsst = if ((root.int("version") ?: d.version) >= 6)
                    (root["showsst"] as? JsonObject)?.let { showsst(it) } ?: d.showsst else d.showsst,
                disabled = root.filterValues { (it as? JsonObject)?.bool("enabled") == false }.keys,
                routeTable = d.routeTable.merge(root["routes"] as? JsonObject),
                // No boolean `prewarm` (absent section, field missing, a string or a number):
                // the built-in default, never false. A config saved before the flag existed
                // (6 h ttl) left every provider off (phone 1.2.48, 2026-11-22).
                // Read from the section of every server with a record (shipped or served).
                prewarm = providers.keys.filter { n -> prewarmFlag(root, n) ?: (n in DEFAULT_PREWARM) }.toSet(),
                prewarmExplicit = providers.keys.any { prewarmFlag(root, it) != null },
                tmdb = (root["tmdb"] as? JsonObject)?.str("apiKey")?.trim()?.takeIf { validTmdbKey(it) }?.let { TmdbAuth(it) } ?: d.tmdb,
                providers = providers,
                engineEntries = runs.mapValues { it.value.first },
                engineSources = sourcesOf(runs),
                ordering = com.chitram.app.data.Lift.weightsOf(root["ordering"]),
                deviceRepair = (root["deviceRepair"] as? JsonObject)?.let { deviceRepair(it) } ?: d.deviceRepair,
                sections = root.filterValues { it is JsonObject }.mapValues { it.value as JsonObject },
            ).let { c -> c.copy(favourites = com.chitram.app.data.ProviderRecords.favourites(root["providers"], c.providers)) }
        }

        /**
         * id -> text of the engine record the app runs for it with this `providers` list and config
         * [version]; an id it runs none for keeps its served `type: json-source` entry (first wins).
         */
        internal fun engineEntries(list: JsonElement?, version: Int?): Map<String, String> = engineRuns(list, version).mapValues { it.value.first }

        /** [engineEntries] with each entry's `source` object beside its text. */
        internal fun engineRuns(list: JsonElement?, version: Int?): Map<String, Pair<String, JsonObject?>> {
            val out = LinkedHashMap<String, Pair<String, JsonObject?>>()
            for (e in (list as? kotlinx.serialization.json.JsonArray).orEmpty()) {
                val o = e as? JsonObject ?: continue
                if ((o["type"] as? JsonPrimitive)?.takeIf { it.isString }?.content != "json-source") continue
                val id = (o["id"] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: continue
                out.putIfAbsent(id, o.toString() to (o["source"] as? JsonObject))
            }
            val runs = com.chitram.app.engine.EngineRecords.select(list, version)
            for (r in runs) OnDeviceResolver.engineFor(r.id, runs)?.let { out[r.id] = it.toString() to it.source }
            return out
        }

        internal fun sourcesOf(runs: Map<String, Pair<String, JsonObject?>>): Map<String, JsonObject> =
            runs.mapNotNull { (id, v) -> v.second?.let { id to it } }.toMap()

        private val TMDB_V3 = Regex("^[a-f0-9]{32}$")
        private val TMDB_V4 = Regex("^eyJ[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+$")
        /** A TMDB v3 key (32 hex) or a v4 read token (JWT). */
        fun validTmdbKey(k: String): Boolean = TMDB_V3.matches(k) || (k.length <= 2048 && TMDB_V4.matches(k))

        private fun JsonObject.apiBases(key: String): List<String>? = strings(key)?.filter {
            runCatching { val u = java.net.URI(it); u.scheme == "https" && u.host != null && u.userInfo == null &&
                u.query == null && u.fragment == null && (u.path.isNullOrEmpty() || u.path == "/") }.getOrDefault(false)
        }?.map { it.trimEnd('/') }?.distinct()?.take(2)?.takeIf { it.isNotEmpty() }

        private fun vidrift(o: JsonObject): VidriftConfig {
            val d = VidriftConfig()
            fun template(key: String, fallback: String): String = o.str(key)?.takeIf {
                it.startsWith("/") && !it.startsWith("//") && it.contains("{id}") && !it.contains("..") && !it.replace("{id}", "").replace("{s}", "").replace("{e}", "").contains(Regex("[{}]")) &&
                    Regex("[A-Za-z0-9/{}/_.?=&-]+").matches(it) && (key != "tvPath" || (it.contains("{s}") && it.contains("{e}")))
            } ?: fallback
            return VidriftConfig(o.apiBases("bases") ?: d.bases,template("moviePath",d.moviePath),template("tvPath",d.tvPath))
        }
        private fun onetouchtv(o: JsonObject): OneTouchConfig {
            val d = OneTouchConfig()
            return OneTouchConfig(o.apiBases("bases") ?: d.bases,o.str("front")?.takeIf { runCatching { val u = java.net.URI(it); u.scheme == "https" && u.host != null && u.userInfo == null && u.query == null && u.fragment == null && (u.path.isNullOrEmpty() || u.path == "/") }.getOrDefault(false) }?.trimEnd('/') ?: d.front,
                o.str("key")?.takeIf { it.toByteArray().size == 32 } ?: d.key,
                o.str("iv")?.takeIf { it.toByteArray().size == 16 } ?: d.iv)
        }

        private fun showsst(o: JsonObject): ShowsstConfig {
            fun origin(value: String?): String? = value?.takeIf {
                runCatching { val u = java.net.URI(it); u.scheme == "https" && u.host != null && u.userInfo == null &&
                    u.fragment == null && u.query == null && (u.path.isNullOrEmpty() || u.path == "/") }.getOrDefault(false)
            }?.trimEnd('/')
            val mirrors = (o["mirrors"] as? JsonArray).orEmpty().mapNotNull { item ->
                val pair = item as? JsonObject ?: return@mapNotNull null
                val api = origin(pair.str("api")) ?: return@mapNotNull null
                val player = origin(pair.str("player")) ?: return@mapNotNull null
                ShowsstMirror(api, player)
            }.distinctBy { it.api }.take(2)
            return ShowsstConfig(mirrors.takeIf { it.isNotEmpty() } ?: ShowsstConfig.MIRRORS)
        }

        private fun endpoint(o: JsonObject, key: String, fallback: String): String = o.str(key)?.takeIf {
            runCatching { val u = java.net.URI(it); u.scheme == "https" && u.host != null && u.userInfo == null && u.fragment == null }.getOrDefault(false)
        }?.trimEnd('/') ?: fallback
        private fun agent(o: JsonObject, fallback: String): String = o.str("userAgent")?.takeIf { it.length <= 600 && !it.contains('\r') && !it.contains('\n') } ?: fallback
        private fun vidout(o: JsonObject): VidoutConfig {
            val d=VidoutConfig()
            return VidoutConfig(o.bool("enabled") ?: d.enabled,endpoint(o,"base",d.base),endpoint(o,"catalogue",d.catalogue),agent(o,d.userAgent),
                o.long("budgetMs")?.coerceIn(1000,60_000) ?: d.budgetMs,o.long("stepTimeoutMs")?.coerceIn(500,20_000) ?: d.stepTimeoutMs)
        }

        private fun prewarmFlag(root: JsonObject, n: String): Boolean? =
            (root[n] as? JsonObject)?.prim("prewarm")?.takeIf { !it.isString }?.booleanOrNull

        private fun mapple(o: JsonObject): MappleConfig {
            val d = MappleConfig()
            return MappleConfig(
                enabled = o.bool("enabled") ?: d.enabled,
                bases = o.hosts("bases") ?: d.bases,
                watchPath = o.path("watchPath") ?: d.watchPath,
                sessionPath = o.path("sessionPath") ?: d.sessionPath,
                mediaSessionPath = o.path("mediaSessionPath") ?: d.mediaSessionPath,
                encryptPath = o.path("encryptPath") ?: d.encryptPath,
                encryptEndpoint = o.str("encryptEndpoint") ?: d.encryptEndpoint,
                fronts = o.strings("fronts")?.takeIf { it.isNotEmpty() } ?: d.fronts,
                frontTimeoutMs = (o["frontTimeoutMs"] as? JsonObject)?.let { m ->
                    m.mapNotNull { (k, v) -> (v as? JsonPrimitive)?.longOrNull?.let { k to it.coerceIn(500, 60_000) } }.toMap()
                } ?: d.frontTimeoutMs,
                defaultFrontTimeoutMs = o.long("defaultFrontTimeoutMs")?.coerceIn(500, 60_000) ?: d.defaultFrontTimeoutMs,
                frontParallelism = o.int("frontParallelism")?.coerceIn(1, 8) ?: d.frontParallelism,
                frontCooldownMs = o.long("frontCooldownMs")?.coerceIn(0, 3_600_000) ?: d.frontCooldownMs,
                betterWaitMs = o.long("betterWaitMs")?.coerceIn(0, 20_000) ?: d.betterWaitMs,
                betterWaitMaxMs = o.long("betterWaitMaxMs")?.coerceIn(0, 30_000) ?: d.betterWaitMaxMs,
                stepTimeoutMs = o.long("stepTimeoutMs")?.coerceIn(1000, 60_000) ?: d.stepTimeoutMs,
                budgetMs = o.long("budgetMs")?.coerceIn(3000, 90_000) ?: d.budgetMs,
                sessionTtlMs = o.long("sessionTtlMs")?.coerceIn(0, 21_600_000) ?: d.sessionTtlMs,
                unavailableMarker = o.str("unavailableMarker") ?: d.unavailableMarker,
                userAgent = o.str("userAgent") ?: d.userAgent,
                powMaxIterations = o.int("powMaxIterations")?.coerceIn(1000, 200_000_000) ?: d.powMaxIterations,
            )
        }

        private fun vaplayer(o: JsonObject): VaplayerConfig {
            val d = VaplayerConfig()
            return VaplayerConfig(
                enabled = o.bool("enabled") ?: d.enabled,
                wrapperBases = o.hosts("wrapperBases") ?: d.wrapperBases,
                vaSrcPath = o.path("vaSrcPath") ?: d.vaSrcPath,
                embedMoviePath = o.path("embedMoviePath") ?: d.embedMoviePath,
                embedTvPath = o.path("embedTvPath") ?: d.embedTvPath,
                apiUrl = o.str("apiUrl")?.takeIf { it.startsWith("https://") } ?: d.apiUrl,
                playerOrigin = o.str("playerOrigin")?.takeIf { it.startsWith("https://") }?.trimEnd('/') ?: d.playerOrigin,
                apiTokenRegex = o.str("apiTokenRegex")?.takeIf { r -> runCatching { Regex(r) }.isSuccess } ?: d.apiTokenRegex,
                generatePath = o.path("generatePath") ?: d.generatePath,
                tokenPlaceholder = o.str("tokenPlaceholder") ?: d.tokenPlaceholder,
                plaintextOffset = o.int("plaintextOffset")?.coerceIn(0, 64) ?: d.plaintextOffset,
                userAgent = o.str("userAgent") ?: d.userAgent,
                stepTimeoutMs = o.long("stepTimeoutMs")?.coerceIn(1000, 60_000) ?: d.stepTimeoutMs,
                budgetMs = o.long("budgetMs")?.coerceIn(3000, 90_000) ?: d.budgetMs,
                probeSegment = o.bool("probeSegment") ?: d.probeSegment,
            )
        }

        private fun netmirror(o: JsonObject): NetmirrorConfig {
            val d = NetmirrorConfig()
            return NetmirrorConfig(
                enabled = o.bool("enabled") ?: d.enabled,
                domains = o.hosts("domains") ?: d.domains,
                budgetMs = o.long("budgetMs")?.coerceIn(3000, 90_000) ?: d.budgetMs,
                maxCalls = o.int("maxCalls")?.coerceIn(1, 50) ?: d.maxCalls,
                budgetWindowMs = o.long("budgetWindowMs")?.coerceIn(60_000, 3_600_000) ?: d.budgetWindowMs,
                cooldownMs = o.long("cooldownMs")?.coerceIn(60_000, 7_200_000) ?: d.cooldownMs,
                apiTtlMs = o.long("apiTtlMs")?.coerceIn(60_000, 3_600_000) ?: d.apiTtlMs,
                sessionTtlMs = o.long("sessionTtlMs")?.coerceIn(60_000, 86_400_000) ?: d.sessionTtlMs,
                metadataTtlMs = o.long("metadataTtlMs")?.coerceIn(60_000, 604_800_000) ?: d.metadataTtlMs,
                playerTtlMs = o.long("playerTtlMs")?.coerceIn(0, 60_000) ?: d.playerTtlMs,
            )
        }

        /** Each bad or missing field keeps its default; unknown or unrepairable providers are left out. */
        private fun deviceRepair(o: JsonObject): DeviceRepairConfig {
            val d = DeviceRepairConfig()
            return DeviceRepairConfig(
                enabled = o.bool("enabled") ?: d.enabled,
                report = o.bool("report") ?: d.report,
                providers = o.strings("providers")?.map { it.lowercase() }?.filter { it in DeviceRepairConfig.REPAIRABLE }?.toSet() ?: d.providers,
            )
        }

        private fun JsonObject.prim(k: String): JsonPrimitive? = this[k] as? JsonPrimitive
        private fun JsonObject.str(k: String): String? = prim(k)?.takeIf { it.isString }?.contentOrNull?.takeIf { it.isNotBlank() }
        private fun JsonObject.path(k: String): String? = str(k)?.takeIf { it.startsWith("/") }
        private fun JsonObject.int(k: String): Int? = prim(k)?.intOrNull
        private fun JsonObject.long(k: String): Long? = prim(k)?.longOrNull
        private fun JsonObject.bool(k: String): Boolean? = prim(k)?.booleanOrNull
        private fun JsonObject.strings(k: String): List<String>? = (this[k] as? JsonArray)
            ?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull?.trim()?.takeIf(String::isNotEmpty) }
        /** https hosts only; an empty or all-invalid list keeps the default. */
        private fun JsonObject.hosts(k: String): List<String>? = strings(k)
            ?.filter { it.startsWith("https://") }?.map { it.trimEnd('/') }?.takeIf { it.isNotEmpty() }
    }
}

/**
 * The override config: fetched from the backend, kept in KeyValue with its TTL
 * and its source, defaults when nothing was ever fetched. Order: the VM merged
 * view at [url] (built-in + remote + VM heals), then the static copy at
 * [remoteUrl] (no heals) when the VM fetch fails or the VM breaker is open
 * ([vmUp] false).
 *
 * Review I1: the remote copy never displaces a cached VM copy (up to
 * VM_MAX_AGE_MS old); it only fills when there is no VM copy. A remote copy
 * lives RETRY_MS, so the VM is asked again soon. When every fetch fails the
 * last good copy stays (even if stale) and no fetch is retried for RETRY_MS,
 * so a down backend never adds its timeout to every play.
 *
 * Review M7: [get] waits at most WAIT_MS for a refresh; past that it returns
 * the cached (stale) copy or defaults while the refresh finishes in the
 * background.
 */
class ResolveConfigStore(
    client: OkHttpClient,
    private val url: String,
    private val kv: KeyValue,
    private val remoteUrl: String? = null,
    private val vmUp: () -> Boolean = { true },
    /**
     * The TMDB key compiled into this build (BuildConfig.TMDB_BUILD_KEY, read from the git-ignored
     * android/local.properties). Used only when no served or saved key exists, so a first start
     * with our hosts down still has one. Empty: no build key, as before. Never logged.
     */
    private val builtTmdb: String = "",
    /** Last, so existing callers keep their trailing-lambda clock. */
    private val now: () -> Long = System::currentTimeMillis,
) {
    private val http = client.newBuilder().callTimeout(FETCH_TIMEOUT_MS, TimeUnit.MILLISECONDS).build()
    private class Copy(val cfg: ResolveConfig, val at: Long, val from: String)
    @Volatile private var mem: Copy? = null
    @Volatile private var lastAttempt = 0L
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var inflight: Deferred<ResolveConfig>? = null

    data class Lease(val provider: String, val cfg: ResolveConfig, val fingerprint: String)
    private val listeners = java.util.concurrent.CopyOnWriteArrayList<(ResolveConfig, ResolveConfig) -> Unit>()
    fun onChange(listener: (ResolveConfig, ResolveConfig) -> Unit): () -> Unit { listeners.add(listener); return { listeners.remove(listener) } }
    fun lease(provider: String): Lease = synchronized(this) { val cfg=current(); Lease(provider,cfg,cfg.fingerprint(provider)) }
    fun isCurrent(lease: Lease): Boolean = synchronized(this) { current().fingerprint(lease.provider) == lease.fingerprint }
    fun ifCurrent(lease: Lease, write: () -> Unit): Boolean = synchronized(this) {
        if (!isCurrent(lease)) false else { write(); true }
    }

    /** Cached or default config, no network. */
    fun current(): ResolveConfig = cached()?.cfg ?: defaults()

    /** Nothing saved: the built-in config, with the build's TMDB key when it has one. */
    private fun defaults(): ResolveConfig = withBuiltTmdb(ResolveConfig())

    /** No served or saved key: the build's key (never saved, so a later served key replaces it). */
    private fun withBuiltTmdb(cfg: ResolveConfig): ResolveConfig =
        if (cfg.tmdb.present || !ResolveConfig.validTmdbKey(builtTmdb)) cfg else cfg.copy(tmdb = TmdbAuth(builtTmdb))

    /** Where [current] came from: `vm`, `remote`, or `builtin` (nothing saved). */
    fun source(): String = cached()?.from ?: FROM_BUILTIN

    /** Cache hits and details prewarming can learn about a heal without waiting for the VM. */
    fun refreshIfDueAsync() {
        val c = cached()
        if (c != null && now() - c.at < lifeMs(c)) return
        if (now() - lastAttempt < RETRY_MS) return
        synchronized(this) {
            if (inflight?.isActive != true) inflight = scope.async { refresh() }
        }
    }

    suspend fun get(): ResolveConfig {
        val c = cached()
        // Gap 1.6: a negative age (the clock was set back after the save) is stale, not fresh for ever.
        if (c != null && now() - c.at in 0 until lifeMs(c)) return c.cfg
        // A refresh already running (refreshIfDueAsync set lastAttempt) is awaited, not skipped.
        val running = synchronized(this) { inflight?.takeIf { it.isActive } }
        if (running == null && now() - lastAttempt in 0 until RETRY_MS) return c?.cfg ?: defaults()
        val job = running ?: synchronized(this) { inflight?.takeIf { it.isActive } ?: scope.async { refresh() }.also { inflight = it } }
        return withTimeoutOrNull(WAIT_MS) { job.await() } ?: current().also {
            android.util.Log.i("Chitram", "resolve-config: no answer in ${WAIT_MS}ms; using ${if (cached() != null) "cached" else "defaults"}, refresh continues")
        }
    }

    suspend fun refresh(): ResolveConfig {
        lastAttempt = now()
        val prev = cached()
        val why = mutableListOf<String>()
        if (vmUp()) fetchOrNull(url, FROM_VM, why)?.let { return it } else why += "vm paused"
        if (prev != null && prev.from == FROM_VM && now() - prev.at in 0 until VM_MAX_AGE_MS) {
            android.util.Log.i("Chitram", "resolve-config: vm failed (${why.joinToString("; ")}); keeping cached vm copy (age ${(now() - prev.at) / 1000}s), remote not asked")
            return prev.cfg
        }
        remoteUrl?.let { u -> fetchOrNull(u, FROM_REMOTE, why)?.let { return it } }
        android.util.Log.i("Chitram", "resolve-config: fetch failed (${why.joinToString("; ")}); using ${if (prev != null) "cached" else "defaults"}")
        return current()
    }

    private suspend fun fetchOrNull(u: String, from: String, why: MutableList<String>): ResolveConfig? = try {
        val req = Request.Builder().url(u).cacheControl(CacheControl.Builder().noStore().noCache().build()).build()
        val r = http.fetch(req)
        if (!r.ok) throw StepException("resolve-config", r.code, "HTTP ${r.code}")
        // An error page or error object with 200 is not a config: the next url is tried.
        if (!r.body.trimStart().startsWith("{")) throw StepException("resolve-config", r.code, "not a JSON object")
        if (!ResolveConfig.hasConfigShape(r.body)) throw StepException("resolve-config", r.code, "no provider section")
        val cfg = withSavedTmdb(ResolveConfig.parse(r.body))
        val at = now()
        val previous = synchronized(this) {
            val old = current()
            mem = Copy(cfg, at, from)
            com.chitram.app.data.ProviderRecords.use(cfg.providers, cfg.favourites)
            com.chitram.app.engine.EngineRecords.use(com.chitram.app.engine.EngineRecords.providersOf(r.body), com.chitram.app.engine.EngineRecords.versionOf(r.body))
            com.chitram.app.engine.ServedConfig.use(r.body)
            com.chitram.app.data.Lift.use(cfg.ordering)
            kv.put(KEY, r.body)
            kv.put(KEY_AT, at.toString())
            kv.put(KEY_FROM, from)
            old
        }
        listeners.forEach { listener -> runCatching { listener(previous,cfg) }.onFailure { android.util.Log.i("Chitram","resolve-config: listener failed ${it.javaClass.simpleName}") } }
        android.util.Log.i("Chitram", "resolve-config: fetched v${cfg.version} from $from")
        cfg
    } catch (e: Exception) {
        if (e is kotlinx.coroutines.CancellationException) throw e
        why += "$from ${e.message}"
        null
    }

    /** A VM copy lives ttlSec; a remote copy at most RETRY_MS, so the VM is retried soon. */
    private fun lifeMs(c: Copy): Long = if (c.from == FROM_REMOTE) minOf(c.cfg.ttlSec * 1000, RETRY_MS) else c.cfg.ttlSec * 1000

    private fun cached(): Copy? {
        mem?.let { return it }
        val raw = kv.get(KEY) ?: return null
        val at = kv.get(KEY_AT)?.toLongOrNull() ?: 0L
        // No source recorded: written by a build that only fetched from the VM.
        val from = kv.get(KEY_FROM) ?: FROM_VM
        return runCatching { ResolveConfig.parse(raw) }.getOrNull()?.let { Copy(withSavedTmdb(it), at, from).also { p -> mem = p; com.chitram.app.data.ProviderRecords.use(p.cfg.providers, p.cfg.favourites); com.chitram.app.engine.EngineRecords.use(com.chitram.app.engine.EngineRecords.providersOf(raw), com.chitram.app.engine.EngineRecords.versionOf(raw)); com.chitram.app.engine.ServedConfig.use(raw); com.chitram.app.data.Lift.use(p.cfg.ordering) } }
    }

    /**
     * The TMDB key lives in its own entry: the VM serves it, the static web copy
     * (fetched when the VM is down) never does. A config with a key saves it; one
     * without keeps the saved key, so a server-down period cannot erase it.
     */
    private fun withSavedTmdb(cfg: ResolveConfig): ResolveConfig {
        if (cfg.tmdb.present) {
            if (kv.get(KEY_TMDB) != cfg.tmdb.apiKey) kv.put(KEY_TMDB, cfg.tmdb.apiKey)
            return cfg
        }
        val saved = kv.get(KEY_TMDB)?.takeIf { ResolveConfig.validTmdbKey(it) } ?: return withBuiltTmdb(cfg)
        return cfg.copy(tmdb = TmdbAuth(saved))
    }

    companion object {
        /** Proposed backend route; until it exists the fetch 404s and defaults apply. */
        const val PATH = "/api/resolve-config"
        /**
         * Static copy of the remote resolve-config on the chtrm web host (web/public,
         * served by Vercel, so it answers with the VM down). Path relative to Api.BASE.
         */
        const val REMOTE_PATH = "/resolve-config.json"
        const val KEY = "resolve.config"
        const val KEY_AT = "resolve.config.at"
        const val KEY_FROM = "resolve.config.from"
        const val KEY_TMDB = "resolve.config.tmdb"
        const val FROM_VM = "vm"
        const val FROM_REMOTE = "remote"
        const val FROM_BUILTIN = "builtin"
        const val RETRY_MS = 10 * 60 * 1000L
        const val FETCH_TIMEOUT_MS = 4000L
        /** Longest a play waits for a config refresh before using the cached copy (review M7). */
        const val WAIT_MS = 4000L
        /** A VM copy older than this (the ttlSec ceiling, 7 days) may be replaced by the remote copy. */
        const val VM_MAX_AGE_MS = 7 * 86400 * 1000L
    }
}
