package com.chitram.app.data

import android.content.Context
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.Json

/** Tiny key-value seam so the stores run in plain JUnit. */
interface KeyValue {
    fun get(key: String): String?
    fun put(key: String, value: String?)
}

class PrefsKeyValue(context: Context, name: String = "chitram") : KeyValue {
    private val sp = context.getSharedPreferences(name, Context.MODE_PRIVATE)
    override fun get(key: String): String? = sp.getString(key, null)
    override fun put(key: String, value: String?) {
        sp.edit().apply { if (value == null) remove(key) else putString(key, value) }.apply()
    }
}

class MemoryKeyValue : KeyValue {
    val map = HashMap<String, String>()
    override fun get(key: String) = map[key]
    override fun put(key: String, value: String?) { if (value == null) map.remove(key) else map[key] = value }
}

private val storeJson = Json { ignoreUnknownKeys = true; encodeDefaults = true }

/**
 * The last stored string and its decoded value. A KeyValue hands back the same string
 * until a write (SharedPreferences keeps it in memory), so a read after no change costs
 * a compare, not a decode. Callers copy the value before changing it.
 */
internal class Decoded<T>(private val decode: (String) -> T) {
    @Volatile private var last: Pair<String, T>? = null
    @Volatile var decodes = 0
        private set
    fun of(raw: String): T {
        last?.let { (r, v) -> if (r === raw || r == raw) return v }
        decodes++
        return decode(raw).also { last = raw to it }
    }
}

/** Port of web/lib/prefs.js. */
class LanguagePrefs(private val kv: KeyValue) {
    data class Lang(val code: String, val label: String)

    companion object {
        const val KEY = "prefs:v1"
        val LANGS = listOf(
            Lang("te", "Telugu"), Lang("ta", "Tamil"), Lang("hi", "Hindi"),
            Lang("ml", "Malayalam"), Lang("kn", "Kannada"),
            // 2026-12-25: English, last (web PREF_LANGS). The server gives it at most
            // one row slot in six, never a Telugu slot.
            Lang("en", "English"),
        )
        /** The list before English: a saved list of exactly these meant "all". */
        val OLD_ALL = listOf("te", "ta", "hi", "ml", "kn")
        /** Set once the stored list is past the English step (web prefs `v: 2`). */
        const val VERSION_KEY = "prefs:v2"
        private val CODES = LANGS.map { it.code }.toSet()
        fun label(code: String) = LANGS.firstOrNull { it.code == code }?.label ?: code

        /** Keep known codes, in the given order, without repeats. */
        fun clean(list: List<String>): List<String> {
            val out = ArrayList<String>()
            for (c in list) {
                val code = c.trim().lowercase()
                if (code in CODES && code !in out) out += code
            }
            return out
        }
    }

    /** True once a choice is saved (seeded on first run, or a Languages save). */
    fun hasPrefs(): Boolean = kv.get(KEY) != null

    /**
     * Owner: no first-run language popup. A new install saves every supported
     * language, Telugu first, so Telugu-first ranking is unchanged. The viewer
     * changes them only from the Languages tab. Saved prefs are left alone.
     */
    fun seedDefault() { if (!hasPrefs()) save(LANGS.map { it.code }) }

    /**
     * The chosen codes. Empty = skipped. A list saved before English that holds
     * exactly the old five means "all": it gains English, written back once, so a
     * later choice without English stays (web upgradeLangs).
     */
    fun langs(): List<String> {
        val stored = kv.get(KEY)?.split(',')?.let { clean(it) } ?: return emptyList()
        if (kv.get(VERSION_KEY) != null) return stored
        val upgraded = if (stored.size == OLD_ALL.size && stored.containsAll(OLD_ALL)) stored + "en" else stored
        save(upgraded)
        return upgraded
    }

    fun save(langs: List<String>) {
        kv.put(KEY, clean(langs).joinToString(","))
        kv.put(VERSION_KEY, "1")
    }

    /**
     * Languages screen save: the chosen set in the supported order (te, ta, hi,
     * ml, kn, en), not tap order. Re-adding Telugu keeps it first in Home rows.
     */
    fun saveChosen(langs: Collection<String>) {
        val picked = clean(langs.toList()).toSet()
        save(LANGS.map { it.code }.filter { it in picked })
    }

    /** The languages rows and search use: the choice, or all of them. */
    fun effective(): List<String> = langs().ifEmpty { LANGS.map { it.code } }

