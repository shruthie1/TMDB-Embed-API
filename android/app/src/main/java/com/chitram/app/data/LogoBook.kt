package com.chitram.app.data

import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.Json

/**
 * Title logo per title, kept on the device (web twin: web/lib/logoBook.js).
 *
 * Rows carry no logo; only /full has it. Without a note the Home hero drew the
 * title text until /full answered, then swapped to the logo (user 2026-12-25:
 * "initially showing some English text and then moving to title icon"). Every
 * /full answer is noted here (Api.titleFull, Api.titleFullCached), so a title
 * seen before draws its logo, in a box of the right shape, in the first frame.
 *
 * Bounded: [MAX] titles, least recently used dropped first; about 70 bytes each,
 * so under 40 KB in its own prefs file. Thread-safe: /full answers arrive on IO.
 */
class LogoBook(
    private val kv: KeyValue,
    /** Where saves run: one background thread, in order. Tests pass a direct or recording executor. */
    private val writer: java.util.concurrent.Executor = defaultWriter,
    private val now: () -> Long = System::currentTimeMillis,
) {
    /** p: path, "" when the title has no logo. r: width / height, 0 until decoded. a: last use. */
    @Serializable
    data class Note(val p: String, val r: Float = 0f, val a: Long = 0L)

    private val map: LinkedHashMap<String, Note> by lazy { load() }

    private fun load(): LinkedHashMap<String, Note> {
        val raw = kv.get(KEY) ?: return LinkedHashMap()
        val decoded = runCatching { json.decodeFromString(serializer, raw) }.getOrNull() ?: return LinkedHashMap()
        return LinkedHashMap<String, Note>().apply { decoded.entries.sortedBy { it.value.a }.forEach { put(it.key, it.value) } }
    }

    /** A save is queued and not started yet: it will write the latest state, so no second one. */
    private var queued = false

    /**
     * The memory copy changes at once (callers hold the lock); the encode and the
     * prefs write run on [writer], off the caller's thread (often Main). One
     * queued save at a time, each writing the state as it is when it runs, so
     * writes stay ordered and a burst of notes costs one write.
     */
    private fun save() {
        if (queued) return
        queued = true
        writer.execute {
            val text = synchronized(this) { queued = false; json.encodeToString(serializer, map) }
            kv.put(KEY, text)
        }
    }

    /** null: never seen. Note.p empty: the title has no logo. */
    @Synchronized fun get(type: String, id: Long): Note? = map[key(type, id)]

    /** Note a /full answer; null or blank [logo] means the title has none. */
    @Synchronized fun note(type: String, id: Long, logo: String?) {
        val k = key(type, id)
        val path = logo?.takeIf { it.isNotBlank() } ?: ""
        val prev = map.remove(k)
        val t = now()
        map[k] = Note(path, if (prev?.p == path) prev.r else 0f, t)
        while (map.size > MAX) map.remove(map.keys.first())
        // Same logo, last use noted under a day ago: memory order only, no write.
        if (prev?.p == path && t - prev.a < TOUCH_MS) return
        save()
    }

    /** Note the decoded logo's shape. */
    @Synchronized fun noteRatio(path: String, ratio: Float) {
        if (!(ratio > 0f) || !ratio.isFinite()) return
        val r = Math.round(ratio * 1000f) / 1000f
        var changed = false
        for ((k, v) in map) if (v.p == path && v.r != r) { map[k] = v.copy(r = r); changed = true }
        if (changed) save()
    }

    /** Width / height of a logo decoded before, else null. */
    @Synchronized fun ratioOf(path: String?): Float? =
        if (path.isNullOrEmpty()) null else map.values.firstOrNull { it.p == path && it.r > 0f }?.r

    @Synchronized fun size(): Int = map.size

    /** A note older than [STALE_MS] is still drawn; the caller refreshes it from /full. */
    fun isStale(n: Note): Boolean = now() - n.a > STALE_MS

    companion object {
        const val PREFS_FILE = "logos"
        const val KEY = "logos.v1"
        const val MAX = 500
        const val STALE_MS = 7L * 24 * 60 * 60 * 1000
        /** A repeat answer with the same logo rewrites the store only when its last use is older than this. */
        const val TOUCH_MS = 24L * 60 * 60 * 1000
        private val defaultWriter: java.util.concurrent.Executor by lazy {
            java.util.concurrent.Executors.newSingleThreadExecutor { r -> Thread(r, "chitram-logo-book").apply { isDaemon = true } }
        }
        /** A never-seen title's logo box stays quiet this long before the text shows (web HOLD_MS). */
        const val HOLD_MS = 800L
        private val json = Json { ignoreUnknownKeys = true; encodeDefaults = false }
        private val serializer = MapSerializer(String.serializer(), Note.serializer())
        fun key(type: String, id: Long) = "$type/$id"

        /** Installed by App.onCreate; null in plain JUnit (nothing noted). */
        @Volatile var shared: LogoBook? = null
    }
}

/** What a hero title slot draws. */
enum class LogoView { LOGO, QUIET, TEXT }

/**
 * The hero title rule, web and APK alike (web components/TitleLogo.jsx):
 * a known logo draws the logo (nothing else while it decodes, the box keeps its
 * shape); a failed image, a title with no logo, or a slow first open after
 * [LogoBook.HOLD_MS] draws the text; a never-seen title whose record is still on
 * the way holds the box quietly, with the name kept for TalkBack.
 */
fun logoView(url: String?, pending: Boolean, failed: Boolean, loaded: Boolean, holdOver: Boolean): LogoView = when {
    failed -> LogoView.TEXT
    url != null -> if (loaded || !holdOver) LogoView.LOGO else LogoView.TEXT
    pending && !holdOver -> LogoView.QUIET
    else -> LogoView.TEXT
}
