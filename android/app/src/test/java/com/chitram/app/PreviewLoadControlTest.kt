package com.chitram.app

import android.os.Looper
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.Timeline
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.LoadControl
import androidx.media3.exoplayer.analytics.PlayerId
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.exoplayer.source.TrackGroupArray
import androidx.media3.exoplayer.trackselection.ExoTrackSelection
import androidx.media3.exoplayer.Renderer
import androidx.media3.datasource.DefaultDataSource
import androidx.test.core.app.ApplicationProvider
import com.chitram.app.player.FrameGrabber
import com.chitram.app.player.RoomLoadControl
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.LooperMode
import java.lang.reflect.InvocationTargetException
import java.lang.reflect.Method
import java.time.Duration

/**
 * Seek crash of app 1.2.111 (2026-12-27): the seek preview's second decoder (FrameGrabber) built its
 * ExoPlayer with RoomLoadControl, a Kotlin `by` delegate. `by` does not forward Java default methods,
 * and media3 1.5.1's LoadControl defaults throw ("getBackBufferDurationUs not implemented"), so
 * ExoPlayer.Builder.build() threw on Main inside the seek bar's grab coroutine.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
@LooperMode(LooperMode.Mode.PAUSED)
class PreviewLoadControlTest {
    private val ctx = ApplicationProvider.getApplicationContext<android.app.Application>()

    /** The real grab path: FrameGrabber.grab() builds the preview player on Main and must not throw. */
    @Test fun grabDoesNotThrowWhenThePreviewPlayerIsBuilt() {
        val source: MediaSource = DefaultMediaSourceFactory(DefaultDataSource.Factory(ctx))
            .createMediaSource(MediaItem.Builder().setUri("asset:///none.m3u8").setMimeType(MimeTypes.APPLICATION_M3U8).build())
        val g = FrameGrabber(ctx, source, 160)
        val job = CoroutineScope(Dispatchers.Main).async { g.grab(5_000) }
        val end = System.currentTimeMillis() + 30_000
        while (!job.isCompleted && System.currentTimeMillis() < end) {
            shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(200))
            Thread.sleep(10)
        }
        val e = job.getCompletionExceptionOrNull()
        e?.printStackTrace()
        assertNull("grab threw: $e", e)
        g.release()
        shadowOf(Looper.getMainLooper()).idle()
    }

    private val reference get() = DefaultLoadControl.Builder().setBufferDurationsMs(1_000, 2_000, 500, 500).build()
    private fun room(open: Boolean) = RoomLoadControl(1_000, 2_000, 500, 500) { open }

    private fun params(buffered: Long = 0L) = LoadControl.Parameters(PlayerId.UNSET, Timeline.EMPTY,
        MediaSource.MediaPeriodId(Any()), 0L, buffered, 1f, false, false, C.TIME_UNSET)

    private fun arg(t: Class<*>): Any? = when (t) {
        PlayerId::class.java -> PlayerId.UNSET
        LoadControl.Parameters::class.java -> params()
        Timeline::class.java -> Timeline.EMPTY
        MediaSource.MediaPeriodId::class.java -> MediaSource.MediaPeriodId(Any())
        TrackGroupArray::class.java -> TrackGroupArray.EMPTY
        Array<Renderer>::class.java -> emptyArray<Renderer>()
        Array<ExoTrackSelection>::class.java -> emptyArray<ExoTrackSelection>()
        java.lang.Long.TYPE -> 0L
        java.lang.Float.TYPE -> 1f
        java.lang.Boolean.TYPE -> false
        else -> error("no test value for $t")
    }

    /** "ok:<value>" or "throws:<type>", allocator compared by type only. */
    private fun outcome(lc: LoadControl, m: Method): String {
        try { lc.onPrepared(PlayerId.UNSET) } catch (e: RuntimeException) { return "prepare throws:" + e.javaClass.name }
        return try {
            val v = m.invoke(lc, *m.parameterTypes.map(::arg).toTypedArray())
            "ok:" + (if (v is androidx.media3.exoplayer.upstream.Allocator) v.javaClass.name else v)
        } catch (e: InvocationTargetException) { "throws:" + e.targetException.javaClass.name }
    }

    /** Every LoadControl method behaves on the preview's load control as on media3's own (room open). */
    @Test fun everyLoadControlMethodMatchesDefaultLoadControl() {
        val methods = LoadControl::class.java.methods.filter { !java.lang.reflect.Modifier.isStatic(it.modifiers) }
        val diffs = methods.mapNotNull { m ->
            val want = outcome(reference, m)
            val got = outcome(room(true), m)
            if (want == got) null else "${m.name}(${m.parameterTypes.joinToString { it.simpleName }}): DefaultLoadControl $want, RoomLoadControl $got"
        }
        assertEquals("methods differ:\n" + diffs.joinToString("\n"), emptyList<String>(), diffs)
        assert(methods.size >= 20) { "only ${methods.size} LoadControl methods found" }
    }

    /** The one change: no new load while the main player lacks room. */
    @Test fun noLoadWithoutRoom() {
        val closed = room(false).apply { onPrepared(PlayerId.UNSET) }
        assertFalse(closed.shouldContinueLoading(params(0L)))
        val open = room(true).apply { onPrepared(PlayerId.UNSET) }
        val ref = reference.apply { onPrepared(PlayerId.UNSET) }
        assertEquals(ref.shouldContinueLoading(params(0L)), open.shouldContinueLoading(params(0L)))
    }
}
