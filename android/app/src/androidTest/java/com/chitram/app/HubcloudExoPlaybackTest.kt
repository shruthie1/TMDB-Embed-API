package com.chitram.app

import android.util.Log
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.Tracks
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.analytics.AnalyticsListener
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.chitram.app.player.MediaCodecSupport
import com.chitram.app.player.PlayPolicy
import com.chitram.app.player.PlayerVm
import com.chitram.app.resolve.OnDeviceResolver
import com.chitram.app.resolve.PlaylistCache
import com.chitram.app.resolve.PlaylistInterceptor
import com.chitram.app.resolve.StreamInterceptor
import com.chitram.app.resolve.TaggedHls
import com.chitram.app.resolve.TsAudioSwap
import okhttp3.OkHttpClient
import okhttp3.Request
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.util.Collections
import java.util.concurrent.TimeUnit

/**
 * Plays a live HubCloud v2 master (fake .js/.css/.png names, image content types,
 * plain MPEG-TS) through the player stack PlayerVm.sourceFor builds for an on-device
 * row: TaggedHls.row -> OnDevice.toSource -> PlayPolicy.mimeFor ->
 * StreamInterceptor.playerClient -> PlaylistInterceptor -> OkHttpDataSource ->
 * DefaultMediaSourceFactory, DefaultRenderersFactory with decoder fallback.
 * Needs network. Results go to logcat tag HubcloudProbe.
 */
@RunWith(AndroidJUnit4::class)
class HubcloudExoPlaybackTest {
    private val master = "https://neopulse.vip/range/Rqg7F_uwvchksm8Xo35POvjtfGEzQCynSumrNlniYto-PsmITbobOQq2-bcpA3K4ItIPqogW1ViLmiNpt0eiDIy2iTGEemtZeWS5QAbggI50qxP1ic3PJA.js"
    private val headers = mapOf(
        "User-Agent" to "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        "Referer" to "https://hdplay4u.tv/",
        "Origin" to "https://hdplay4u.tv",
    )

    private fun log(s: String) { Log.i(TAG, s) }

    private class Req(val url: String, val code: Int, val type: String?, val ua: Boolean, val ref: Boolean, val origin: Boolean, val bytes: Long)

    private fun fmt(f: Format?): String = if (f == null) "null" else
        "id=${f.id} mime=${f.sampleMimeType} codecs=${f.codecs} ${f.width}x${f.height} lang=${f.language} label=${f.label} ch=${f.channelCount}"

    @Test
    fun hubcloudMasterPlaysWithTeluguAudio() {
        val ctx = InstrumentationRegistry.getInstrumentation().targetContext
        val base = OkHttpClient.Builder().connectTimeout(15, TimeUnit.SECONDS).readTimeout(20, TimeUnit.SECONDS).build()

        // 1. The master, as the resolver reads it (headers on).
        val res = base.newCall(Request.Builder().url(master).apply { headers.forEach { (k, v) -> header(k, v) } }.build()).execute()
        val body = res.body!!.string()
        val finalUrl = res.request.url.toString()
        log("master code=${res.code} type=${res.header("Content-Type")} bytes=${body.length} final=${finalUrl.take(60)}")
        assertEquals(200, res.code)
        assertTrue("master is not HLS", body.trimStart().startsWith("#EXTM3U"))

        // 2. The row exactly as the resolver/OnDevice make it.
        val r = TaggedHls.row(body, finalUrl, "hubcloud", "HubCloud", headers)!!
        val s = OnDeviceResolver.toSource(r, MediaCodecSupport())
        val mime = PlayPolicy.mimeFor(s)
        val swap = TsAudioSwap.wanted(s)
        log("row languages=${s.languages} selectableAudio=${s.selectableAudio} unsupported=${s.unsupported} codecString=${s.codecString} levels=${s.levels.map { it.height }}")
        log("row mimeFor=$mime usesBaseClient=${PlayPolicy.usesBaseClient(s, swap)} tsSwap=$swap connectMs=${PlayPolicy.connectTimeoutMs(s)} headers=${s.headers.keys}")
        assertEquals(MimeTypes.APPLICATION_M3U8, mime)

        // 3. The client PlayerVm.sourceFor builds, plus a network-level recorder.
        val reqs = Collections.synchronizedList(ArrayList<Req>())
        val recorder = okhttp3.Interceptor { chain ->
            val q = chain.request()
            val p = chain.proceed(q)
            reqs += Req(q.url.toString(), p.code, p.header("Content-Type"), q.header("User-Agent") == headers["User-Agent"],
                q.header("Referer") == headers["Referer"], q.header("Origin") == headers["Origin"], p.body?.contentLength() ?: -1)
            p
        }
        val withRecorder = base.newBuilder().addNetworkInterceptor(recorder).build()
        val want = PlayerVm.isoFor("Telugu")
        val streamClient = StreamInterceptor.playerClient(withRecorder, s.headers, s.segmentToken, PlayPolicy.connectTimeoutMs(s),
            signedFrom = StreamInterceptor.signedFrom(s), audioLang = StreamInterceptor.audioLangOf(s))
            .let { c -> PlaylistInterceptor.attach(c, PlaylistCache()) { want.toList() } }
        val http = OkHttpDataSource.Factory(okhttp3.Call.Factory { streamClient.newCall(it) })
        val item = MediaItem.Builder().setUri(s.url).apply { mime?.let { setMimeType(it) } }.build()

        val errors = Collections.synchronizedList(ArrayList<String>())
        val decoders = Collections.synchronizedList(ArrayList<String>())
        lateinit var player: ExoPlayer
        val main = InstrumentationRegistry.getInstrumentation()
        main.runOnMainSync {
            player = ExoPlayer.Builder(ctx, DefaultRenderersFactory(ctx).setEnableDecoderFallback(true))
                .setLoadControl(DefaultLoadControl.Builder().setBufferDurationsMs(15_000, 40_000, 1_500, 3_000).build())
                .build()
            player.addListener(object : Player.Listener {
                override fun onPlayerError(error: PlaybackException) {
                    errors += "${error.errorCodeName}: ${error.message} cause=${error.cause}"
                    log("ERROR ${error.errorCodeName} ${error.message} cause=${error.cause}")
                }
            })
            player.addAnalyticsListener(object : AnalyticsListener {
                override fun onVideoDecoderInitialized(t: AnalyticsListener.EventTime, name: String, a: Long, b: Long) { decoders += "video:$name" }
                override fun onAudioDecoderInitialized(t: AnalyticsListener.EventTime, name: String, a: Long, b: Long) { decoders += "audio:$name" }
            })
            player.trackSelectionParameters = player.trackSelectionParameters.buildUpon()
                .setPreferredAudioLanguages(*want)
                .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)
                .build()
            player.setMediaSource(DefaultMediaSourceFactory(http).createMediaSource(item))
            player.prepare()
            player.playWhenReady = true
        }

