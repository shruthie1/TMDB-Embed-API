package com.chitram.app.player

import android.content.Context
import android.graphics.Bitmap
import android.graphics.ImageFormat
import android.media.ImageReader
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.SystemClock
import android.view.PixelCopy
import android.view.SurfaceView
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.media3.common.C
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.Tracks
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.LoadControl
import androidx.media3.exoplayer.upstream.DefaultAllocator
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.RenderersFactory
import androidx.media3.exoplayer.SeekParameters
import androidx.media3.exoplayer.mediacodec.MediaCodecSelector
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.exoplayer.upstream.DefaultBandwidthMeter
import androidx.media3.exoplayer.video.MediaCodecVideoRenderer
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.sync.withLock
import kotlin.coroutines.resume

/**
 * Device-made seek-preview frames of one row (SeekPreviewRules), kept by bucket.
 * Bitmaps are only dropped, never recycled: one may still be on screen.
 */
class PreviewFrames(val lowRam: Boolean, isTv: Boolean = false, totalMemBytes: Long = Long.MAX_VALUE) {
    /** The second decoder may run here (not on low RAM, not on a TV under 1.8 GB). */
    val secondDecoder = SeekPreviewRules.PREVIEW_DECODER_ON && SeekPreviewRules.secondDecoder(lowRam, isTv, totalMemBytes)
    private val cache = SeekPreviewRules.FrameCache<Bitmap>(SeekPreviewRules.PREVIEW_CACHE,
        SeekPreviewRules.cacheBytes(lowRam, isTv, totalMemBytes)) { it.allocationByteCount.toLong() }
    /** Bumped on every new frame, so the preview recomposes. */
    var version by mutableIntStateOf(0); private set
    /** Width / height of the frames, 0 before the first. */
    var aspect by mutableFloatStateOf(0f); private set
    @Volatile var bucketMs: Long = SeekPreviewRules.bucketMs(0)

    fun bucketOf(ms: Long) = SeekPreviewRules.bucketStart(ms, bucketMs)
    fun frameAt(ms: Long): Bitmap? = cache.get(bucketOf(ms))
    fun has(bucket: Long) = cache.has(bucket)
    val count: Int get() = cache.size()

    /** Main thread only (Compose state). */
    fun put(bucket: Long, bmp: Bitmap) {
        cache.put(bucket, bmp)
        if (aspect <= 0f && bmp.height > 0) aspect = bmp.width.toFloat() / bmp.height
        version++
    }

    fun clear() = cache.clear()

    companion object {
        /** Device RAM in bytes, 0 when unknown (a TV then counts as small). */
        fun totalMem(context: Context): Long = runCatching {
            val am = context.getSystemService(Context.ACTIVITY_SERVICE) as android.app.ActivityManager
            android.app.ActivityManager.MemoryInfo().also { am.getMemoryInfo(it) }.totalMem
        }.getOrDefault(0L)
    }
}

/**
 * Free frames: while the main video plays, one small PixelCopy of its surface per
 * empty bucket (no bytes fetched). The only source on a low-RAM device. Copies
 * share [SeekPreviewRules.surfaceGate] with AutoFit, so two copies never overlap,
 * and the same CopyGuard rules: an error, a throw or a slow copy ends it for the row.
 * Cleared on source switch and when the screen leaves.
 */
@Composable
fun rememberPreviewFrames(vm: PlayerVm, surface: SurfaceView?, lowRam: Boolean, isTv: Boolean = false, totalMemBytes: Long = Long.MAX_VALUE): PreviewFrames? {
    val row = vm.current
    val rowKey = row?.let { DirectRoute.key(it) + "|" + it.url }
    val frames = remember(rowKey) { if (row != null) PreviewFrames(lowRam, isTv, totalMemBytes) else null }
    DisposableEffect(frames) { onDispose { frames?.clear() } }
    LaunchedEffect(frames, surface) {
        val f = frames ?: return@LaunchedEffect
        val sv = surface ?: return@LaunchedEffect
        val guard = AutoFit.CopyGuard()
        val thread = HandlerThread("chitram-seekframes").apply { start() }
        val handler = Handler(thread.looper)
        val gate = SeekPreviewRules.surfaceGate
        try {
            while (!guard.dead) {
                delay(FREE_TICK_MS)
                if (!vm.player.isPlaying || !vm.framed || vm.buffering) continue
                val vz = vm.videoSize
                if (vz.width <= 0 || vz.height <= 0) continue
                f.bucketMs = SeekPreviewRules.bucketMs(vm.segmentMs())
                val bucket = SeekPreviewRules.freeFrameDue(vm.player.currentPosition, f.bucketMs, f::has) ?: continue
                val t0 = SystemClock.uptimeMillis()
                if (!gate.tryAcquire(t0)) continue
                if (!guard.start()) { gate.release(); break }
                val (w, h) = SeekPreviewRules.frameSize((vz.width * AutoFit.safePar(vz.pixelWidthHeightRatio)).toInt(), vz.height, SeekPreviewRules.frameWidthPx(lowRam))
                val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
                val code = withTimeoutOrNull(AutoFit.COPY_LIMIT_MS) {
                    suspendCancellableCoroutine { cont ->
                        try {
                            PixelCopy.request(sv, bmp, { r ->
                                gate.release()
                                if (guard.callback() !== AutoFit.CopyGuard.Free && cont.isActive) cont.resume(r)
                            }, handler)
                        } catch (e: Exception) {
                            gate.release()
                            guard.fail()
                            if (cont.isActive) cont.resume(-1)
                        }
                    }
                }
                if (code == null) { guard.timeout(); break }
                if (guard.dead || !guard.result(code == PixelCopy.SUCCESS, SystemClock.uptimeMillis() - t0)) break
                // RGB_565: half the bytes of the copy, inside the cache's byte cap.
                f.put(bucket, bmp.copy(Bitmap.Config.RGB_565, false) ?: bmp)
            }
        } finally {
            guard.close()
            // A copy in flight still calls back on this thread; the delayed quit covers one that never does.
            handler.postDelayed({ thread.quitSafely() }, 1_000)
        }
    }
    return frames
}

