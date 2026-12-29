package com.chitram.app.data

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.delay
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.serialization.DeserializationStrategy
import kotlinx.serialization.json.Json
import okhttp3.Cache
import okhttp3.CacheControl
import okhttp3.Call
import okhttp3.Callback
import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.booleanOrNull
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okio.buffer
import java.io.File
import java.io.IOException
import java.net.URLEncoder
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/**
 * One play, sent as a `play` event (docs/api/events.md). [mediaUrl] stays on the
 * device: only its identity (host + path, DeviceEvents.identity) is queued or sent.
 */
data class PlaybackReport(
    val type: String,
    val tmdbId: Long,
    val season: Int = 0,
    val episode: Int = 0,
    val provider: String,
    val ok: Boolean,
    val reason: String? = null,
    val startupMs: Long = 0,
    val waitMs: Long = 0,
    val stallCount: Int = 0,
    val stallMs: Long = 0,
    val recoveryCount: Int = 0,
    val mediaUrl: String? = null,
    /** "tv" or "mobile", as the web sends. */
    val device: String? = null,
    /** The audio language asked for. */
    val wantLang: String? = null,
    /** Audio languages read from the tracks or the PMT; empty when none were read. */
    val heardLangs: List<String> = emptyList(),
    /** [wantLang] is in [heardLangs]; null when no track was read. */
    val langOk: Boolean? = null,
    /** `wifi`, `cellular` or `ethernet`. */
    val connection: String? = null,
    /** `device` (on-device resolver row) or `server` (/api/streams row); null: not sent. */
    val resolvePath: String? = null,
    /**
     * One playback session: random per title/episode opened (PlayerVm.start), the same on
     * every report of that session, never per device. The server counts one play per id
     * (lib/plays/counter.js). Null: not sent.
     */
    val playId: String? = null,
    /** Main-thread freezes (FreezeMeter) since Play: count, the worst in ms, and its screen:phase. */
    val freezes: Int = 0,
    val freezeMs: Long = 0,
    val freezeAt: String? = null,
)

class HttpException(val code: Int) : IOException("HTTP $code")

/** `codecs` of a /hybrid/pair answer: the fused master's video CODECS and its audio codec. */
@kotlinx.serialization.Serializable
data class PairCodecs(val video: List<String> = emptyList(), val audio: String? = null)

@kotlinx.serialization.Serializable
internal data class PairResponse(val url: String? = null, val delta: Double = 0.0, val padded: Boolean = false, val codecs: PairCodecs? = null)

/** POST /hybrid/pair (Step 2 Task 1, with `language`). */
sealed interface PairOutcome {
    /** 200: the server fused the picture with the donor's `language` audio. */
    data class Ok(val url: String, val codecs: PairCodecs?, val padded: Boolean, val delta: Double) : PairOutcome
    /** 4xx: 409 'not pairable' (the donor lacks the language, a different cut, unreadable) or another client error. */
    data class Refused(val reason: String?) : PairOutcome
    /** IO error, timeout (call or per-try), 5xx or an unreadable 2xx. Task 6 falls back to the device here. */
    data class Unreachable(val detail: String) : PairOutcome
}

/**
 * Client for the web app's API (https://chtrm2.vercel.app). The same routes the
 * site uses: /api/rows, /api/search, /api/title, /api/season, and /api/streams,
 * which Vercel rewrites to the stream backend.
 */
/**
 * `client` has no HTTP cache: the player and Coil share it, and video must never
 * land in a cache. Catalog calls go through `catalogClient`, which adds `httpCache`
 * and a 1 h policy. Streams always use `client` with no-store.
 */
