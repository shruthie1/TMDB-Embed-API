package com.chitram.app.player

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BitmapRegionDecoder
import android.graphics.Rect
import android.os.Build
import android.util.LruCache
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import com.chitram.app.data.Thumbnails
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

/**
 * Seek-bar thumbnails (docs/api/thumbnails.md): a WebVTT track of
 * `url#xywh=x,y,w,h` tiles in one sprite. HubCloud O.M: 178 cues of 60 s, one
 * 2400x2412 JPEG of 10x18 tiles at 238x132. media3 1.5.1 has no thumbnail API
 * and the HLS master carries no image stream, so the app reads the VTT itself.
 */
object ThumbVtt {
    /** One tile: shown from [startMs]; [w]/[h] are 0 when the cue names a whole image with no xywh. */
    data class Cue(val startMs: Long, val endMs: Long, val url: String, val x: Int, val y: Int, val w: Int, val h: Int) {
        val hasTile: Boolean get() = w > 0 && h > 0
    }

    private const val MAX_CUES = 20_000
    private val TIME = Regex("""^(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{3})$""")
    private val XYWH = Regex("""^xywh=(\d+),(\d+),(\d+),(\d+)$""")

    private fun millis(text: String): Long? {
        val m = TIME.matchEntire(text.trim()) ?: return null
        val (h, min, s, ms) = m.destructured
        return (h.ifEmpty { "0" }.toLong() * 3600 + min.toLong() * 60 + s.toLong()) * 1000 + ms.toLong()
    }

    /** Cues in file order, each url absolute (against [baseUrl]) with no fragment. Not WebVTT: empty. */
    fun parse(text: String, baseUrl: String): List<Cue> {
        val lines = text.removePrefix("\uFEFF").split('\n').map { it.removeSuffix("\r") }
        if (lines.isEmpty() || !Regex("""^WEBVTT(?:[ \t].*)?$""").matches(lines[0])) return emptyList()
        val base = baseUrl.toHttpUrlOrNull() ?: return emptyList()
        val out = ArrayList<Cue>()
        var i = 1
        while (i < lines.size && out.size < MAX_CUES) {
            val line = lines[i]
            val arrow = line.indexOf("-->")
            if (arrow < 0) { i++; continue }
            val start = millis(line.substring(0, arrow))
            val end = millis(line.substring(arrow + 3).trim().split(Regex("\\s+")).firstOrNull().orEmpty())
            val payload = lines.getOrNull(i + 1)?.trim().orEmpty()
            if (start == null || end == null || payload.isEmpty()) { i++; continue }
            i += 2
            val abs = base.resolve(payload) ?: continue
            val tile = abs.fragment?.let { XYWH.matchEntire(it) }?.destructured
            val url = abs.newBuilder().fragment(null).build().toString()
            out += if (tile != null) Cue(start, end, url, tile.component1().toInt(), tile.component2().toInt(), tile.component3().toInt(), tile.component4().toInt())
                else Cue(start, end, url, 0, 0, 0, 0)
        }
        return out
    }

    /** The cue for [ms]: the last that started by then; null before the first. */
    fun cueAt(cues: List<Cue>, ms: Long): Cue? {
        if (cues.isEmpty() || ms < cues[0].startMs) return null
        var lo = 0; var hi = cues.size - 1
        while (lo < hi) {
            val mid = (lo + hi + 1) ushr 1
            if (cues[mid].startMs <= ms) lo = mid else hi = mid - 1
        }
        return cues[lo]
    }

    /**
     * Preview box (w, h) in dp at the tile's own aspect from xywh, never stretched.
     * Width: 140 on a phone, 240 on TV (the O.M tile is 238 px wide). Null without a tile.
     */
    fun previewDp(cue: Cue?, isTv: Boolean): Pair<Float, Float>? {
        if (cue == null || !cue.hasTile) return null
        val w = if (isTv) 240f else 140f
        return w to w * cue.h / cue.w
    }

