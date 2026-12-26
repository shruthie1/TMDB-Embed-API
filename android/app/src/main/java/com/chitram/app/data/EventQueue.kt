package com.chitram.app.data

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException

/**
 * Device events waiting for the backend (docs/diagnostics/2026-12-19-apk-events-heal.md
 * item 3). A capped JSON list in a [KeyValue], so a failed send, an offline play or an
 * app kill keeps the event. Each event carries a unique `id` (dedupe) and `at` (ms).
 * Past [cap] the oldest go; older than [maxAgeMs] they go too.
 */
class EventQueue(
    private val kv: KeyValue,
    private val now: () -> Long = System::currentTimeMillis,
    private val cap: Int = CAP,
    private val maxAgeMs: Long = MAX_AGE_MS,
) {
    private val lock = Any()
    /** The parsed store: read from [kv] once, then kept in memory and written through (review-2 finding 2). */
    private var cache: List<JsonObject>? = null

    fun add(event: JsonObject) = synchronized(lock) {
        val id = idOf(event) ?: return@synchronized
        val list = load()
        if (list.any { idOf(it) == id }) return@synchronized
        save(list + event)
    }

    /** The oldest [n] events, still queued until [remove]. */
    fun peek(n: Int): List<JsonObject> = synchronized(lock) { load().take(n) }

    fun remove(ids: Set<String>) = synchronized(lock) {
        if (ids.isEmpty()) return@synchronized
        save(load().filter { idOf(it) !in ids })
    }

    fun size(): Int = synchronized(lock) { load().size }

    private fun fresh(list: List<JsonObject>): List<JsonObject> {
        val t = now()
        return list.filter { e -> val at = (e["at"])?.jsonPrimitive?.longOrNull ?: 0L; t - at <= maxAgeMs }.takeLast(cap)
    }

    private fun load(): List<JsonObject> {
        val list = cache ?: run {
            val raw = kv.get(KEY)
            if (raw == null) emptyList()
            else runCatching { Json.parseToJsonElement(raw).jsonArray.mapNotNull { it as? JsonObject } }.getOrDefault(emptyList())
        }.also { cache = it }
        return fresh(list)
    }

    private fun save(list: List<JsonObject>) {
        val kept = fresh(list)
        cache = kept
        kv.put(KEY, if (kept.isEmpty()) null else JsonArray(kept).toString())
    }

    companion object {
        const val KEY = "events.queue.v1"
        /** Own prefs file: every put rewrites it whole, so the shared `chitram` file stays small. */
        const val PREFS_FILE = "events"
        const val CAP = 200
        const val MAX_AGE_MS = 7 * 86_400_000L
        fun idOf(e: JsonObject): String? = e["id"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() }
    }
}

/**
 * Event bodies of docs/api/events.md v1. Privacy: no device id, no account, no full
 * stream url. A play carries the media identity (host + path of the upstream url).
 */
object DeviceEvents {
    const val MAX_HEARD = 8

    /** Random per event, never per install: 32 hex chars. */
    fun newId(): String = java.util.UUID.randomUUID().toString().replace("-", "")

    /** True when [want] is among the languages read from the tracks; null when none were read. */
    fun langOk(want: String?, heard: List<String>): Boolean? =
        if (want.isNullOrBlank() || heard.isEmpty()) null else heard.any { Ranking.sameLanguage(it, want) }

    /**
     * Server `mediaIdentityOf` (utils/store.js): a proxied url's inner `url`, then lower-case
     * host plus path, no scheme, query or fragment; a rotating `_123.m3u8` becomes `.m3u8`.
     */
    fun identity(url: String?, depth: Int = 0): String? {
        if (url.isNullOrBlank()) return null
        val abs = when {
            url.startsWith("http://", true) || url.startsWith("https://", true) -> url
            url.startsWith("/") -> "http://local.invalid$url"
            else -> return null
        }
        val u = runCatching { abs.toHttpUrlOrNull() }.getOrNull() ?: return null
        val inner = u.queryParameter("url")
        if (inner != null && depth < 2 && Regex("^https?://", RegexOption.IGNORE_CASE).containsMatchIn(inner)) return identity(inner, depth + 1)
        val host = if (u.host == "local.invalid") "" else u.host.lowercase()
        val path = u.encodedPath.replace(Regex("_(\\d+)(\\.m3u8)$", RegexOption.IGNORE_CASE), "$2")
        return (host + path).take(300).takeIf { host.isNotEmpty() }
    }