    /**
     * The audio language the source ranking prefers. Telugu is the standing
     * requirement (web PREFERRED_LANGUAGE default), so it wins unless the viewer
     * chose languages that exclude it; then their first choice.
     */
    fun preferredAudio(): String {
        val l = langs()
        if (l.isEmpty() || "te" in l) return "Telugu"
        // English leads only when it is the one choice (web audioLanguageOrder).
        return label(l.firstOrNull { it != "en" } ?: l.first())
    }

    fun query(): String = "langs=" + effective().joinToString(",")
}

@Serializable
data class Progress(
    val mediaType: String,
    val tmdbId: Long,
    val season: Int = 0,
    val episode: Int = 0,
    val positionMs: Long,
    val durationMs: Long,
    val finished: Boolean = false,
    val title: String = "",
    val poster: String? = null,
    val backdrop: String? = null,
    val epTitle: String? = null,
    val updatedAt: Long = 0,
    /** Show or film overview, for the TV hero on Continue watching. */
    val overview: String? = null,
) {
    val pct: Float get() = if (durationMs > 0) (positionMs.toFloat() / durationMs).coerceIn(0f, 1f) else 0f
}

/** Port of web/lib/progress.js (resume + continue watching). */
class ProgressStore(private val kv: KeyValue, private val now: () -> Long = System::currentTimeMillis) {
    private val ser = MapSerializer(String.serializer(), Progress.serializer())
    private val KEY = "progress:v1"
    private fun id(t: String, id: Long, s: Int, e: Int) = "$t:$id:$s:$e"

    // 2026-12-20: decoded once per stored value, not per read. A details page asks once per
    // episode card and Home once per row; each read decoded up to 200 entries on Main.
    private val memo = Decoded { raw -> runCatching { storeJson.decodeFromString(ser, raw) }.getOrNull() }
    internal val decodes get() = memo.decodes
    private fun read(): MutableMap<String, Progress> =
        kv.get(KEY)?.let { memo.of(it)?.toMutableMap() } ?: mutableMapOf()

    private fun write(m: Map<String, Progress>) {
        // Bound the store: keep the 200 most recent entries.
        val trimmed = if (m.size > 200) m.entries.sortedByDescending { it.value.updatedAt }.take(200).associate { it.toPair() } else m
        kv.put(KEY, storeJson.encodeToString(ser, trimmed))
    }

    fun save(p: Progress) {
        if (p.durationMs <= 0 || p.positionMs < 0) return
        val finished = p.positionMs >= minOf(p.durationMs - 30_000, (p.durationMs * 0.95).toLong())
        val all = read()
        all[id(p.mediaType, p.tmdbId, p.season, p.episode)] = p.copy(finished = finished, updatedAt = now())
        write(all)
    }

    fun get(mediaType: String, tmdbId: Long, season: Int = 0, episode: Int = 0): Progress? =
        read()[id(mediaType, tmdbId, season, episode)]

    /** Position to resume from, or 0 when unwatched or finished. */
    fun resumeMs(mediaType: String, tmdbId: Long, season: Int = 0, episode: Int = 0): Long {
        val p = get(mediaType, tmdbId, season, episode) ?: return 0
        return if (p.finished) 0 else p.positionMs
    }

    fun showProgress(tmdbId: Long): List<Progress> =
        read().values.filter { it.mediaType == "tv" && it.tmdbId == tmdbId }.sortedByDescending { it.updatedAt }

    /**
     * What to play next for a show: the last episode if unfinished, else the
     * following one (crossing into the next season when counts are known).
     * null when nothing watched or the series ended.
     */
    fun nextUp(tmdbId: Long, seasons: List<SeasonInfo>? = null): Progress? {
        val last = showProgress(tmdbId).firstOrNull() ?: return null
        if (!last.finished) return last
        var season = last.season
        var episode = last.episode + 1
        if (!seasons.isNullOrEmpty()) {
            val count = seasons.firstOrNull { it.number == last.season }?.episodes ?: 0
            if (count > 0 && episode > count) {
                val next = seasons.firstOrNull { it.number == last.season + 1 } ?: return null
                season = next.number
                episode = 1
            }
        }
        return last.copy(season = season, episode = episode, positionMs = 0, durationMs = 0, finished = false, epTitle = null)
    }