        fun <T> onMain(f: () -> T): T { var v: Any? = null; main.runOnMainSync { v = f() }; @Suppress("UNCHECKED_CAST") return v as T }
        fun waitFor(ms: Long, cond: () -> Boolean): Long {
            val t0 = System.currentTimeMillis()
            while (System.currentTimeMillis() - t0 < ms) { if (onMain(cond) || errors.isNotEmpty()) break; Thread.sleep(200) }
            return System.currentTimeMillis() - t0
        }

        try {
            val readyMs = waitFor(60_000) { player.playbackState == Player.STATE_READY }
            log("ready after ${readyMs}ms state=${onMain { player.playbackState }}")
            val p0 = onMain { player.currentPosition }
            val advMs = waitFor(60_000) { player.currentPosition >= p0 + 5_000 }
            val p1 = onMain { player.currentPosition }
            log("position $p0 -> $p1 in ${advMs}ms")
            log("video ${fmt(onMain { player.videoFormat })}")
            log("audio ${fmt(onMain { player.audioFormat })}")
            val tracks: Tracks = onMain { player.currentTracks }
            for (g in tracks.groups) for (i in 0 until g.length)
                log("track type=${g.type} supported=${g.isTrackSupported(i)} selected=${g.isTrackSelected(i)} ${fmt(g.getTrackFormat(i))}")
            log("decoders=$decoders")
            assertTrue("no advance: $p0 -> $p1 errors=$errors", p1 - p0 >= 5_000)
            val audio = onMain { player.audioFormat }
            assertTrue("audio not Telugu: ${fmt(audio)}", audio?.language?.startsWith("te") == true)

            // 4. Force the 1080p HEVC variant and require it to play.
            val hevc = tracks.groups.firstOrNull { g -> g.type == C.TRACK_TYPE_VIDEO && (0 until g.length).any { g.getTrackFormat(it).height >= 800 } }
            if (hevc != null) {
                val idx = (0 until hevc.length).first { hevc.getTrackFormat(it).height >= 800 }
                log("hevc track supported=${hevc.isTrackSupported(idx)} ${fmt(hevc.getTrackFormat(idx))}")
                onMain { player.trackSelectionParameters = player.trackSelectionParameters.buildUpon()
                    .setOverrideForType(TrackSelectionOverride(hevc.mediaTrackGroup, idx)).build() }
                val hMs = waitFor(60_000) { (player.videoFormat?.height ?: 0) >= 800 }
                val h0 = onMain { player.currentPosition }
                waitFor(60_000) { player.currentPosition >= h0 + 5_000 }
                val h1 = onMain { player.currentPosition }
                log("hevc forced: videoFormat after ${hMs}ms ${fmt(onMain { player.videoFormat })} position $h0 -> $h1 decoders=$decoders")
            }
        } finally {
            val all = ArrayList(reqs)
            log("requests=${all.size} non2xx=${all.count { it.code !in 200..299 }} missingHeaders=${all.count { !(it.ua && it.ref && it.origin) }}")
            for (q in all.take(40)) log("req ${q.code} ${q.type} ua=${q.ua} ref=${q.ref} origin=${q.origin} bytes=${q.bytes} ${q.url.substringAfterLast('/').take(24)}..${q.url.takeLast(5)}")
            log("errors=$errors")
            main.runOnMainSync { player.release() }
        }
        assertTrue("headers missing on some request", reqs.all { it.ua && it.ref && it.origin })
        assertNull("playback error", errors.firstOrNull())
    }

    /**
     * A device with no HEVC decoder: what the row says (OnDeviceResolver.toSource
     * with a CodecSupport that refuses hevc) and what media3 does when its codec
     * selector hides every HEVC decoder (same master, same client stack).
     */
    @Test
    fun hubcloudOnDeviceWithoutHevc() {
        val ctx = InstrumentationRegistry.getInstrumentation().targetContext
        val base = OkHttpClient.Builder().connectTimeout(15, TimeUnit.SECONDS).readTimeout(20, TimeUnit.SECONDS).build()
        val res = base.newCall(Request.Builder().url(master).apply { headers.forEach { (k, v) -> header(k, v) } }.build()).execute()
        val body = res.body!!.string()
        val r = TaggedHls.row(body, res.request.url.toString(), "hubcloud", "HubCloud", headers)!!
        val noHevc = com.chitram.app.data.CodecSupport { v, c -> com.chitram.app.player.MediaCodecSupport.familyOf(v, c)?.let { it == "avc" } }
        val s = OnDeviceResolver.toSource(r, noHevc)
        log("noHevc row unsupported=${s.unsupported} codecString=${s.codecString} levels=${s.levels.map { "${it.height}:${it.codecs}" }}")
        // 720p/360p are avc1: the row stays tappable (ExoPlayer picks an AVC variant below).
        assertFalse("row marked unsupported though an AVC variant exists", s.unsupported)

        val streamClient = StreamInterceptor.playerClient(base, s.headers, s.segmentToken, PlayPolicy.connectTimeoutMs(s))
            .let { c -> PlaylistInterceptor.attach(c, PlaylistCache()) { PlayerVm.isoFor("Telugu").toList() } }
        val http = OkHttpDataSource.Factory(okhttp3.Call.Factory { streamClient.newCall(it) })
        val item = MediaItem.Builder().setUri(s.url).setMimeType(PlayPolicy.mimeFor(s)).build()
        val selector = androidx.media3.exoplayer.mediacodec.MediaCodecSelector { mime, secure, tunnel ->
            if (mime == MimeTypes.VIDEO_H265) emptyList() else androidx.media3.exoplayer.mediacodec.MediaCodecSelector.DEFAULT.getDecoderInfos(mime, secure, tunnel)
        }
        val errors = Collections.synchronizedList(ArrayList<String>())
        lateinit var player: ExoPlayer
        val main = InstrumentationRegistry.getInstrumentation()
        main.runOnMainSync {
            player = ExoPlayer.Builder(ctx, DefaultRenderersFactory(ctx).setEnableDecoderFallback(true).setMediaCodecSelector(selector)).build()
            player.addListener(object : Player.Listener { override fun onPlayerError(error: PlaybackException) { errors += "${error.errorCodeName}: ${error.message}" } })
            player.trackSelectionParameters = player.trackSelectionParameters.buildUpon()
                .setPreferredAudioLanguages(*PlayerVm.isoFor("Telugu")).setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true).build()
            player.setMediaSource(DefaultMediaSourceFactory(http).createMediaSource(item))
            player.prepare(); player.playWhenReady = true
        }
        fun <T> onMain(f: () -> T): T { var v: Any? = null; main.runOnMainSync { v = f() }; @Suppress("UNCHECKED_CAST") return v as T }
        try {
            val t0 = System.currentTimeMillis()
            while (System.currentTimeMillis() - t0 < 60_000 && errors.isEmpty() && onMain { player.currentPosition } < 5_000) Thread.sleep(200)
            val tracks: Tracks = onMain { player.currentTracks }
            for (g in tracks.groups) if (g.type == C.TRACK_TYPE_VIDEO) for (i in 0 until g.length)
                log("noHevc track supported=${g.isTrackSupported(i)} selected=${g.isTrackSelected(i)} ${fmt(g.getTrackFormat(i))}")
            log("noHevc position=${onMain { player.currentPosition }} in ${System.currentTimeMillis() - t0}ms video ${fmt(onMain { player.videoFormat })} audio ${fmt(onMain { player.audioFormat })} errors=$errors")
            assertNull(errors.firstOrNull())
            assertTrue(onMain { player.currentPosition } >= 5_000)
        } finally { main.runOnMainSync { player.release() } }
    }

    companion object { const val TAG = "HubcloudProbe" }
}