class Api(
    val client: OkHttpClient,
    private val base: String = BASE,
    httpCache: Cache? = null,
    /** /api/streams goes straight to the VM, so a Vercel fault and a VM fault look different. */
    private val vmBase: String = VM,
    private val vm: VmHealth? = null,
    private val streamsCallTimeoutMs: Long = STREAMS_CALL_TIMEOUT_MS,
    private val streamsFullTimeoutMs: Long = STREAMS_FULL_TIMEOUT_MS,
    /** Fix C: no response headers from /api/streams in this long sends a second call on a fresh connection. */
    private val streamsHedgeMs: Long = STREAMS_HEDGE_MS,
    /** VM answers kept 30 min on the device (StreamCache); null keeps none (tests). */
    private val streamCache: com.chitram.app.resolve.StreamCache? = null,
    private val catalogHedgeMs: Long = CATALOG_HEDGE_MS,
    /** Where queued events live (EventQueue); App passes its `events` prefs file. Null: memory (tests). */
    eventsKv: KeyValue? = null,
    /** The `revision` of the resolve-config in use (cfgRev), passed by App; null: none sent. */
    private val configRevision: (() -> String?)? = null,
    /** The server serves a newer revision: refresh resolve-config now (App's store). Null: nothing. */
    private val onConfigBehind: (() -> Unit)? = null,
    /** `tv` or `mobile` for the events envelope, passed by App; null: not sent. */
    private val deviceKind: String? = null,
    /** Cap on one /api/health probe (LoadingModel.SERVICE_PROBE_TIMEOUT_MS). */
    private val healthTimeoutMs: Long = HEALTH_TIMEOUT_MS,
) {
    /** Device events waiting for the VM (docs/api/events.md). Kept across app kills. */
    val events: EventQueue = EventQueue(eventsKv ?: MemoryKeyValue())

    private val eventSender: EventSender by lazy {
        EventSender(
            reportClient, eventsUrl = "$vmBase/api/events", legacyUrl = "$base/api/playback-report", queue = events,
            app = appVersion,
            dev = deviceKind,
            cfgRev = { configRevision?.invoke() },
            onCfgRev = { onConfigBehind?.invoke() },
            // The VM breaker is open: a send would only time out.
            allow = { vmUp },
        )
    }

    /** BuildConfig.VERSION_NAME: the envelope `app` and each event's `appVersion`. */
    private val appVersion: String? by lazy { runCatching { com.chitram.app.BuildConfig.VERSION_NAME }.getOrNull() }

    /** Send queued events now, in the background (app start, network back, VM back, after a play). */
    fun flushEvents(why: String) = eventSender.flushAsync(why)

    /** False while the VM breaker is open (paused after failures): no VM call would go out. */
    val vmUp: Boolean get() = vm?.allow() != false
    /** Launch extra `vmDown`: pause VM calls as after FAILS failures (VmHealth.forceDown). */
    fun forceVmDown() { vm?.forceDown() }

    /** The VM breaker is open: no call went out. */
    class VmDown(detail: String) : IOException(detail)

    /** 3s connect: a dead host fails fast. The VM's own provider deadline is 20s. */
    private val vmClient: OkHttpClient by lazy {
        client.newBuilder()
            .connectTimeout(VM_CONNECT_TIMEOUT_MS, TimeUnit.MILLISECONDS)
            .readTimeout(streamsCallTimeoutMs, TimeUnit.MILLISECONDS)
            .callTimeout(streamsCallTimeoutMs, TimeUnit.MILLISECONDS)
            .build()
    }
    /** The ?full=1 follow-up waits for every provider on the VM (web uses 60s). */
    private val fullClient: OkHttpClient by lazy {
        client.newBuilder()
            .connectTimeout(VM_CONNECT_TIMEOUT_MS, TimeUnit.MILLISECONDS)
            .readTimeout(streamsFullTimeoutMs, TimeUnit.MILLISECONDS)
            .callTimeout(streamsFullTimeoutMs, TimeUnit.MILLISECONDS)
            .build()
    }
    private val statusClient: OkHttpClient by lazy {
        client.newBuilder().connectTimeout(VM_CONNECT_TIMEOUT_MS, TimeUnit.MILLISECONDS)
            .callTimeout(VM_CONNECT_TIMEOUT_MS, TimeUnit.MILLISECONDS).build()
    }

    internal val catalogClient: OkHttpClient =
        if (httpCache == null) client
        else client.newBuilder().cache(httpCache).addNetworkInterceptor(CatalogCachePolicy).build()

    /**
     * 1.2.52: the details page's JSON calls (/api/title, /api/similar, /api/rows ...)
     * end in [CATALOG_CALL_TIMEOUT_MS], not the 30 s read timeout: Dhurandhar's
     * /full hung 30003 ms on a dead pooled connection (dns -1, connect -1). Same pool
     * and http cache as [catalogClient]; [get] hedges them after [catalogHedgeMs].
     */
    internal val catalogJsonClient: OkHttpClient by lazy {
        catalogClient.newBuilder().callTimeout(CATALOG_CALL_TIMEOUT_MS, TimeUnit.MILLISECONDS).build()
    }

    /**
     * The default network changed (Wi-Fi to LTE and back): pooled connections may
     * be dead without knowing it, so drop the idle ones; the next call connects anew.
     * Every client built from [client] shares its pool.
     */
    /**
     * 2026-12-26: true when the app's own connects say [url]'s host is down while the
     * network works (ConnectBook.hostDown). The player can leave such a row at once.
     */
    fun hostDown(url: String): Boolean {
        val host = url.toHttpUrlOrNull()?.host ?: return false
        return (client.dns as? HedgedDns)?.connects?.hostDown(host) == true
    }

    fun networkChanged(why: String) {
        val n = client.connectionPool.connectionCount()
        client.connectionPool.evictAll()
        // Review 1.2.110: failed connects belong to the old network; hostDown starts again (ConnectBook.clear).
        (client.dns as? HedgedDns)?.connects?.clear()
        android.util.Log.i("Chitram", "[http] network changed ($why): $n pooled connection(s) evicted")
        // A new default network is often the network coming back: send what waited.
        flushEvents("network changed")
    }

    companion object {
        /** A catalog JSON call with no response headers in this long is sent again on a fresh connection. */
        const val CATALOG_HEDGE_MS = 2_500L
        const val CATALOG_CALL_TIMEOUT_MS = 10_000L
        /** HTTP/2 PING on idle shared connections, so a dead one is found and dropped. */
        const val PING_INTERVAL_MS = 10_000L
        const val BASE = "https://chtrm2.vercel.app"
        /** The VM origin (Vercel rewrites /api/streams here). */
        const val VM = "https://tmdb-187-127-137-163.sslip.io"
        const val VM_CONNECT_TIMEOUT_MS = 3_000L
        /**
         * Connect timeout for a VM row playing direct: it has the proxied url to
         * fall back to (DirectRoute), so a dead host may fail fast.
         */
        const val DIRECT_CONNECT_TIMEOUT_MS = 3_000L
        /**
         * Connect timeout for on-device rows and the MultiMovies resolver: no
         * proxy fallback, and a live Cloudflare host once took 7.6 s to connect
         * (multimovies-slow-rca.md section 2), so 8 s, not 3 s (review I1).
         */
        const val DEVICE_CONNECT_TIMEOUT_MS = 8_000L
        /** Was readTimeout 120s + callTimeout 125s with 2 retries. */
        const val STREAMS_CALL_TIMEOUT_MS = 22_000L
        /** A9 follow-up, same as web/lib/backend.js. */
        const val STREAMS_FULL_TIMEOUT_MS = 60_000L
        /** Fix C: all 3 measured VM answers had headers in 1.1-3.1 s (first-play-slow.md). */
        const val STREAMS_HEDGE_MS = 6_000L
        const val IMG = "https://image.tmdb.org/t/p"
        /** Phone card and detail poster: 112-104 dp x 3 = 312-336 px; w500 leaves headroom (owner 2026-11-21). */
        const val POSTER_PHONE = "w500"
        /** TV card: 219 px at 1080p, so w342 is already sharp. */
        const val POSTER_TV = "w342"
        /** Phone hero/detail backdrop: full width 1080-1440 px. */
        const val BACKDROP_PHONE = "w1280"
        /** Fire TV hero/detail backdrop: TMDB has no 1920 size, so `original`, decoded down (see [decodeBound]). */
        const val BACKDROP_TV = "original"
        /** Hero title logo (transparent png). */
        const val LOGO = "w500"
        val json = Json { ignoreUnknownKeys = true; coerceInputValues = true; explicitNulls = false; isLenient = true }

        /** How long a catalog response stays fresh on the device. */
        const val CATALOG_MAX_AGE_S = 3600
        /** How long past its max-age a stored /full is still shown while it revalidates. */
        const val FULL_MAX_STALE_S = 7 * 24 * 3600
        const val HTTP_CACHE_BYTES = 30L * 1024 * 1024

        /** Only these routes are cached. Anything else (streams included) is not. */
        private val CATALOG_PREFIXES = listOf(
            "/api/rows/", "/api/search", "/api/title/", "/api/similar/",
            "/api/person/", "/api/season/",
        )

        fun isCatalogPath(path: String): Boolean =
            !path.startsWith("/api/streams") && CATALOG_PREFIXES.any { path.startsWith(it) }

        /** Uncached client for the player, Coil and streams. */
        fun buildClient(dns: okhttp3.Dns = okhttp3.Dns.SYSTEM): OkHttpClient = OkHttpClient.Builder()
            // Engine media.route.inlinePlaylist: playlists an answer gave as text, served from memory on the device.
            .addInterceptor(com.chitram.app.engine.InlinePlaylists.Interceptor)
            .dns(dns)
            // 2026-12-26: a host with many addresses leaves a dead one in 1.5 s (ConnectBook).
            .apply { (dns as? HedgedDns)?.let { socketFactory(it.connects.socketFactory) } }
            .pingInterval(PING_INTERVAL_MS, TimeUnit.MILLISECONDS)
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .eventListenerFactory { SlowCallLog() }
            .build()

        /** Calls slower than this are logged with their DNS / connect split ("slow http" in logcat). */
        const val SLOW_CALL_MS = 1500L

        const val REPORT_TIMEOUT_S = 5L
        const val HEALTH_TIMEOUT_MS = 3_000L

        /** `revision` of a stored /api/resolve-config body (cfgRev), or null. */
        fun revisionOf(body: String): String? = runCatching {
            (json.parseToJsonElement(body).jsonObject["revision"] as? kotlinx.serialization.json.JsonPrimitive)
                ?.takeIf { it.isString }?.content?.takeIf { it.isNotBlank() }
        }.getOrNull()

        /** /hybrid/pair body: same sides as web pairSources, plus the asked `language`. */
        fun pairBody(video: Source, audio: Source, language: String, tmdbId: Long, type: String): String = buildJsonObject {
            // The proxied url, as before direct play existed: the server unwraps it.
            fun side(s: Source) = buildJsonObject {
                put("url", com.chitram.app.player.DirectRoute.proxyOf(s).url); put("provider", s.provider); put("quality", s.quality)
                if (!s.codecString.isNullOrBlank()) put("codecs", s.codecString)
            }
            put("video", side(video)); put("audio", side(audio)); put("language", language)
            if (tmdbId > 0) { put("tmdbId", tmdbId); put("type", if (type == "tv" || type == "series") "series" else "movie") }
        }.toString()

        fun httpCache(cacheDir: File): Cache = Cache(File(cacheDir, "http"), HTTP_CACHE_BYTES)

        /** Respect server failure/degradation policy instead of upgrading it to a 1 h success. */
        internal val CatalogCachePolicy = Interceptor { chain ->
            val res = chain.proceed(chain.request())
            val path = chain.request().url.encodedPath
            val listRoute = path.startsWith("/api/rows/") || path.startsWith("/api/search") ||
                path.startsWith("/api/similar/")
            // A network interceptor sees the body before OkHttp unzips it: read the
            // plain JSON, or every gzipped list answer looks unparseable and is no-store.
            val body = if (res.isSuccessful && listRoute) runCatching {
                val peeked = res.peekBody(1024L * 1024)
                val text = if (res.header("Content-Encoding").equals("gzip", ignoreCase = true))
                    okio.GzipSource(peeked.source()).buffer().use { it.readUtf8() }
                else peeked.string()
                json.parseToJsonElement(text).jsonObject
            }.getOrNull() else null
            val state = body?.get("status")?.jsonPrimitive?.contentOrNull
            val typedGood = (state == "success" || state == "empty") &&
                body?.get("stale")?.jsonPrimitive?.booleanOrNull != true
            val legacyGood = state == null && body?.get("titles")?.toString()?.let { it != "[]" } == true
            val cacheable = (res.isSuccessful || res.code == 304) && isCatalogPath(path) &&
                !res.cacheControl.noStore && (!listRoute || typedGood || legacyGood || res.code == 304)
            val policy = when {
                !cacheable -> "no-store"
                res.cacheControl.maxAgeSeconds > 0 -> res.header("Cache-Control")!!
                // Home rows live as short as 10 min (hero, top10) and are sent with max-age=0:
                // that must not become a 1 h copy on the device. Home has its own saved rows.
                path.startsWith("/api/rows/") -> res.header("Cache-Control") ?: "no-cache"
                else -> "public, max-age=$CATALOG_MAX_AGE_S"
            }
            res.newBuilder().removeHeader("Pragma").removeHeader("Expires")
                .header("Cache-Control", policy).build()
        }

        /**
         * TMDB image url sized for the surface. The old rule was "never
         * `original`". Owner 2026-11-21: the Fire TV hero uses `original`
         * (3640 px, ~1.5 MB) because w1280 upscales 1.5x on a 1920 screen.
         * `original` is safe only because Art() decodes it down to the screen
         * ([decodeBound]): a full 3640x2048 ARGB bitmap is ~30 MB of Fire TV heap.
         */
        fun image(path: String?, size: String): String? = when {
            path.isNullOrEmpty() -> null
            path.startsWith("http") -> path
            else -> "$IMG/$size$path"
        }

        /**
         * Decode bound (px) for an image of this TMDB size on a screen of
         * [screenW] x [screenH]: the screen for `original`, else null (the
         * view's own constraints, Coil's default). Never more than the screen,
         * so Fire TV memory never holds a 3640 px bitmap.
         */
        fun decodeBound(size: String, screenW: Int, screenH: Int): Pair<Int, Int>? =
            if (size == "original" && screenW > 0 && screenH > 0) screenW to screenH else null
    }

    /** Request for `path`. Non-catalog paths (streams) carry no-store. */
    internal fun request(path: String): Request = Request.Builder().url((base + path).toHttpUrl().newBuilder().apply {
        // Old installed versions cached outage-derived empty lists as successes.
        // A new cache key prevents those disk entries from surviving this fix.
        if (path.startsWith("/api/rows/") || path.startsWith("/api/search") ||
            path.startsWith("/api/similar/")) addQueryParameter("_catalog", "2")
    }.build())
        .apply { if (!isCatalogPath(path)) cacheControl(CacheControl.Builder().noStore().noCache().build()) }
        .build()

    private suspend fun get(path: String): String =
        if (isCatalogPath(path)) hedged(catalogJsonClient, request(path), catalogHedgeMs) else call(client, request(path))

    private suspend fun call(c: OkHttpClient, req: Request, onHeaders: (() -> Unit)? = null): String {
        val call = c.newCall(req)
        return withContext(Dispatchers.IO) {
            suspendCancellableCoroutine { cont ->
                cont.invokeOnCancellation {
                // Cancellation handlers may run on the UI thread. Closing a TLS
                // socket can perform network I/O on Fire OS, just like pool eviction.
                Dispatchers.IO.dispatch(kotlin.coroutines.EmptyCoroutineContext, Runnable { call.cancel() })
            }
                call.enqueue(object : Callback {
                    override fun onFailure(call: Call, e: IOException) { cont.resumeWithException(e) }
                    override fun onResponse(call: Call, response: Response) {
                        onHeaders?.invoke()
                        response.use {
                            if (!it.isSuccessful) cont.resumeWithException(HttpException(it.code))
                            else try { cont.resume(withAnswerAge(req, it, it.body!!.string())) } catch (e: IOException) { cont.resumeWithException(e) }
                        }
                    }
                })
            }
        }
    }

    private suspend fun <T> getJson(path: String, de: DeserializationStrategy<T>): T = decode(de, get(path))

    /**
     * A row answer may be an edge copy minutes old: its age goes into the body
     * as ageMs (CatalogTitles.ageMs), so CatalogSnapshotStore.put counts the
     * server-stated life from when the server sent it, whatever the device clock.
     */
    private fun withAnswerAge(req: Request, res: Response, text: String): String {
        if (!req.url.encodedPath.startsWith("/api/rows/")) return text
        val age = answerAgeMs(res)
        val body = text.trimStart()
        if (age <= 0 || !body.startsWith("{")) return text
        val rest = body.substring(1).trimStart()
        return "{\"ageMs\":$age" + (if (rest.startsWith("}")) "" else ",") + rest
    }

    /**
     * 2026-12-20 main-thread audit: the body comes back from IO to the caller, which is
     * viewModelScope or a composable (Main). Rows, /full, /streams and /discover answers are
     * 10-200 KB of JSON: decoded on Default, not on the caller's thread.
     */
    private suspend fun <T> decode(de: DeserializationStrategy<T>, body: String): T =
        withContext(Dispatchers.Default) { json.decodeFromString(de, body) }

    suspend fun rowResult(kind: String, query: String = "", refresh: Boolean = false): CatalogTitles =
        catalogTitles("/api/rows/$kind${if (query.isNotEmpty()) "?$query" else ""}", refresh)

    suspend fun row(kind: String, query: String = ""): List<Title> = rowResult(kind, query).titles

    suspend fun searchResult(q: String, langs: List<String>, refresh: Boolean = false): CatalogTitles {
        val enc = URLEncoder.encode(q, "UTF-8")
        val l = if (langs.isNotEmpty()) "&langs=${langs.joinToString(",")}" else ""
        return catalogTitles("/api/search?q=$enc$l", refresh)
    }

    suspend fun search(q: String, langs: List<String>): List<Title> = searchResult(q, langs).titles

    private suspend fun catalogBody(path: String, refresh: Boolean = false): String {
        val body = if (refresh) hedged(catalogJsonClient,
            request(path).newBuilder().cacheControl(CacheControl.FORCE_NETWORK).build(), catalogHedgeMs) else get(path)
        val result = decode(CatalogTitles.serializer(), body)
        if (result.status == "error" || result.status == "degraded" && result.titles.isEmpty())
            throw IOException("Catalog unavailable")
        return body
    }

    private suspend fun catalogTitles(path: String, refresh: Boolean = false): CatalogTitles =
        decode(CatalogTitles.serializer(), catalogBody(path, refresh))

    /**
     * Every answer that carries a `logo` field notes it on the device (LogoBook), so the
     * next hero draws it at once. The short record (TMDB down) has no field: nothing noted.
     */
    suspend fun titleFull(type: String, id: Long): TitleFull =
        decodeFull(get("/api/title/$type/$id/full")).also { noteLogo(type, id, it) }

    /** /full decoded once, on Default, with [TitleFull.logoKnown] set from the answer's own keys. */
    private suspend fun decodeFull(body: String): TitleFull = withContext(Dispatchers.Default) {
        val el = json.parseToJsonElement(body)
        json.decodeFromJsonElement(TitleFull.serializer(), el)
            .copy(logoKnown = (el as? kotlinx.serialization.json.JsonObject)?.containsKey("logo") == true)
    }

    private fun noteLogo(type: String, id: Long, t: TitleFull) {
        if (t.logoKnown) LogoBook.shared?.note(type, id, t.logo)
    }

    /**
     * /full from the disk cache only, fresh or up to [FULL_MAX_STALE_S] past its max-age;
     * null when nothing is stored. No network: the details page shows it at once and
     * [titleFull] revalidates it in the background.
     */
    suspend fun titleFullCached(type: String, id: Long): TitleFull? = try {
        val req = request("/api/title/$type/$id/full").newBuilder().cacheControl(
            CacheControl.Builder().onlyIfCached().maxStale(FULL_MAX_STALE_S, TimeUnit.SECONDS).build()).build()
        decodeFull(call(catalogJsonClient, req)).also { noteLogo(type, id, it) }
    } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) { null }

    /** "More like this" and "Because you watched": /api/similar/:type/:id. */
    suspend fun similar(type: String, id: Long): List<Title> =
        catalogTitles("/api/similar/$type/$id").titles

    suspend fun person(id: Long): PersonResponse = getJson("/api/person/$id", PersonResponse.serializer())

    suspend fun season(id: Long, season: Int): List<Episode> =
        getJson("/api/season/$id/$season", SeasonResponse.serializer()).episodes

    /** Short-fused client for telemetry: the VM may be down, and a report must never hang. */
    private val reportClient: OkHttpClient by lazy {
        client.newBuilder().connectTimeout(3, TimeUnit.SECONDS).callTimeout(REPORT_TIMEOUT_S, TimeUnit.SECONDS).build()
    }

    /**
     * Queues a `play` event on disk and sends the queue to POST /api/events in the
     * background (docs/api/events.md). Never blocks, never throws: a failed send stays
     * queued for the next app start, network change or VM recovery.
     */
    fun reportPlayback(r: PlaybackReport) {
        if (r.provider.isBlank() || r.tmdbId <= 0) return
        queueEvent(DeviceEvents.play(r, DeviceEvents.newId(), System.currentTimeMillis()))
    }

    /** Queues any event built by [DeviceEvents] and starts a background flush. */
    fun queueEvent(e: kotlinx.serialization.json.JsonObject?) {
        if (e == null) return
        // Disk and JSON work on the sender's IO scope, never the caller's (main) thread.
        eventSender.enqueue(DeviceEvents.stamp(e, appVersion), "new event")
    }

    /**
     * POST /hybrid/pair on the VM (web/lib/backend.js pairSources, plus Step 2
     * `language`): [video]'s picture with [audio]'s [language] track, fused on
     * the server. No headers are sent: the server knows them from its own
     * resolve. Never throws (cancellation aside).
     */
    suspend fun pair(video: Source, audio: Source, language: String, tmdbId: Long, type: String): PairOutcome {
        if (vm?.allow() == false) return PairOutcome.Unreachable("vm paused")
        val body = pairBody(video, audio, language, tmdbId, type).toRequestBody("application/json".toMediaType())
        val req = Request.Builder().url("$vmBase/hybrid/pair").post(body)
            .cacheControl(CacheControl.Builder().noStore().noCache().build()).build()
        return try {
            val (code, text) = exchange(vmClient, req)
            when {
                // Only the network, a timeout or a 5xx is Unreachable; any 4xx is the server's answer.
                code >= 500 -> PairOutcome.Unreachable("HTTP $code")
                code in 400..499 -> PairOutcome.Refused(runCatching { json.parseToJsonElement(text).let { (it as? kotlinx.serialization.json.JsonObject)?.get("reason")?.let { r -> (r as? kotlinx.serialization.json.JsonPrimitive)?.content } } }.getOrNull() ?: "HTTP $code")
                code !in 200..299 -> PairOutcome.Unreachable("HTTP $code")
                else -> {
                    val d = json.decodeFromString(PairResponse.serializer(), text)
                    if (d.url.isNullOrBlank()) PairOutcome.Unreachable("no url") else PairOutcome.Ok(d.url, d.codecs, d.padded, d.delta)
                }
            }
        } catch (e: IOException) {
            PairOutcome.Unreachable("${e.javaClass.simpleName} ${e.message ?: ""}".trim())
        } catch (e: kotlinx.serialization.SerializationException) {
            PairOutcome.Unreachable("unreadable")
        } catch (e: IllegalArgumentException) {
            PairOutcome.Unreachable("unreadable")
        }
    }

    /**
     * Step 2 Task 6 duration gate: one playlist read with the row's own client
     * ([c] carries its headers and token). Null on any failure: the gate refuses.
     */
    suspend fun text(c: OkHttpClient, url: String): String? = try {
        exchange(c, Request.Builder().url(url).build()).takeIf { it.first in 200..299 }?.second
    } catch (e: IOException) {
        null
    } catch (e: IllegalArgumentException) {
        null
    }

    /** Status and body of any answer (a 409 carries its reason in the body). */
    private suspend fun exchange(c: OkHttpClient, req: Request): Pair<Int, String> {
        val call = c.newCall(req)
        return withContext(Dispatchers.IO) {
            suspendCancellableCoroutine { cont ->
                cont.invokeOnCancellation {
                // Cancellation handlers may run on the UI thread. Closing a TLS
                // socket can perform network I/O on Fire OS, just like pool eviction.
                Dispatchers.IO.dispatch(kotlin.coroutines.EmptyCoroutineContext, Runnable { call.cancel() })
            }
                call.enqueue(object : Callback {
                    override fun onFailure(call: Call, e: IOException) { cont.resumeWithException(e) }
                    override fun onResponse(call: Call, response: Response) {
                        response.use {
                            try { cont.resume(it.code to (it.body?.string() ?: "")) } catch (e: IOException) { cont.resumeWithException(e) }
                        }
                    }
                })
            }
        }
    }

    private fun streamsPath(type: String, id: Long, season: Int, episode: Int, refresh: Boolean, full: Boolean): String {
        val kind = if (type == "tv" || type == "series") "series" else "movie"
        val qs = buildList {
            if (season > 0) add("season=$season")
            if (episode > 0) add("episode=$episode")
            if (refresh) add("refresh=1")
            if (full) add("full=1")
        }.joinToString("&")
        return "/api/streams/$kind/$id${if (qs.isNotEmpty()) "?$qs" else ""}"
    }

    /**
     * A9: the one ?full=1 follow-up after a partial answer. The VM joins the
     * provider calls still running. Optional: null on any failure, never
     * throws an IOException, and never moves the breaker (the first call
     * already proved the VM up; a slow full answer is not a VM fault).
     */
    suspend fun streamsFull(type: String, id: Long, season: Int = 0, episode: Int = 0): StreamsResponse? {
        val key = com.chitram.app.resolve.StreamCache.key(type, id, season, episode)
        streamCache?.vm(key, full = true)?.let { android.util.Log.i("Chitram", "[cache] vm full $type/$id hit: ${it.streams.size} row(s), 0 requests"); return it }
        if (vm?.allow() == false) return null
        val path = streamsPath(type, id, season, episode, refresh = false, full = true)
        return try {
            val body = call(fullClient, noStore(vmBase + path))
            // Decode and the StreamCache write (it re-encodes every kept title) off the caller (Main).
            withContext(Dispatchers.Default) { json.decodeFromString(StreamsResponse.serializer(), body).also { streamCache?.putVm(key, full = true, it) } }
        } catch (e: IOException) {
            android.util.Log.i("Chitram", "[vm] full follow-up failed: ${e.javaClass.simpleName} ${e.message}")
            null
        } catch (e: kotlinx.serialization.SerializationException) {
            android.util.Log.i("Chitram", "[vm] full follow-up unreadable: ${e.message?.take(80)}")
            null
        }
    }

    /**
     * One VM /api/streams call per title in flight (2026-12-19): the details-page
     * prewarm and Play join the same call, so Play after a prewarm sends nothing.
     * The call runs in [sharedScope]: a caller that leaves does not cancel it, and
     * its answer still lands in the StreamCache. A refresh always asks on its own.
     */
    private val streamsShared = java.util.concurrent.ConcurrentHashMap<String, kotlinx.coroutines.Deferred<StreamsResponse>>()
    private val sharedScope = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.SupervisorJob() + Dispatchers.IO)

    suspend fun streams(type: String, id: Long, season: Int = 0, episode: Int = 0, refresh: Boolean = false): StreamsResponse {
        // Kept VM answer (30 min): no call. A refresh asks again; the kept answer is
        // replaced only by the new one (gap 10.5: a failed refresh keeps it).
        val key = com.chitram.app.resolve.StreamCache.key(type, id, season, episode)
        if (!refresh) streamCache?.vm(key, full = false)?.let { android.util.Log.i("Chitram", "[cache] vm $type/$id hit: ${it.streams.size} row(s), 0 requests"); return it }
        if (refresh) return streamsOnce(type, id, season, episode, refresh = true, key)
        val fresh = sharedScope.async(start = kotlinx.coroutines.CoroutineStart.LAZY) { streamsOnce(type, id, season, episode, refresh = false, key) }
        val d = streamsShared.putIfAbsent(key, fresh) ?: fresh.also { f -> f.invokeOnCompletion { streamsShared.remove(key, f) } }
        if (d !== fresh) { fresh.cancel(); android.util.Log.i("Chitram", "[vm] streams $type/$id joined the call in flight") }
        d.start()
        return d.await()
    }

    private suspend fun streamsOnce(type: String, id: Long, season: Int, episode: Int, refresh: Boolean, key: String): StreamsResponse {
        val path = streamsPath(type, id, season, episode, refresh, full = false)
        val h = vm
        if (h != null && !h.allow()) throw VmDown("VM paused for ${(h.openUntil - System.currentTimeMillis()) / 1000}s")
        if (h != null && h.halfOpen) {
            if (!vmAnswers()) {
                h.onFailure()
                throw VmDown("VM status probe failed")
            }
            // The VM answers again: events queued while it was down go now.
            flushEvents("vm back")
        }
        var retried = false
        while (true) {
            try {
                val body = hedged(vmClient, noStore(vmBase + path), streamsHedgeMs)
                h?.onSuccess()
                // A refresh runs on the caller (Main): decode and the StreamCache write go to Default.
                return withContext(Dispatchers.Default) {
                    json.decodeFromString(StreamsResponse.serializer(), body).also { if (refresh) streamCache?.evictVm(key); streamCache?.putVm(key, full = false, it) }
                }
            } catch (e: IOException) {
                // A 4xx is an answer: the VM is up.
                if (e is HttpException && e.code < 500) { h?.onSuccess(); throw e }
                // One retry, only for a reset connection, only while the breaker is closed.
                val reset = e !is HttpException && (e.message?.contains("reset", true) == true || e.message?.contains("unexpected end of stream", true) == true)
                if (reset && !retried && h?.halfOpen != true) { retried = true; continue }
                h?.onFailure()
                android.util.Log.i("Chitram", "[vm] streams failed: ${e.javaClass.simpleName} ${e.message}")
                throw e
            }
        }
    }

    /**
     * Fix C: an idempotent GET that has no response headers after [hedgeMs] is
     * sent again on a fresh connection (its own pool, inside the same overall
     * call timeout); the first success wins and the other call is cancelled.
     * Both failing throws the last error. Anything but a GET is sent once.
     */
    internal suspend fun hedged(c: OkHttpClient, req: Request, hedgeMs: Long): String {
        if (req.method != "GET" || hedgeMs <= 0) return call(c, req)
        return withContext(Dispatchers.IO) {
            val heads = kotlinx.coroutines.CompletableDeferred<Unit>()
            val first = async { runCatching { call(c, req) { heads.complete(Unit) } } }
            val answered = kotlinx.coroutines.withTimeoutOrNull(hedgeMs) {
                kotlinx.coroutines.selects.select<Unit> { heads.onAwait {}; first.onAwait {} }
            }
            if (answered != null) return@withContext first.await().getOrThrow()
            android.util.Log.i("Chitram", "[http] hedged ${req.url.encodedPath} after ${hedgeMs}ms")
            val fresh = c.newBuilder().connectionPool(okhttp3.ConnectionPool())
                .callTimeout((c.callTimeoutMillis - hedgeMs).coerceAtLeast(1_000), TimeUnit.MILLISECONDS).build()
            try {
            val second = async { runCatching { call(fresh, req) } }
                val (won, other, label) = kotlinx.coroutines.selects.select<Triple<Result<String>, kotlinx.coroutines.Deferred<Result<String>>, String>> {
                    first.onAwait { Triple(it, second, "first") }
                    second.onAwait { Triple(it, first, "hedge") }
                }
                if (won.isSuccess) {
                    other.cancel()
                        android.util.Log.i("Chitram", "[http] hedge: $label call answered first")
                    return@withContext won.getOrThrow()
                }
                val last = other.await()
                android.util.Log.i("Chitram", "[http] hedge: ${if (last.isSuccess) "${if (label == "first") "hedge" else "first"} call answered" else "both calls failed"}")
                last.getOrThrow()
        } finally {
            // Also release fresh idle connections if the page/request is cancelled.
            fresh.connectionPool.evictAll()
        }
        }
    }

    private val healthClient: OkHttpClient by lazy {
        client.newBuilder().connectTimeout(healthTimeoutMs, TimeUnit.MILLISECONDS)
            .callTimeout(healthTimeoutMs, TimeUnit.MILLISECONDS).build()
    }

    /**
     * LoadingModel SERVICE_DOWN probe: GET /api/health on the VM, capped at
     * [healthTimeoutMs]. Up only when the body has `ok` exactly `true`. Never throws
     * (cancellation aside) and never moves the VM breaker.
     */
    suspend fun health(): Boolean = try {
        val body = call(healthClient, noStore("$vmBase/api/health"))
        (json.parseToJsonElement(body).jsonObject["ok"] as? kotlinx.serialization.json.JsonPrimitive)
            ?.let { !it.isString && it.booleanOrNull == true } == true
    } catch (e: IOException) {
        false
    } catch (e: kotlinx.serialization.SerializationException) {
        false
    } catch (e: IllegalArgumentException) {
        false
    }

    /** Half-open probe: GET /api/status on the VM, 3s. */
    private suspend fun vmAnswers(): Boolean = try { call(statusClient, noStore("$vmBase/api/status")); true } catch (e: IOException) { false }

    private fun noStore(url: String): Request =
        Request.Builder().url(url).cacheControl(CacheControl.Builder().noStore().noCache().build()).build()

    // Last in the class: every property the sender uses is set by now. Events left by
    // an earlier run (offline, VM down, app killed) go at app start.
    init { flushEvents("app start") }
}