    fun continueWatching(limit: Int = 12): List<Progress> {
        val all = read().values
        val movies = all.filter { it.mediaType != "tv" && !it.finished && it.positionMs > 0 }
        val shows = all.filter { it.mediaType == "tv" }.groupBy { it.tmdbId }
            .mapNotNull { (id, list) ->
                val updated = list.maxOf { it.updatedAt }
                nextUp(id)?.copy(updatedAt = updated)
            }
        return (movies + shows).sortedByDescending { it.updatedAt }.take(limit)
    }

    /**
     * "Because you watched" seeds (web getSeeds): titles watched 25% or more,
     * or finished, newest first, one entry per title.
     */
    fun seeds(limit: Int = 3): List<Progress> = read().values
        .filter { it.finished || it.pct >= 0.25f }
        .groupBy { "${it.mediaType}:${it.tmdbId}" }
        .map { (_, l) -> l.maxBy { it.updatedAt } }
        .sortedByDescending { it.updatedAt }
        .take(limit)

    fun remove(mediaType: String, tmdbId: Long) {
        val all = read()
        all.entries.removeAll { it.value.mediaType == mediaType && it.value.tmdbId == tmdbId }
        write(all)
    }
}

/** Port of web/lib/list.js (My List). */
class MyListStore(private val kv: KeyValue, private val now: () -> Long = System::currentTimeMillis) {
    @Serializable
    data class Entry(val title: Title, val addedAt: Long)

    private val ser = MapSerializer(String.serializer(), Entry.serializer())
    private val KEY = "list:v1"
    private val memo = Decoded { raw -> runCatching { storeJson.decodeFromString(ser, raw) }.getOrNull() }
    internal val decodes get() = memo.decodes
    private fun read(): MutableMap<String, Entry> =
        kv.get(KEY)?.let { memo.of(it)?.toMutableMap() } ?: mutableMapOf()

    fun contains(t: Title) = read().containsKey(t.key)

    /** Returns true when the title is now in the list. */
    fun toggle(t: Title): Boolean {
        val all = read()
        val added = if (all.remove(t.key) != null) false else { all[t.key] = Entry(t, now()); true }
        kv.put(KEY, storeJson.encodeToString(ser, all))
        return added
    }

    fun all(limit: Int = 60): List<Title> = read().values.sortedByDescending { it.addedAt }.take(limit).map { it.title }
}

/** Last provider that played each title: a preference, never a filter. */
/**
 * The provider that last played a title (owner 2026-11-22: every title remembers
 * the provider it last played on, and the next Play starts there). Kept per
 * title: a film by id, an episode by id + season + episode, with a per-series
 * entry so a new episode falls back to the show's last provider. Written only
 * after the row reached its first frame and played [PLAYED_MS]. At most
 * [MAX_ENTRIES] entries in one kv value; the oldest go first.
 * `manual`: the viewer picked it in the Server menu or Details, so a resume
 * keeps it even in another language (A8). Values written by builds before
 * 1.2.49 (`lastProvider:<type>:<id>`, "provider" or "provider|manual") are
 * still read when no new entry exists.
 */
class LastProviderStore(private val kv: KeyValue, private val now: () -> Long = System::currentTimeMillis) {
    data class Pin(val provider: String, val manual: Boolean)

    @Serializable
    private data class Entry(val k: String, val p: String, val m: Boolean = false, val at: Long = 0)

    private val lock = Any()
    private var entries: MutableList<Entry>? = null

    /** The episode's own entry, else the show's, else a value from an older build. */
    fun get(type: String, id: Long, season: Int = 0, episode: Int = 0): Pin? = synchronized(lock) {
        val list = load()
        val keys = keys(type, id, season, episode)
        keys.firstNotNullOfOrNull { k -> list.lastOrNull { it.k == k } }?.let { return Pin(it.p, it.m) }
        val v = kv.get("lastProvider:$type:$id")?.takeIf { it.isNotEmpty() } ?: return null
        return if (v.endsWith(MANUAL)) Pin(v.removeSuffix(MANUAL), true) else Pin(v, false)
    }

    fun put(type: String, id: Long, provider: String, manual: Boolean = false, season: Int = 0, episode: Int = 0) = synchronized(lock) {
        val list = load()
        val at = now()
        for (k in keys(type, id, season, episode).reversed()) {
            list.removeAll { it.k == k }
            list += Entry(k, provider, manual, at)
        }
        while (list.size > MAX_ENTRIES) list.removeAt(0)
        kv.put(KV_KEY, json.encodeToString(ListSerializer(Entry.serializer()), list))
    }