    /**
     * Decode at half size on a low-RAM device (Fire TV Stick). A 238x132 tile is
     * then 119x66 RGB_565, about 16 KB; full size about 63 KB. The whole O.M
     * sprite as ARGB would be about 23 MB, so it is never decoded whole.
     */
    fun sampleSize(lowRam: Boolean) = if (lowRam) 2 else 1

    /** Memory for decoded tiles: about 60 full tiles on low RAM, 60 more elsewhere. */
    fun tileCacheBytes(lowRam: Boolean) = if (lowRam) 1 * 1024 * 1024 else 4 * 1024 * 1024
}

/**
 * Fetches a row's VTT and sprites DIRECT with the row's headers (not through
 * the VM: the app can send the Referer, a browser cannot). Only hosts the row
 * named are contacted. Sprites are kept on disk under a size bound; the host
 * answers with a one-year immutable cache, so one fetch per title.
 */
class ThumbnailFetch(client: OkHttpClient, private val dir: File, private val maxDiskBytes: Long) {
    private val http = client.newBuilder().followRedirects(false).followSslRedirects(false).build()

    /** Parsed cues, or empty on any failure (302 without Referer, oversize, timeout, not WebVTT). */
    suspend fun cues(t: Thumbnails): List<ThumbVtt.Cue> = withContext(Dispatchers.IO) {
        if (!allowed(t.vtt, t)) return@withContext emptyList()
        val body = read(t.vtt, t.headers, VTT_MAX_BYTES, VTT_TIMEOUT_MS) ?: return@withContext emptyList()
        ThumbVtt.parse(String(body, Charsets.UTF_8), t.vtt)
    }

    /** The sprite file, from disk when already fetched; null when refused or failed. */
    suspend fun sprite(url: String, t: Thumbnails): File? = withContext(Dispatchers.IO) {
        if (!allowed(url, t)) return@withContext null
        val file = File(dir, sha1(url) + ".img")
        if (file.length() > 0) { file.setLastModified(System.currentTimeMillis()); return@withContext file }
        val body = read(url, t.headers, SPRITE_MAX_BYTES, SPRITE_TIMEOUT_MS) ?: return@withContext null
        if (!isImage(body)) return@withContext null
        dir.mkdirs()
        val tmp = File(dir, file.name + ".part")
        tmp.writeBytes(body)
        if (!tmp.renameTo(file)) { tmp.delete(); return@withContext null }
        trim(keep = file)
        file
    }

    private suspend fun read(url: String, headers: Map<String, String>, max: Long, timeoutMs: Long): ByteArray? {
        val request = Request.Builder().url(url).apply { headers.forEach { (k, v) -> header(k, v) } }.build()
        val call = http.newCall(request).apply { timeout().timeout(timeoutMs, TimeUnit.MILLISECONDS) }
        val job = currentCoroutineContext()[Job]
        val hook = job?.invokeOnCompletion { call.cancel() }
        try {
            call.execute().use { r ->
                if (r.code != 200) return null
                val b = r.body ?: return null
                if (b.contentLength() > max) return null
                val source = b.source()
                if (source.request(max + 1)) return null
                return source.readByteArray()
            }
        } catch (e: IOException) {
            if (job?.isCancelled == true) throw CancellationException("thumbnails cancelled")
            return null
        } finally { hook?.dispose() }
    }

    private fun trim(keep: File) {
        val files = dir.listFiles { f -> f.isFile && f.name.endsWith(".img") }?.sortedBy { it.lastModified() } ?: return
        var total = files.sumOf { it.length() }
        for (f in files) {
            if (total <= maxDiskBytes) break
            if (f == keep) continue
            total -= f.length(); f.delete()
        }
    }