    fun play(r: PlaybackReport, id: String, at: Long): JsonObject = buildJsonObject {
        put("id", id); put("at", at); put("kind", "play")
        put("t", if (r.type == "tv" || r.type == "series") "tv" else "movie")
        put("tmdb", r.tmdbId); put("s", r.season); put("e", r.episode)
        put("provider", r.provider.trim().lowercase())
        identity(r.mediaUrl)?.let { put("identity", it) }
        put("ok", r.ok); put("reason", r.reason?.take(60))
        put("startupMs", r.startupMs); put("waitMs", r.waitMs)
        put("stalls", r.stallCount); put("stallMs", r.stallMs); put("recoveries", r.recoveryCount)
        r.connection?.let { put("connection", it.take(24)) }
        r.wantLang?.let { put("wantLang", it) }
        put("heardLangs", buildJsonArray { r.heardLangs.take(MAX_HEARD).forEach { add(it) } })
        put("langOk", r.langOk)
        r.resolvePath?.takeIf { it in RESOLVE_PATHS }?.let { put("resolvePath", it) }
        r.playId?.takeIf { PLAY_ID.matches(it) }?.let { put("playId", it) }
        // Sent only when Main froze (FreezeMeter): most plays add nothing.
        if (r.freezes > 0) {
            put("freezes", r.freezes); put("freezeMs", r.freezeMs)
            r.freezeAt?.let { put("freezeAt", it.take(40)) }
        }
    }

    /** Server lib/plays/counter.js PLAY_ID_RE. */
    val PLAY_ID = Regex("[A-Za-z0-9_-]{8,64}")

    /** `device`: the row came from the on-device resolver; `server`: from /api/streams. */
    val RESOLVE_PATHS = setOf("device", "server")

    /**
     * [e] with `appVersion` (the app that recorded it, BuildConfig.VERSION_NAME). An event
     * that already has one keeps it: a queued event can outlive an upgrade.
     */
    fun stamp(e: JsonObject, appVersion: String?): JsonObject {
        val v = appVersion?.trim()?.take(24)?.takeIf { it.isNotEmpty() } ?: return e
        if (e.containsKey("appVersion")) return e
        return JsonObject(e + ("appVersion" to JsonPrimitive(v)))
    }

    /** outcome: `ok`, `empty`, `error`, `skipped` or `timeout`. */
    fun provider(provider: String, outcome: String, ms: Long, rows: Int, note: String?, type: String?, tmdb: Long?, id: String, at: Long,
                 drops: com.chitram.app.resolve.DropBook.Account? = null,
                 /** Spec 3.2: where and why it failed (`step`, `code`, `cls`); older servers ignore it. */
                 fail: com.chitram.app.resolve.RepairTrigger.Fail? = null): JsonObject = buildJsonObject {
        put("id", id); put("at", at); put("kind", "provider")
        put("provider", provider.trim().lowercase()); put("outcome", outcome)
        put("ms", ms); put("rows", rows)
        note?.takeIf { it.isNotBlank() }?.let { put("note", it.take(80)) }
        type?.let { put("t", if (it == "tv" || it == "series") "tv" else "movie") }
        tmdb?.takeIf { it > 0 }?.let { put("tmdb", it) }
        // Selfheal F: what the upstream listed vs what the device kept (docs/api/events.md `drops`).
        drops?.let { put("drops", it.toJson()) }
        fail?.takeIf { outcome == "error" && it.step in FAIL_STEPS && it.cls in FAIL_CLASSES }?.let { f ->
            put("fail", buildJsonObject { put("step", f.step); put("code", f.code.coerceIn(0, 999)); put("cls", f.cls) })
        }
    }

    /** Spec 3.2 sets. `other` is the server's own class for an unknown note; never sent. */
    val FAIL_STEPS = setOf("watch", "session", "media", "encrypt", "master", "va_src", "player", "api", "generate")
    val FAIL_CLASSES = setOf("path", "blocked", "rate", "down", "empty", "drift", "offline", "clock")

    /** Spec 3.1/4.2: a path a repair may name (no query, no `..` or `//`, no long token-like segment). */
    private val REPAIR_PATH = Regex("^/[A-Za-z0-9._/{}-]{1,80}$")
    private val TOKENISH = Regex("[A-Za-z0-9+/=_-]{24,}")
    fun repairPathOk(v: String): Boolean = REPAIR_PATH.matches(v) && !v.contains("..") && !v.contains("//") &&
        v.split('/').none { TOKENISH.matches(it) }

    /**
     * A proven path repair (spec 3.1): `field: "paths"`, the repaired values and the values
     * they replaced, and the title whose play proved it. Null when the shape is not one the
     * server accepts (1 to 4 keys, same keys in `was`, every value a plain path, a title).
     */
    fun healPaths(provider: String, paths: Map<String, String>, was: Map<String, String>, proofTitle: Long, id: String, at: Long): JsonObject? {
        if (paths.isEmpty() || paths.size > 4 || paths.keys != was.keys || proofTitle <= 0) return null
        if (provider.trim().lowercase() == "netmirror") return null
        if (!(paths.values + was.values).all(::repairPathOk)) return null
        return buildJsonObject {
            put("id", id); put("at", at); put("kind", "heal")
            put("provider", provider.trim().lowercase()); put("field", "paths")
            put("paths", buildJsonObject { paths.toSortedMap().forEach { (k, v) -> put(k, v) } })
            put("was", buildJsonObject { was.toSortedMap().forEach { (k, v) -> put(k, v) } })
            put("proofTitle", proofTitle)
        }
    }