/**
 * Logs one line per slow call: host, path, total, DNS and connect time. A home
 * DNS that sinkholes a host shows up here as a long dns or connect split.
 */
internal class SlowCallLog : okhttp3.EventListener() {
    private var t0 = 0L
    private var dnsAt = 0L
    private var dnsMs = -1L
    private var connAt = 0L
    private var connMs = -1L
    private var headersMs = -1L
    private var bodyMs = -1L
    override fun callStart(call: okhttp3.Call) { t0 = System.nanoTime() }
    override fun responseHeadersEnd(call: okhttp3.Call, response: Response) { headersMs = (System.nanoTime() - t0) / 1_000_000 }
    override fun responseBodyEnd(call: okhttp3.Call, byteCount: Long) { bodyMs = (System.nanoTime() - t0) / 1_000_000 }
    override fun dnsStart(call: okhttp3.Call, domainName: String) { dnsAt = System.nanoTime() }
    override fun dnsEnd(call: okhttp3.Call, domainName: String, inetAddressList: List<java.net.InetAddress>) { dnsMs = (System.nanoTime() - dnsAt) / 1_000_000 }
    override fun connectStart(call: okhttp3.Call, inetSocketAddress: java.net.InetSocketAddress, proxy: java.net.Proxy) { connAt = System.nanoTime() }
    override fun connectEnd(call: okhttp3.Call, inetSocketAddress: java.net.InetSocketAddress, proxy: java.net.Proxy, protocol: okhttp3.Protocol?) { connMs = (System.nanoTime() - connAt) / 1_000_000 }
    override fun callEnd(call: okhttp3.Call) = done(call, "ok")
    override fun callFailed(call: okhttp3.Call, ioe: IOException) = done(call, "failed ${ioe.javaClass.simpleName}")
    private fun done(call: okhttp3.Call, how: String) {
        val ms = (System.nanoTime() - t0) / 1_000_000
        if (ms < Api.SLOW_CALL_MS) return
        val u = call.request().url
        // Video segments are long by nature: log them only when the network setup itself was slow.
        if (!u.encodedPath.startsWith("/api/") && how == "ok" && dnsMs < 1000 && connMs < 1000) return
        android.util.Log.i("Chitram", line(u.host + u.encodedPath.take(60), how, ms, dnsMs, connMs, headersMs, bodyMs))
    }

    companion object {
        /** Fix B: headers and body are end times since call start, -1 when not reached (headers-late vs body-stall). */
        internal fun line(target: String, how: String, ms: Long, dnsMs: Long, connMs: Long, headersMs: Long, bodyMs: Long) =
            "slow http: $target $how in ${ms}ms (dns ${dnsMs}ms, connect ${connMs}ms, headers ${headersMs}ms, body ${bodyMs}ms)"
    }
}

/** HTTP Age (the edge copy's age) plus the time it then sat in OkHttp's own cache. */
internal fun answerAgeMs(res: Response, now: Long = System.currentTimeMillis()): Long {
    val edge = (res.header("Age")?.trim()?.toLongOrNull() ?: 0L).coerceAtLeast(0) * 1_000
    val local = if (res.networkResponse == null && res.cacheResponse != null) (now - res.receivedResponseAtMillis).coerceAtLeast(0) else 0L
    return edge + local
}