private const val FREE_TICK_MS = 2_000L

/**
 * The second decoder for seek previews (not on low-RAM devices): a video-only
 * ExoPlayer on the row's lowest rendition, direct from the upstream, decoding into
 * an ImageReader. Paused; each [grab] seeks to a bucket with CLOSEST_SYNC and
 * reads the one frame rendered for it. Its own bandwidth meter (main ABR never
 * sees preview bytes), a buffer of about one segment. Three failures in a row,
 * or any player error, end it: the preview falls back to tiles or the time only.
 * Created when the bar engages, [release]d when it hides, on source switch and on exit.
 */
class FrameGrabber(private val context: Context, private val source: MediaSource, private val outW: Int) {
    private val main = Handler(Looper.getMainLooper())
    private val thread = HandlerThread("chitram-previewgrab").apply { start() }
    private val handler = Handler(thread.looper)
    private val lock = Any()
    private var player: ExoPlayer? = null
    @Volatile private var reader: ImageReader? = null
    private val ready = CompletableDeferred<Unit>()
    private var waiting: CompletableDeferred<Bitmap?>? = null
    private var failures = 0
    @Volatile var dead = false; private set
    @Volatile private var released = false
    /**
     * Main buffer room, set by the screen twice a second. Lost: a waiting grab ends at once and the
     * preview player stops (every load, playlists too), so media3 never sees it stuck buffering with
     * loads refused. The next grab with room prepares it again.
     */
    @Volatile var room = true
        set(v) {
            val lost = field && !v
            field = v
            if (lost) {
                synchronized(lock) { stop?.complete(Unit); waiting?.complete(null) }
                main.post { if (!released && !room) player?.stop() }
            }
        }
    /** The running grab's stop signal: completed by lost room or [release]. */
    private var stop: CompletableDeferred<Unit>? = null
    private val one = kotlinx.coroutines.sync.Mutex()