    /** A host heal hint: the https origin of [value], or null when it is not https. */
    fun heal(provider: String, value: String, proofTitle: Long?, id: String, at: Long): JsonObject? {
        val u = runCatching { value.toHttpUrlOrNull() }.getOrNull() ?: return null
        if (u.scheme != "https") return null
        val origin = "https://${u.host}" + if (u.port != 443) ":${u.port}" else ""
        return buildJsonObject {
            put("id", id); put("at", at); put("kind", "heal")
            put("provider", provider.trim().lowercase()); put("field", "host"); put("value", origin)
            proofTitle?.takeIf { it > 0 }?.let { put("proofTitle", it) }
        }
    }

    /** POST /api/playback-report body for a server without /api/events. Null for non-play events. */
    fun legacyBody(e: JsonObject, device: String?): String? {
        fun s(k: String) = (e[k] as? JsonPrimitive)?.takeIf { it.isString }?.content
        fun l(k: String) = (e[k] as? JsonPrimitive)?.longOrNull
        if (s("kind") != "play") return null
        val ok = (e["ok"] as? JsonPrimitive)?.booleanOrNull ?: return null
        // The old server stores any non-null langOk as viewer evidence, and langOk:false
        // clears that track's language for every viewer (review-2 finding 1). Only a
        // confirmation is sent; anything else carries no language at all.
        val confirmed = (e["langOk"] as? JsonPrimitive)?.booleanOrNull == true
        return buildJsonObject {
            put("tmdbId", l("tmdb")); put("type", s("t")); put("season", l("s")); put("episode", l("e"))
            put("provider", s("provider")); put("mediaIdentity", s("identity"))
            put("playedOk", ok); put("ok", ok); put("reason", s("reason"))
            put("startupMs", l("startupMs")); put("waitMs", l("waitMs"))
            put("stallCount", l("stalls")); put("stallMs", l("stallMs")); put("recoveryCount", l("recoveries"))
            put("audioLang", if (confirmed) s("wantLang") else null)
            put("langOk", if (confirmed) true else null)
            put("device", device); put("connection", s("connection"))
            // The same playback session id as the event, so the legacy route counts one play too.
            s("playId")?.let { put("playId", it) }
            // Main-thread freezes (FreezeMeter): the legacy route logs them too.
            l("freezes")?.let { put("freezes", it); put("freezeMs", l("freezeMs")); put("freezeAt", s("freezeAt")) }
        }.toString()
    }
}

/**
 * Sends the [EventQueue] to POST /api/events in batches (at most [MAX_EVENTS] events
 * and [MAX_BYTES] bytes), as docs/api/events.md says: 2xx or any 4xx but 429 drops the batch,
 * 413 splits it, 429 waits Retry-After, 5xx and network keep it. A 404 is an old
 * server: play events go to /api/playback-report one by one, the rest are dropped.
 */
