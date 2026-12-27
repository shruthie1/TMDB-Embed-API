package com.chitram.app.player

import com.chitram.app.data.Source
import com.chitram.app.data.Thumbnails
import java.nio.ByteBuffer
import kotlin.math.abs
import kotlin.math.roundToInt

/**
 * Seek preview rules shared with web (`web/lib/player/frameGrab.js`): which
 * picture the preview shows, when the device may make one, and how much it keeps.
 * Order: the row's own thumbnails, thumbnails borrowed from another row of the
 * same title ([ThumbBorrow]), frames made on the device, the time only. A frame
 * made on the device replaces a sprite tile once it lands (precise beats 60 s tiles).
 * Main playback always wins: nothing here runs before the first frame, while the
 * main buffer is short, or through the VM proxy.
 */
object SeekPreviewRules {
    /** A device-made frame stands for this many seconds, or one segment when longer. */
    const val PREVIEW_BUCKET_S = 10
    /** Drag: ask for a frame only after the finger rests this long. */
    const val PREVIEW_REST_MS = 120L
    /** No preview shown (drag or TV scrub ended, bar hidden) for this long: the second decoder is released. */
    const val PREVIEW_IDLE_RELEASE_MS = 3_000L
    /** No frame is made while the main player has less than this buffered ahead. */
    const val PREVIEW_MIN_AHEAD_S = 10
    /** Frames kept per row. */
    const val PREVIEW_CACHE = 120

    /** Frame width in px: 160x90 for 16:9; 128 on a low-RAM device (RGB_565, about 18 KB each). */
    fun frameWidthPx(lowRam: Boolean) = if (lowRam) 128 else 160

    /** Bucket length: [PREVIEW_BUCKET_S] or one segment, whichever is longer (CastleTV segments 3.07 s). */
    fun bucketMs(segmentMs: Long): Long = maxOf(PREVIEW_BUCKET_S * 1000L, segmentMs)

    /** The bucket [ms] falls in, named by its start. */
    fun bucketStart(ms: Long, bucketMs: Long): Long {
        val b = bucketMs.coerceAtLeast(1L)
        return (ms.coerceAtLeast(0L) / b) * b
    }

    /**
     * A row whose bytes may be fetched for previews: HLS played direct from the
     * upstream (DirectRoute) or resolved on this device. A row on the VM proxy stays
     * time only, so the VM never carries preview bytes. MP4 and DASH rows are out of
     * the first cut (MP4 needs range reads).
     */
    fun grabbable(s: Source?): Boolean =
        s != null && !s.progressive && !s.dash && (DirectRoute.isDirect(s) || s.onDevice != null)

    /** A TV under 1.8 GB (or of unknown size) counts as small: the 2018 Fire TV Stick has 1.5 GB. */
    const val SMALL_TV_BYTES = 1_800L * 1024 * 1024
    fun smallTv(isTv: Boolean, totalMemBytes: Long) = isTv && totalMemBytes < SMALL_TV_BYTES

    /**
     * Off in 1.2.112 (owner, 2026-12-27): the preview player crashed the app each time it
     * started, so it has never shown a frame on a device. Turn on after a phone and a TV
     * each show a frame during a drag while the film keeps playing.
     */
    const val PREVIEW_DECODER_ON = false

    /**
     * A second decoder only where RAM allows. A low-RAM device, or a small TV, keeps
     * frames copied from the main video only.
     */
    fun secondDecoder(lowRam: Boolean, isTv: Boolean = false, totalMemBytes: Long = Long.MAX_VALUE): Boolean =
        !lowRam && !smallTv(isTv, totalMemBytes)

    /** Frame cache bytes per row: 12 MB, 6 MB on a small TV or a low-RAM device. */
    fun cacheBytes(lowRam: Boolean, isTv: Boolean, totalMemBytes: Long): Long =
        if (lowRam || smallTv(isTv, totalMemBytes)) 6L * 1024 * 1024 else 12L * 1024 * 1024

    /**
     * Tile decode sample size: the largest power of two that still leaves the tile at
     * least [boxPx] wide (no pixels the box cannot show); at least 2 on low RAM as before.
     */
    fun tileSample(tileW: Int, boxPx: Int, lowRam: Boolean): Int {
        var s = 1
        if (tileW > 0 && boxPx > 0) while (tileW / (s * 2) >= boxPx) s *= 2
        return if (lowRam) maxOf(s, 2) else s
    }

    /** While a key is held, at most one grab start per this many ms; superseded targets are dropped. */
    const val GRAB_GAP_MS = 500L