    companion object {
        /** O.M VTT 34313 B (0.64 s); sprite 1570180 B (17.26 s from the laptop). */
        const val VTT_MAX_BYTES = 1024L * 1024
        const val SPRITE_MAX_BYTES = 8L * 1024 * 1024
        const val VTT_TIMEOUT_MS = 10_000L
        const val SPRITE_TIMEOUT_MS = 30_000L

        /** Same rule as the server route: only the VTT's and the sprite's own hosts. */
        fun allowed(url: String, t: Thumbnails): Boolean {
            val u = url.toHttpUrlOrNull() ?: return false
            return listOfNotNull(t.vtt, t.sprite).mapNotNull { it.toHttpUrlOrNull() }
                .any { it.scheme == u.scheme && it.host == u.host && it.port == u.port }
        }

        fun isImage(b: ByteArray): Boolean =
            (b.size >= 3 && b[0] == 0xFF.toByte() && b[1] == 0xD8.toByte() && b[2] == 0xFF.toByte()) ||
            (b.size >= 8 && b[0] == 0x89.toByte() && b[1] == 'P'.code.toByte() && b[2] == 'N'.code.toByte() && b[3] == 'G'.code.toByte()) ||
            (b.size >= 12 && String(b, 0, 4, Charsets.ISO_8859_1) == "RIFF" && String(b, 8, 4, Charsets.ISO_8859_1) == "WEBP")

        private fun sha1(s: String) = MessageDigest.getInstance("SHA-1").digest(s.toByteArray()).joinToString("") { "%02x".format(it) }

        @Volatile private var shared: ThumbnailFetch? = null
        /** One per process: the app's direct client and a cache-dir folder (8 MB on low RAM, else 32 MB). */
        fun shared(context: Context): ThumbnailFetch = shared ?: synchronized(this) {
            shared ?: ThumbnailFetch(com.chitram.app.App.instance.api.client, File(context.cacheDir, "seek-thumbs"),
                if (lowRam(context)) 8L * 1024 * 1024 else 32L * 1024 * 1024).also { shared = it }
        }

        fun lowRam(context: Context): Boolean =
            (context.getSystemService(Context.ACTIVITY_SERVICE) as? android.app.ActivityManager)?.isLowRamDevice == true
    }
}

/**
 * One row's thumbnails on screen: cues after the first frame, then the sprite,
 * then tiles decoded one region at a time (BitmapRegionDecoder, RGB_565,
 * sampled on low RAM) into a small LRU. Never decodes the whole sprite.
 */
class ThumbnailTrack(private val fetch: ThumbnailFetch, val thumbs: Thumbnails, private val lowRam: Boolean, private val boxPx: Int = 0) {
    var cues by mutableStateOf<List<ThumbVtt.Cue>>(emptyList()); private set
    /** Bumped when a sprite lands, so the seek bar asks for its tile again. */
    var spritesReady by mutableIntStateOf(0); private set
    private val files = ConcurrentHashMap<String, File>()
    private val decoders = HashMap<String, BitmapRegionDecoder>()
    private val lock = Mutex()
    @Volatile private var released = false
    private val tiles = object : LruCache<String, Bitmap>(ThumbVtt.tileCacheBytes(lowRam)) {
        override fun sizeOf(key: String, value: Bitmap) = value.byteCount
    }

    /** Idempotent; a cancelled load resumes from disk. */
    suspend fun load() { loadCues(); loadSprites() }

    /** The VTT only (about 34 KB): enough to size the box and to check a borrowed track's length. */
    suspend fun loadCues() {
        if (cues.isEmpty()) cues = fetch.cues(thumbs)
    }

    suspend fun loadSprites() {
        for (url in cues.filter { it.hasTile }.map { it.url }.distinct().take(MAX_SPRITES)) {
            if (files.containsKey(url)) continue
            fetch.sprite(url, thumbs)?.let { files[url] = it; spritesReady++ }
        }
    }

    /** The first cue with a tile: the box takes its size before any tile decodes. */
    val firstTile: ThumbVtt.Cue? get() = cues.firstOrNull { it.hasTile }

    /** Decode the tiles beside [cue] in the scrub [direction], so the next step shows at once. */
    suspend fun prefetch(cue: ThumbVtt.Cue, direction: Int) {
        val list = cues
        val i = list.indexOf(cue)
        for (n in SeekPreviewRules.neighbours(list, i, direction)) tile(n)
    }