    /** Titles remembered (tests). */
    internal fun size(): Int = synchronized(lock) { load().size }

    private fun load(): MutableList<Entry> = entries ?: (kv.get(KV_KEY)?.let {
        runCatching { json.decodeFromString(ListSerializer(Entry.serializer()), it) }.getOrNull()
    }.orEmpty().toMutableList().also { entries = it })

    /** Most specific first: the episode, then the show. A film has one key. */
    private fun keys(type: String, id: Long, season: Int, episode: Int): List<String> {
        val tv = type == "tv" || type == "series"
        return if (!tv) listOf("movie:$id") else if (season > 0 || episode > 0) listOf("tv:$id:$season:$episode", "tv:$id") else listOf("tv:$id")
    }

    companion object {
        private const val MANUAL = "|manual"
        const val KV_KEY = "lastProvider.v2"
        /** Owner: at least 200 titles. */
        const val MAX_ENTRIES = 400
        /** A row counts as "played" after this much playback past its first frame. */
        const val PLAYED_MS = 10_000L
        private val json = Json { ignoreUnknownKeys = true }
    }
}

/**
 * How the picture fills the screen (web Player.jsx fit: contain / cover / fill).
 * [resizeMode] is the media3 AspectRatioFrameLayout RESIZE_MODE_* this mirrors;
 * the player draws on a bare SurfaceView, so PlayerScreen sizes it itself.
 */
enum class VideoFit(val label: String, val resizeMode: Int) {
    Fit("Fit", 0),               // RESIZE_MODE_FIT: whole picture, bars where the shapes differ
    Fill("Fill", 4),             // RESIZE_MODE_ZOOM: fill the screen, crop the overflow
    FitWidth("Fit width", 1),    // default: RESIZE_MODE_FIXED_WIDTH, full width of the real picture, crop top and bottom
    Stretch("Stretch", 3);       // RESIZE_MODE_FILL: fill the screen, distort

    /** Phone bar button cycle: Fit width (default), Fit, Fill, Stretch, round. */
    fun next(): VideoFit = when (this) { FitWidth -> Fit; Fit -> Fill; Fill -> Stretch; Stretch -> FitWidth }

    companion object {
        /** "Auto" was the default before 1.2.107 (saved values, menu keys): it is Fit width now. */
        fun parse(s: String?): VideoFit? = when (s) {
            "Auto" -> FitWidth
            else -> entries.firstOrNull { it.name == s }
        }
    }
}

/** Player choices kept across sessions. */
class PlayerPrefs(private val kv: KeyValue) {
    companion object { const val FIT = "player:fit"; const val TV_FIT = "player:fitTv"; const val SUBS = "player:subs" }
    /** The viewer's last phone choice, or null before they pick one. */
    var fit: VideoFit?
        get() = VideoFit.parse(kv.get(FIT))
        set(v) = kv.put(FIT, v?.name)

    /** The viewer's last TV choice (own key, so an old stored Fill does not hold the TV on a crop). */
    var tvFit: VideoFit?
        get() = VideoFit.parse(kv.get(TV_FIT))
        set(v) = kv.put(TV_FIT, v?.name)

    /**
     * Every film starts in Fit width on the REAL picture, baked bars removed
     * (player/AutoFit.kt, same as web), on every screen: no side bars, top and
     * bottom cut where the screen is wider than the film (owner, 2026-12-25:
     * the old 10% crop limit left side bars on phones). A stored choice is NOT read: a crop
     * picked for one film or one screen stuck to every later film (a phone Fill
     * choice cut every 16:9 film). A hand choice holds for the film being
     * watched only (PlayerScreen state). [fit]/[tvFit] stay readable so an old
     * value does no harm, but nothing writes them any more.
     */
    @Suppress("UNUSED_PARAMETER")
    fun fitFor(isTv: Boolean): VideoFit = VideoFit.FitWidth

    /** Subtitles on/off, client-wide, from the last explicit pick; null = never chosen (SubsPolicy). */
    var subsOn: Boolean?
        get() = when (kv.get(SUBS)) { "on" -> true; "off" -> false; else -> null }
        set(v) = kv.put(SUBS, v?.let { if (it) "on" else "off" })
}