    /** Wait before starting a grab: the drag rest, and at least [GRAB_GAP_MS] since the last start. */
    fun grabWaitMs(drag: Boolean, now: Long, lastStart: Long): Long =
        maxOf(restMs(drag), if (lastStart < 0) 0L else lastStart + GRAB_GAP_MS - now)

    /**
     * The main player has room for preview work: first frame shown, not buffering,
     * and [PREVIEW_MIN_AHEAD_S] buffered ahead (or buffered to the end).
     */
    fun mainHasRoom(framed: Boolean, buffering: Boolean, positionMs: Long, bufferedMs: Long, durationMs: Long): Boolean {
        if (!framed || buffering) return false
        if (bufferedMs - positionMs >= PREVIEW_MIN_AHEAD_S * 1000L) return true
        return durationMs > 0 && bufferedMs >= durationMs - 1_000L
    }

    /** How long a position must rest before a frame is asked for: drag waits, a TV step asks at once. */
    fun restMs(drag: Boolean): Long = if (drag) PREVIEW_REST_MS else 0L

    /** A free frame from the main video is due when its bucket has none yet. */
    fun freeFrameDue(positionMs: Long, bucketMs: Long, has: (Long) -> Boolean): Long? {
        val b = bucketStart(positionMs, bucketMs)
        return if (has(b)) null else b
    }

    /** Cues to decode ahead: the next in the scrub direction, then the one behind. */
    fun <T> neighbours(cues: List<T>, index: Int, direction: Int): List<T> {
        if (index < 0) return emptyList()
        val d = if (direction < 0) -1 else 1
        return listOfNotNull(cues.getOrNull(index + d), cues.getOrNull(index - d))
    }

    /**
     * What the box shows next. A new picture replaces the old one only once it is
     * decoded; until then the last picture stays (no flicker, no box jump).
     */
    fun <T> nextShown(shown: T?, decoded: T?): T? = decoded ?: shown

    /** A device frame for this bucket wins over a sprite tile (item 4: precise over 60 s tiles). */
    fun <T> pick(frame: T?, tile: T?): T? = frame ?: tile

    /**
     * The box in dp, fixed before any picture decodes. From the first tile cue's
     * own xywh aspect when the row has tiles, else from the video frame aspect once
     * a device frame exists. Null: the time only (no placeholder).
     */
    fun boxDp(firstTile: ThumbVtt.Cue?, frameAspect: Float, haveFrames: Boolean, isTv: Boolean): Pair<Float, Float>? {
        ThumbVtt.previewDp(firstTile, isTv)?.let { return it }
        if (!haveFrames || frameAspect <= 0f || frameAspect.isNaN()) return null
        val w = if (isTv) 240f else 140f
        return w to w / frameAspect
    }

    /** Output size for a frame of [srcW]x[srcH]: [outW] wide at the source aspect. */
    fun frameSize(srcW: Int, srcH: Int, outW: Int): Pair<Int, Int> {
        if (srcW <= 0 || srcH <= 0) return outW to (outW * 9 / 16)
        return outW to (outW.toFloat() * srcH / srcW).roundToInt().coerceIn(1, outW * 2)
    }

    /**
     * YUV_420_888 (an ImageReader fed by the preview decoder) to ARGB, scaled by
     * nearest sampling straight to [outW]x[outH], reading only the crop rectangle.
     * BT.601 limited range. Only outW*outH pixels are touched.
     */
    fun yuvToArgb(
        y: ByteBuffer, yRow: Int, yPixel: Int,
        u: ByteBuffer, v: ByteBuffer, uvRow: Int, uvPixel: Int,
        cropX: Int, cropY: Int, cropW: Int, cropH: Int, outW: Int, outH: Int,
    ): IntArray {
        val out = IntArray(outW * outH)
        for (oy in 0 until outH) {
            val sy = cropY + (oy * cropH) / outH
            for (ox in 0 until outW) {
                val sx = cropX + (ox * cropW) / outW
                val yy = (y.get(sy * yRow + sx * yPixel).toInt() and 0xFF) - 16
                val ci = (sy / 2) * uvRow + (sx / 2) * uvPixel
                val uu = (u.get(ci).toInt() and 0xFF) - 128
                val vv = (v.get(ci).toInt() and 0xFF) - 128
                val c = 1.164f * yy.coerceAtLeast(0)
                val r = (c + 1.596f * vv).roundToInt().coerceIn(0, 255)
                val g = (c - 0.392f * uu - 0.813f * vv).roundToInt().coerceIn(0, 255)
                val b = (c + 2.017f * uu).roundToInt().coerceIn(0, 255)
                out[oy * outW + ox] = (0xFF shl 24) or (r shl 16) or (g shl 8) or b
            }
        }
        return out
    }