    /** The tile for [cue], or null while its sprite is not on disk (the bar then shows the time only). */
    suspend fun tile(cue: ThumbVtt.Cue): Bitmap? {
        if (!cue.hasTile || released) return null
        val key = "${cue.url}#${cue.x},${cue.y},${cue.w},${cue.h}"
        tiles.get(key)?.let { return it }
        val file = files[cue.url] ?: return null
        return withContext(Dispatchers.IO) {
            lock.withLock {
                val decoder = synchronized(decoders) {
                    if (released) null else decoders[cue.url] ?: runCatching { open(file) }.getOrNull()?.also { decoders[cue.url] = it }
                } ?: return@withLock null
                val rect = Rect(cue.x, cue.y, minOf(cue.x + cue.w, decoder.width), minOf(cue.y + cue.h, decoder.height))
                if (rect.width() <= 0 || rect.height() <= 0) return@withLock null
                val options = BitmapFactory.Options().apply {
                    inPreferredConfig = Bitmap.Config.RGB_565
                    // Sized to the preview box: no pixels the box cannot show.
                    inSampleSize = SeekPreviewRules.tileSample(cue.w, boxPx, lowRam)
                }
                runCatching { decoder.decodeRegion(rect, options) }.getOrNull()?.also { tiles.put(key, it) }
            }
        }
    }

    fun release() {
        released = true
        synchronized(decoders) { decoders.values.forEach { runCatching { it.recycle() } }; decoders.clear() }
        tiles.evictAll()
    }

    @Suppress("DEPRECATION")
    private fun open(file: File): BitmapRegionDecoder? =
        if (Build.VERSION.SDK_INT >= 31) BitmapRegionDecoder.newInstance(file.path) else BitmapRegionDecoder.newInstance(file.path, false)

    companion object { private const val MAX_SPRITES = 24 }
}

/**
 * The seek thumbnails for the playing row (ThumbBorrow): its own track, else a
 * borrowed track from another row of the same title and episode whose VTT fits
 * the film's length, else null (device frames or the time only). Nothing is
 * fetched until [framed] and the main player has room ([SeekPreviewRules.mainHasRoom]):
 * the sprite can take ~17 s and must never compete with the main stream. A
 * late row with thumbnails restarts the search; a chosen track is kept.
 */
@Composable
fun rememberSeekThumbs(
    own: Thumbnails?, rowKey: String?, playingKey: String?, rows: List<ThumbBorrow.Row>,
    framed: Boolean, durationMs: Long, boxPx: Int = 0, room: () -> Boolean,
): ThumbnailTrack? {
    val context = LocalContext.current.applicationContext
    var chosen by remember(rowKey, own) { mutableStateOf<ThumbnailTrack?>(null) }
    // VTTs already refused for this row (wrong length or no cues): never fetched twice.
    val refused = remember(rowKey, own) { HashSet<String>() }
    val candidates = ThumbBorrow.candidates(own, playingKey, rows)
    val lengthKnown = durationMs > 0
    DisposableEffect(chosen) { val c = chosen; onDispose { c?.release() } }
    LaunchedEffect(rowKey, own, candidates, framed, lengthKnown) {
        if (!framed) return@LaunchedEffect
        chosen?.let { it.loadSprites(); return@LaunchedEffect }
        val fetch = ThumbnailFetch.shared(context)
        val lowRam = ThumbnailFetch.lowRam(context)
        for (t in candidates) {
            if (t.vtt in refused) continue
            val mine = t == own
            if (!mine && !lengthKnown) return@LaunchedEffect // a borrowed VTT is checked against the length
            while (!room()) kotlinx.coroutines.delay(1_000)
            val track = ThumbnailTrack(fetch, t, lowRam, boxPx)
            var keep = false
            try {
                track.loadCues()
                if (mine || ThumbBorrow.accepts(track.cues, durationMs)) {
                    keep = true
                    chosen = track
                    track.loadSprites()
                    return@LaunchedEffect
                }
                refused += t.vtt
            } finally { if (!keep) track.release() }
        }
    }
    return chosen
}

/** The playing row's own track only (kept for callers without the row list). */
@Composable
fun rememberThumbnailTrack(thumbs: Thumbnails?, framed: Boolean): ThumbnailTrack? =
    rememberSeekThumbs(thumbs, thumbs?.vtt, null, emptyList(), framed, 0L) { true }