    private fun ensure(): ExoPlayer {
        player?.let { return it }
        val renderers = RenderersFactory { h, video, _, _, _ ->
            arrayOf(MediaCodecVideoRenderer(context, MediaCodecSelector.DEFAULT, 0, h, video, 0))
        }
        val p = ExoPlayer.Builder(context, renderers)
            // No segment load starts while the main player lacks room ([room]).
            .setLoadControl(RoomLoadControl(1_000, 2_000, 500, 500) { room })
            .setBandwidthMeter(DefaultBandwidthMeter.Builder(context).build())
            .build()
        p.trackSelectionParameters = p.trackSelectionParameters.buildUpon()
            .setForceLowestBitrate(true)
            .setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, true)
            .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)
            .build()
        p.setSeekParameters(SeekParameters.CLOSEST_SYNC)
        p.volume = 0f
        p.playWhenReady = false
        p.addListener(object : Player.Listener {
            override fun onTracksChanged(tracks: Tracks) { if (reader == null) makeReader(p, tracks) }
            override fun onRenderedFirstFrame() { handler.post { deliver() } }
            override fun onPlayerError(error: PlaybackException) { dead = true; synchronized(lock) { waiting?.complete(null) } }
        })
        p.setMediaSource(source)
        p.prepare()
        player = p
        return p
    }

    private fun makeReader(p: ExoPlayer, tracks: Tracks) {
        val formats = tracks.groups.filter { it.type == C.TRACK_TYPE_VIDEO }
            .flatMap { g -> (0 until g.length).map { g.getTrackFormat(it) } }
        val low = formats.filter { it.width > 0 && it.height > 0 }.minByOrNull { if (it.bitrate > 0) it.bitrate else it.width * it.height }
        val r = runCatching { ImageReader.newInstance(low?.width ?: 640, low?.height ?: 360, ImageFormat.YUV_420_888, 2) }.getOrNull()
        if (r == null) { dead = true; ready.complete(Unit); return }
        reader = r
        p.setVideoSurface(r.surface)
        ready.complete(Unit)
    }

    /** On the grab thread after a frame was rendered: the newest image, a few tries while it lands. */
    private fun deliver(tries: Int = 0) {
        if (released) return
        val d = synchronized(lock) { waiting } ?: run { drain(); return }
        val img = runCatching { reader?.acquireLatestImage() }.getOrNull()
        if (img == null) {
            if (tries < 10) handler.postDelayed({ deliver(tries + 1) }, 20) else d.complete(null)
            return
        }
        try {
            val crop = img.cropRect
            val (ow, oh) = SeekPreviewRules.frameSize(crop.width(), crop.height(), outW)
            val y = img.planes[0]; val u = img.planes[1]; val v = img.planes[2]
            val argb = SeekPreviewRules.yuvToArgb(y.buffer, y.rowStride, y.pixelStride, u.buffer, v.buffer, u.rowStride, u.pixelStride,
                crop.left, crop.top, crop.width(), crop.height(), ow, oh)
            val full = Bitmap.createBitmap(argb, ow, oh, Bitmap.Config.ARGB_8888)
            d.complete(full.copy(Bitmap.Config.RGB_565, false) ?: full)
        } catch (e: Exception) {
            d.complete(null)
        } finally { img.close() }
    }

    private fun drain() { runCatching { reader?.acquireLatestImage()?.close() } }

    /** The frame near [ms] (its keyframe), or null; never throws. */
    suspend fun grab(ms: Long): Bitmap? = one.withLock { grabOne(ms) } // one grab in flight

    private suspend fun grabOne(ms: Long): Bitmap? {
        if (dead || released || !room) return null
        val stop = CompletableDeferred<Unit>()
        synchronized(lock) { this.stop?.complete(Unit); this.stop = stop }
        var d: CompletableDeferred<Bitmap?>? = null
        try {
            // Prepared again after a stop for lost room.
            val p = withContext(Dispatchers.Main) {
                if (released || !room) null else ensure().also { if (it.playbackState == Player.STATE_IDLE) it.prepare() }
            } ?: return null
            val isReady = withTimeoutOrNull(READY_MS) { select<Boolean> { ready.onAwait { true }; stop.onAwait { false } } }
            if (isReady == null) { fail(); return null }
            if (!isReady || dead) return null
            val wait = CompletableDeferred<Bitmap?>().also { d = it }
            synchronized(lock) { waiting?.complete(null); waiting = wait }
            withContext(Dispatchers.Main) { if (!released && room) p.seekTo(ms) }
            val bmp = withTimeoutOrNull(GRAB_MS) { select<Bitmap?> { wait.onAwait { it }; stop.onAwait { null } } }
            // Ended by lost room or release: not the decoder's failure.
            if (bmp != null) failures = 0 else if (!stop.isCompleted && !released) fail()
            return bmp
        } finally {
            synchronized(lock) {
                if (this.stop === stop) this.stop = null
                if (d != null && waiting === d) waiting = null
            }
        }
    }

    private fun fail() { if (++failures >= MAX_FAILURES) dead = true }

    fun release() {
        if (released) return
        released = true
        synchronized(lock) { stop?.complete(Unit); waiting?.complete(null); waiting = null }
        // The player goes first, on main, so no new frame is rendered. The reader is closed
        // and the thread quit on the grab thread, after any deliver() still reading its buffers.
        val free: () -> Unit = {
            runCatching { player?.release() }
            player = null
            handler.post {
                runCatching { reader?.close() }
                reader = null
                thread.quitSafely()
            }
            Unit
        }
        if (Looper.myLooper() == Looper.getMainLooper()) free() else main.post(free)
    }

    companion object {
        const val READY_MS = 8_000L
        const val GRAB_MS = 5_000L
        const val MAX_FAILURES = 3
    }
}

/**
 * The preview decoder's load control: media3's DefaultLoadControl with these buffer
 * durations, except that no new load starts while [room] is false.
 * A subclass, not a Kotlin `by` delegate: `by` does not forward Java default methods,
 * and media3's LoadControl defaults throw, so ExoPlayer.Builder.build() threw
 * "getBackBufferDurationUs not implemented" on Main when a seek preview started
 * (app 1.2.111 seek crash, 2026-12-27; PreviewLoadControlTest).
 */
internal class RoomLoadControl(minBufferMs: Int, maxBufferMs: Int, bufferForPlaybackMs: Int, bufferForPlaybackAfterRebufferMs: Int,
                               private val room: () -> Boolean) :
    DefaultLoadControl(DefaultAllocator(true, C.DEFAULT_BUFFER_SEGMENT_SIZE), minBufferMs, maxBufferMs, bufferForPlaybackMs,
        bufferForPlaybackAfterRebufferMs, DEFAULT_TARGET_BUFFER_BYTES, DEFAULT_PRIORITIZE_TIME_OVER_SIZE_THRESHOLDS,
        DEFAULT_BACK_BUFFER_DURATION_MS, DEFAULT_RETAIN_BACK_BUFFER_FROM_KEYFRAME) {
    override fun shouldContinueLoading(parameters: LoadControl.Parameters): Boolean =
        room() && super.shouldContinueLoading(parameters)
}