    /** Frames of one row, least recently used out first, at most [PREVIEW_CACHE] and [maxBytes]. */
    class FrameCache<T>(private val max: Int = PREVIEW_CACHE, private val maxBytes: Long = Long.MAX_VALUE, private val sizeOf: (T) -> Long = { 0L }) {
        private val map = LinkedHashMap<Long, T>(16, 0.75f, true)
        private var bytes = 0L
        @Synchronized fun get(bucket: Long): T? = map[bucket]
        @Synchronized fun has(bucket: Long): Boolean = map.containsKey(bucket)
        @Synchronized fun put(bucket: Long, value: T) {
            map.put(bucket, value)?.let { bytes -= sizeOf(it) }
            bytes += sizeOf(value)
            val it = map.entries.iterator()
            while ((map.size > max || bytes > maxBytes) && it.hasNext()) {
                val e = it.next()
                if (map.size == 1) break
                bytes -= sizeOf(e.value); it.remove()
            }
        }
        @Synchronized fun size(): Int = map.size
        @Synchronized fun bytes(): Long = bytes
        @Synchronized fun clear() { map.clear(); bytes = 0L }
    }

    /**
     * One PixelCopy at a time on the main surface: AutoFit's bar samples and the
     * free preview frames share it, so their copies never overlap. A holder that
     * never released (its callback lost) frees the gate after [STALE_MS].
     */
    class CopyGate(private val staleMs: Long = STALE_MS) {
        private var since = -1L
        @Synchronized fun tryAcquire(now: Long): Boolean {
            if (since >= 0 && now - since < staleMs) return false
            since = now
            return true
        }
        @Synchronized fun release() { since = -1L }
        companion object { const val STALE_MS = 2_000L }
    }

    /** The process-wide gate for the main video surface. */
    val surfaceGate = CopyGate()
}

/**
 * Borrowed seek thumbnails (user 2026-12-25, same rule on web): a row with none
 * uses the thumbnails of another row of the SAME title and episode in the loaded
 * list, only when the VTT's last cue ends within [THUMB_MATCH_S] of the playing
 * film's length (another cut or another film is refused). A row's own thumbnails
 * always win and need no length check.
 */
object ThumbBorrow {
    const val THUMB_MATCH_S = 90

    /** A loaded row: the title/episode it belongs to and its thumbnails. */
    data class Row(val key: String, val thumbs: Thumbnails?)

    fun key(type: String, id: Long, season: Int, episode: Int) = "$type/$id/$season/$episode"

    /** Thumbnails to try, in order: the row's own alone, else every other row's of the same title and episode. */
    fun candidates(own: Thumbnails?, playingKey: String?, rows: List<Row>): List<Thumbnails> {
        if (own != null) return listOf(own)
        if (playingKey == null) return emptyList()
        return rows.filter { it.key == playingKey }.mapNotNull { it.thumbs }.distinctBy { it.vtt }
    }

    /** Outcome of writing the row list: [ok] false = refused; [stamp] = the request the list then belongs to. */
    data class Write<R>(val ok: Boolean, val stamp: R?)

    /**
     * The label of the row list. A newly loaded list is stamped with the request it was
     * loaded for ([loadedFor]), and refused when that is no longer the [playing] one. A
     * re-applied list ([loadedFor] null: late tags or audio) keeps its old label, so
     * episode 1's rows are never relabelled as episode 2's.
     */
    fun <R> write(stamp: R?, loadedFor: R?, playing: R?): Write<R> = when {
        loadedFor == null -> Write(true, stamp)
        loadedFor != playing -> Write(false, stamp)
        else -> Write(true, loadedFor)
    }

    /** On a new request the row list stays only when it was loaded for the same title and episode. */
    fun keepsList(listKey: String?, newKey: String): Boolean = listKey == newKey

    /** A row may play unless the list it came from is labelled with another request. */
    fun playable(listKey: String?, playingKey: String?): Boolean = listKey == null || listKey == playingKey

    /** A borrowed VTT fits the playing film: its last cue ends within [THUMB_MATCH_S] of [durationMs]. */
    fun accepts(cues: List<ThumbVtt.Cue>, durationMs: Long): Boolean {
        if (cues.isEmpty() || durationMs <= 0) return false
        return abs(cues.maxOf { it.endMs } - durationMs) <= THUMB_MATCH_S * 1000L
    }
}