class EventSender(
    private val client: OkHttpClient,
    private val eventsUrl: String,
    private val legacyUrl: String,
    private val queue: EventQueue,
    private val app: String?,
    private val dev: String?,
    private val cfgRev: () -> String?,
    private val onCfgRev: (String) -> Unit,
    private val allow: () -> Boolean = { true },
    private val now: () -> Long = System::currentTimeMillis,
) {
    private val mutex = Mutex()
    @Volatile private var retryAt = 0L
    @Volatile private var legacyUntil = 0L
    @Volatile private var askedRev: Pair<String, Long>? = null
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    /**
     * Never blocks, never throws: a flush in the background when anything is queued.
     * The queue is read on [scope] (IO), never on the caller's thread (review-2 finding 2).
     */
    fun flushAsync(why: String) {
        scope.launch {
            if (queue.size() == 0) return@launch
            runCatching { flush() }.onFailure { android.util.Log.i("Chitram", "[events] flush ($why) failed: ${it.javaClass.simpleName}") }
        }
    }

    /** Queues [event] and flushes, both on [scope] (IO). Never blocks, never throws. */
    fun enqueue(event: JsonObject, why: String) {
        scope.launch {
            try { queue.add(event) } catch (x: Exception) {
                android.util.Log.i("Chitram", "[events] not queued: ${x.javaClass.simpleName}"); return@launch
            }
            runCatching { flush() }.onFailure { android.util.Log.i("Chitram", "[events] flush ($why) failed: ${it.javaClass.simpleName}") }
        }
    }

    suspend fun flush() = withContext(Dispatchers.IO) {
        if (!mutex.tryLock()) return@withContext
        try { drain() } finally { mutex.unlock() }
    }

    private fun drain() {
        var limit = MAX_EVENTS
        while (true) {
            if (!allow() || now() < retryAt) return
            val batch = fit(queue.peek(limit)) ?: continue
            if (batch.isEmpty()) return
            val ids = batch.mapNotNull { EventQueue.idOf(it) }.toSet()
            if (now() < legacyUntil) { if (!legacy(batch)) return; continue }
            val (code, body, retryAfter) = post(eventsUrl, envelope(batch)) ?: return
            when {
                code in 200..299 -> {
                    queue.remove(ids)
                    android.util.Log.i("Chitram", "[events] sent ${batch.size}, queue ${queue.size()}")
                    serverRev(body)?.let { rev -> if (rev != cfgRev()) askRefresh(rev) }
                }
                code == 404 -> {
                    legacyUntil = now() + LEGACY_MS
                    android.util.Log.i("Chitram", "[events] /api/events 404: old server, using /api/playback-report")
                    if (!legacy(batch)) return
                }
                code == 413 -> if (batch.size == 1) queue.remove(ids) else limit = (batch.size / 2).coerceAtLeast(1)
                code == 429 -> { retryAt = now() + (retryAfter ?: 60L).coerceIn(1, 3600) * 1000; return }
                // 400 and every other 4xx but 429 (401, 403, 405, 410...): resending the same
                // batch gets the same answer, so it goes (review-2 finding 5).
                code in 400..499 -> { queue.remove(ids); android.util.Log.i("Chitram", "[events] batch of ${batch.size} refused ($code), dropped") }
                else -> { android.util.Log.i("Chitram", "[events] HTTP $code, ${queue.size()} kept"); return }
            }
        }
    }

    /** The batch cut to [MAX_BYTES]; null after dropping one event that alone is too large. */
    private fun fit(list: List<JsonObject>): List<JsonObject>? {
        var b = list
        while (b.size > 1 && envelope(b).toByteArray().size > MAX_BYTES) b = b.dropLast(1)
        if (b.size == 1 && envelope(b).toByteArray().size > MAX_BYTES) { queue.remove(setOfNotNull(EventQueue.idOf(b[0]))); return null }
        return b
    }

    fun envelope(batch: List<JsonObject>): String = buildJsonObject {
        put("v", 1)
        app?.let { put("app", it.take(24)) }
        dev?.let { put("dev", it) }
        cfgRev()?.let { put("cfgRev", it) }
        // This clock at send: a TV clock can be wrong, and the server corrects `at` by the offset.
        put("sentAt", now())
        put("events", JsonArray(batch))
    }.toString()

    /** Old server: each play event alone; false when a send failed (the rest stay queued). */
    private fun legacy(batch: List<JsonObject>): Boolean {
        for (e in batch) {
            val id = setOfNotNull(EventQueue.idOf(e))
            val body = DeviceEvents.legacyBody(e, dev)
            if (body == null) { queue.remove(id); continue }
            val (code, _, retryAfter) = post(legacyUrl, body) ?: return false
            when {
                code == 429 -> { retryAt = now() + (retryAfter ?: 60L).coerceIn(1, 3600) * 1000; return false }
                code >= 500 -> return false
                else -> queue.remove(id)
            }
        }
        return true
    }

    private fun askRefresh(rev: String) {
        val last = askedRev
        if (last != null && last.first == rev && now() - last.second < REFRESH_GAP_MS) return
        askedRev = rev to now()
        android.util.Log.i("Chitram", "[events] server config $rev differs from ${cfgRev() ?: "none"}: refreshing resolve-config")
        runCatching { onCfgRev(rev) }
    }

    private fun serverRev(body: String): String? = runCatching {
        (Json.parseToJsonElement(body).jsonObject["cfgRev"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it.isNotBlank() }
    }.getOrNull()

    private fun post(url: String, json: String): Triple<Int, String, Long?>? = try {
        val req = Request.Builder().url(url).post(json.toRequestBody("application/json".toMediaType())).build()
        client.newCall(req).execute().use { r -> Triple(r.code, r.body?.string().orEmpty(), r.header("Retry-After")?.trim()?.toLongOrNull()) }
    } catch (e: IOException) {
        android.util.Log.i("Chitram", "[events] not sent: ${e.javaClass.simpleName}, ${queue.size()} kept")
        null
    }

    companion object {
        const val MAX_EVENTS = 50
        const val MAX_BYTES = 32_768
        /** After a 404, old-server mode this long before /api/events is asked again. */
        const val LEGACY_MS = 30 * 60_000L
        /** The same newer revision asks for a config refresh at most this often. */
        const val REFRESH_GAP_MS = 60_000L
    }
}
