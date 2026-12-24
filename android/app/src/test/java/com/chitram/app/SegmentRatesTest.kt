package com.chitram.app

import android.net.Uri
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.TrackGroup
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.TransferListener
import androidx.media3.exoplayer.trackselection.AdaptiveTrackSelection
import androidx.media3.exoplayer.upstream.BandwidthMeter
import com.chitram.app.player.RealRateSelection
import com.chitram.app.player.SegmentRates
import com.chitram.app.player.StartCapMeter
import com.chitram.app.resolve.PlaylistCache
import com.chitram.app.resolve.PlaylistInterceptor
import com.google.common.collect.ImmutableList
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Phone trace 2026-12-24 (Vikram, vidrift, poplar2.weneedsleep.top): the master
 * declares 480p 528,000 / 720p 728,000 / 1080p 1,128,000 bps; real 480p segments
 * are 289,539 B (seg 435) and 530,457 B (seg 470) per 6 s, real 1080p seg 452 is
 * 2,701,648 B per 6 s (3.6 Mbps). The phone got 0.9 to 1.7 Mbps. media3 climbed to
 * 1080p on the declared 1.128 Mbps and stalled four times in 65 s.
 */
class SegmentRatesTest {
    private val p480 = 528_000
    private val p720 = 728_000
    private val p1080 = 1_128_000
    private val seg = 6_000_000L

    private fun video(bps: Int, w: Int, h: Int) = Format.Builder().setSampleMimeType(MimeTypes.VIDEO_H264)
        .setPeakBitrate(bps).setWidth(w).setHeight(h).build()
    private val group = TrackGroup("v", video(p1080, 1920, 1080), video(p720, 1280, 720), video(p480, 854, 480))

    private class Meter(var bps: Long) : BandwidthMeter {
        override fun getBitrateEstimate(): Long = bps
        override fun getTransferListener(): TransferListener? = null
        override fun addEventListener(h: android.os.Handler, l: BandwidthMeter.EventListener) {}
        override fun removeEventListener(l: BandwidthMeter.EventListener) {}
    }

    private fun pick(sel: AdaptiveTrackSelection, bufferedUs: Long = 8_000_000L): Int {
        sel.updateSelectedTrack(0, bufferedUs, C.TIME_UNSET, emptyList(), arrayOf())
        return sel.getFormat(sel.selectedIndex).bitrate
    }

    @Test fun `an honest stream picks exactly what media3 picks`() {
        val r = SegmentRates()
        // Real sizes at or below the declared rate: the factor stays 1.
        r.add("a", p480, 300_000, seg)   // 0.40 Mbps of 0.528
        r.add("b", p1080, 800_000, seg)  // 1.07 Mbps of 1.128
        assertEquals(1.0, r.factor(p480), 0.0)
        assertEquals(1.0, r.factor(p720), 0.0)
        for (bps in listOf(500_000L, 900_000L, 1_200_000L, 1_700_000L, 3_000_000L, 10_000_000L)) {
            val plain = AdaptiveTrackSelection(group, intArrayOf(0, 1, 2), Meter(bps))
            val real = RealRateSelection(group, intArrayOf(0, 1, 2), C.TRACK_TYPE_VIDEO, Meter(bps), ImmutableList.of(), r)
            assertEquals("estimate $bps", pick(plain), pick(real))
        }
    }

    @Test fun `factor is the loaded bytes over the declared rate, highest one for renditions not loaded, never below 1`() {
        val r = SegmentRates()
        assertEquals(1.0, r.factor(p1080), 0.0)
        r.add("435", p480, 289_539, seg)
        assertEquals(1.0, r.factor(p480), 0.0) // 0.386 Mbps of 0.528
        r.add("470", p480, 530_457, seg)
        assertEquals(1.035, r.factor(p480), 0.001) // (289,539 + 530,457) * 8 / 12 s / 528,000
        assertEquals(1.035, r.factor(p1080), 0.001) // not loaded: the stream's highest
        r.add("452", p1080, 2_701_648, seg)
        assertEquals(3.193, r.factor(p1080), 0.001)
        assertEquals(3.193, r.factor(p720), 0.001)
        assertEquals(1.035, r.factor(p480), 0.001)
        assertFalse("each segment counts once", r.add("452", p1080, 2_701_648, seg))
        assertEquals(3.193, r.factor(p1080), 0.001)
        r.reset()
        assertEquals(1.0, r.factor(p1080), 0.0)
    }

    @Test fun `content length comes from the chunk's own response headers, any case`() {
        assertEquals(2_701_648L, SegmentRates.contentLength(mapOf("content-length" to listOf("2701648"))))
        assertEquals(2_701_648L, SegmentRates.contentLength(mapOf("Content-Length" to listOf("2701648"))))
        assertNull(SegmentRates.contentLength(emptyMap()))
        assertNull(SegmentRates.contentLength(mapOf("content-length" to listOf("x"))))
        assertNull(SegmentRates.contentLength(mapOf("content-length" to listOf("0"))))
    }

    /** The traced play, step by step, through media3's own AdaptiveTrackSelection with the measured numbers. */
    @Test fun `replay of the traced play`() {
        val r = SegmentRates()
        val meter = Meter(1_000_000) // StartCap: 1 Mbps until the first frame
        val sel = RealRateSelection(group, intArrayOf(0, 1, 2), C.TRACK_TYPE_VIDEO, meter, ImmutableList.of(), r)
        // 1. Start, capped: 480p (as before).
        assertEquals(p480, pick(sel))
        // 2. 480p segments 435 and 470 land. Phone at its best, 1.7 Mbps (0.7 of it: 1.19 Mbps).
        r.add("435", p480, 289_539, seg); r.add("470", p480, 530_457, seg)
        meter.bps = 1_700_000
        // 1080p is not loaded yet: 1.128 * 1.035 = 1.17 Mbps fits 1.19, so media3 still tries it once.
        assertEquals(p1080, pick(sel, bufferedUs = 12_000_000L))
        // 3. The 1080p segment opens: Content-Length 2,701,648 = 3.6 Mbps. At once, not when it ends:
        r.add("452", p1080, 2_701_648, seg)
        assertTrue("the 1080p load is cancelled with 6 s buffered", r.shouldCancel(p1080, lowest = false, bufferedUs = 6_000_000L, allocatedBps = 1_190_000))
        // 4. The next pick: 1080p 3.6 Mbps and 720p (not loaded, x3.19 = 2.3 Mbps) do not fit; 480p does.
        assertEquals(p480, pick(sel, bufferedUs = 6_000_000L))
        // 5. At 0.9 Mbps 480p (0.55 Mbps real) still fits; 1.7 Mbps never lifts it again.
        meter.bps = 900_000; assertEquals(p480, pick(sel))
        meter.bps = 1_700_000; assertEquals(p480, pick(sel, bufferedUs = 20_000_000L))
        // Only a link that carries 1080p's real 3.6 Mbps (allocated 0.7 of 5.2 Mbps) climbs again.
        meter.bps = 5_200_000; assertEquals(p1080, pick(sel, bufferedUs = 20_000_000L))
    }

    @Test fun `review 3 - one heavy segment does not pin a level for the film, Vikram still stays on 480p`() {
        var now = 0L
        val r = SegmentRates { now }
        val meter = Meter(1_700_000)
        val sel = RealRateSelection(group, intArrayOf(0, 1, 2), C.TRACK_TYPE_VIDEO, meter, ImmutableList.of(), r)
        r.add("720:0", p720, 1_092_000, seg)   // one heavy 720p scene: 1.456 Mbps, factor 2.0
        val trialsAt = ArrayList<Long>()
        for (i in 0 until 570) {               // 570 ordinary 480p segments (traced sizes), 6 s each
            now += 6_000
            r.add("480:$i", p480, if (i % 2 == 0) 289_539L else 530_457L, seg)
            meter.bps = if (i % 3 == 0) 900_000 else 1_700_000
            val p = pick(sel, bufferedUs = 14_000_000L)
            if (p == p720) {
                trialsAt += now
                // The trial opens: Content-Length as heavy as before. Dropped at open, 480p again.
                r.add("720:t$i", p720, 1_092_000, seg)
                assertTrue(r.shouldCancel(p720, lowest = false, bufferedUs = 14_000_000L, allocatedBps = (meter.bps * 0.7).toLong()))
                assertEquals(p480, pick(sel, bufferedUs = 14_000_000L))
            } else assertEquals(p480, p)
        }
        println("[review 3] 720p trials over 570 segments: ${trialsAt.size}, each dropped at open")
        assertTrue("720p is tried again: ${trialsAt.size}", trialsAt.isNotEmpty())
        assertTrue("at most once a minute", trialsAt.zipWithNext().all { (a, b) -> b - a >= 60_000 })
        // Never at 0.9 Mbps, never with a long buffer (no drop at open there) or a short one.
        now += 120_000
        r.add("480:x", p480, 289_539L, seg)
        meter.bps = 900_000; assertEquals(p480, pick(sel, bufferedUs = 14_000_000L))
        meter.bps = 1_700_000; assertEquals(p480, pick(sel, bufferedUs = 30_000_000L))
        assertEquals(p480, pick(sel, bufferedUs = 5_000_000L))
    }

    @Test fun `review 3 - a light trial is kept and plays`() {
        var now = 0L
        val r = SegmentRates { now }
        val meter = Meter(1_500_000) // 0.7 of it: 1.05 Mbps, below 1080p even at its declared rate
        val sel = RealRateSelection(group, intArrayOf(0, 1, 2), C.TRACK_TYPE_VIDEO, meter, ImmutableList.of(), r)
        r.add("720:0", p720, 1_092_000, seg)
        now = 61_000
        r.add("480:1", p480, 396_000, seg)    // 480p now at its declared rate
        assertEquals(p720, pick(sel, bufferedUs = 14_000_000L))
        r.add("720:1", p720, 546_000, seg)     // this scene's 720p: 0.728 Mbps
        assertFalse(r.shouldCancel(p720, lowest = false, bufferedUs = 14_000_000L, allocatedBps = 1_050_000))
        assertEquals(p720, pick(sel, bufferedUs = 14_000_000L))
    }

    @Test fun `after a real stall the next pick goes down and climbing back needs proof with margin`() {
        val r = SegmentRates()
        val meter = Meter(2_000_000)
        val sel = RealRateSelection(group, intArrayOf(0, 1, 2), C.TRACK_TYPE_VIDEO, meter, ImmutableList.of(), r)
        r.add("a", p720, 700_000, seg) // 720p real 0.93 Mbps, factor 1.28
        assertEquals(p720, pick(sel)) // 0.93 fits 1.4
        r.onStall()
        assertTrue(r.takeStall(p720))
        assertFalse("one stall is taken once", r.takeStall(p720))
        // 720p would pass even the proof at 2 Mbps (0.93 * 1.3 = 1.21 <= 1.4): the next pick still goes down.
        assertEquals("the next pick is below the stalled rendition", p480, pick(sel, bufferedUs = 0))
        // 720p fits without margin (0.93 <= 1.4) but not with it (0.93 * 1.3 = 1.21 > 1.12 at 1.6 Mbps).
        meter.bps = 1_600_000; assertEquals(p480, pick(sel, bufferedUs = 20_000_000L))
        // Proof: 0.7 of 1.8 Mbps = 1.26 >= 1.21.
        meter.bps = 1_800_000; assertEquals(p720, pick(sel, bufferedUs = 20_000_000L))
        // A stall on the lowest rendition has nowhere to go: it stays.
        r.onStall(); r.takeStall(p480)
        meter.bps = 300_000; assertEquals(p480, pick(sel, bufferedUs = 0))
    }

    /** Review 4: a stall at 720p, then [minutes] of 480p at its declared rate; 720p picks counted, each one loads [heavy720] bytes. */
    private fun afterStall(estimate: Long, heavy720: Long, minutes: Int = 10): Pair<SegmentRates, Int> {
        var now = 0L
        val r = SegmentRates { now }
        val meter = Meter(estimate)
        val sel = RealRateSelection(group, intArrayOf(0, 1, 2), C.TRACK_TYPE_VIDEO, meter, ImmutableList.of(), r)
        r.add("720:0", p720, heavy720, seg)
        r.onStall(); assertTrue(r.takeStall(p720))
        assertEquals(p480, pick(sel, bufferedUs = 14_000_000L))
        var ups = 0
        for (i in 0 until minutes * 10) {
            now += 6_000
            r.add("480:$i", p480, 396_000, seg)   // 480p at its declared 0.528 Mbps: current factor 1.0
            if (pick(sel, bufferedUs = 14_000_000L) == p720) { ups++; r.add("720:$i", p720, heavy720, seg) }
        }
        return r to ups
    }

    @Test fun `review 4 - S1 a level that stalled is not tried where its own last rate stalls it again`() {
        // 720p stalled at 1.456 Mbps (factor 2.0). 0.7 of 1.5 Mbps = 1.05 Mbps: the current factor
        // (1.0) says 0.95 fits with margin, 720p's own says 1.89 does not.
        val (_, ups) = afterStall(1_500_000, 1_092_000)
        assertEquals("720p never tried at its stalling rate", 0, ups)
        // It comes back once 0.7 of the estimate covers its own 1.456 * 1.3 = 1.89 Mbps (2.8 Mbps: 1.96).
        val (_, back) = afterStall(2_800_000, 1_092_000, minutes = 1)
        assertTrue("720p comes back with proof: $back", back > 0)
    }

    @Test fun `review 4 - S2 quality does not bounce once a minute between the trial and the stall rule`() {
        // 720p stalled at factor 1.2 (0.874 Mbps): 0.874 * 1.3 = 1.136 > 1.001 (0.7 of 1.43 Mbps),
        // while the current factor 1.0 gives 0.946 <= 1.001.
        val (_, ups) = afterStall(1_430_000, 655_200)
        assertEquals("no 720p up and down every minute", 0, ups)
        // 0.7 of 1.65 Mbps = 1.155 >= 1.136: 720p comes back by its own rate.
        val (_, back) = afterStall(1_650_000, 655_200, minutes = 1)
        assertTrue("720p comes back with proof: $back", back > 0)
    }

    @Test fun `a selection of the previous play reports nothing into the new one`() {
        val r = SegmentRates()
        val old = RealRateSelection(group, intArrayOf(0, 1, 2), C.TRACK_TYPE_VIDEO, Meter(2_000_000), ImmutableList.of(), r)
        r.reset() // PlayerVm.play(): a new row
        r.onStall()
        pick(old)
        assertTrue("the stall is left for the new play's selection", r.takeStall(p720))
    }

    @Test fun `cancel only a measured, unaffordable, non-lowest load while the buffer is short`() {
        val r = SegmentRates()
        assertFalse("not measured: no cancel", r.shouldCancel(p1080, false, 0, 500_000))
        r.add("452", p1080, 2_701_648, seg)
        assertTrue(r.shouldCancel(p1080, false, 0, 1_190_000))
        assertFalse("the lowest rendition is never cancelled", r.shouldCancel(p1080, true, 0, 1_190_000))
        assertFalse("15 s or more buffered: let it finish", r.shouldCancel(p1080, false, 15_000_000L, 1_190_000))
        assertFalse("it fits: keep it", r.shouldCancel(p1080, false, 0, 4_000_000))
    }

    @Test fun `only video groups get the real-rate selection - audio stays media3's`() {
        val r = SegmentRates()
        val f = RealRateSelection.Factory(r)
        val audio = TrackGroup("a", Format.Builder().setSampleMimeType(MimeTypes.AUDIO_AAC).setPeakBitrate(128_000).build(),
            Format.Builder().setSampleMimeType(MimeTypes.AUDIO_AAC).setPeakBitrate(64_000).build())
        val defs = arrayOf(
            androidx.media3.exoplayer.trackselection.ExoTrackSelection.Definition(group, 0, 1, 2),
            androidx.media3.exoplayer.trackselection.ExoTrackSelection.Definition(audio, 0, 1),
            androidx.media3.exoplayer.trackselection.ExoTrackSelection.Definition(group, 1), // viewer's fixed quality
        )
        val out = f.createTrackSelections(defs, Meter(1_000_000), androidx.media3.exoplayer.source.MediaSource.MediaPeriodId(Any()), androidx.media3.common.Timeline.EMPTY)
        assertTrue(out[0] is RealRateSelection)
        assertEquals(AdaptiveTrackSelection::class.java, out[1]!!.javaClass)
        assertEquals("a fixed pick stays fixed", androidx.media3.exoplayer.trackselection.FixedTrackSelection::class.java, out[2]!!.javaClass)
    }

    // Segments and playlists served from the app's memory must not raise the bandwidth estimate.
    private class Src(private val headers: Map<String, List<String>>) : DataSource {
        override fun addTransferListener(l: TransferListener) {}
        override fun open(dataSpec: DataSpec): Long = 0
        override fun read(buffer: ByteArray, offset: Int, length: Int): Int = -1
        override fun getUri(): Uri? = null
        override fun getResponseHeaders(): Map<String, List<String>> = headers
        override fun close() {}
    }

    private class Count : TransferListener {
        var starts = 0; var bytes = 0L; var ends = 0
        override fun onTransferInitializing(source: DataSource, dataSpec: DataSpec, isNetwork: Boolean) {}
        override fun onTransferStart(source: DataSource, dataSpec: DataSpec, isNetwork: Boolean) { starts++ }
        override fun onBytesTransferred(source: DataSource, dataSpec: DataSpec, isNetwork: Boolean, n: Int) { bytes += n }
        override fun onTransferEnd(source: DataSource, dataSpec: DataSpec, isNetwork: Boolean) { ends++ }
    }

    private class InnerMeter(val l: TransferListener) : BandwidthMeter {
        override fun getBitrateEstimate(): Long = 1
        override fun getTransferListener(): TransferListener = l
        override fun addEventListener(h: android.os.Handler, l: BandwidthMeter.EventListener) {}
        override fun removeEventListener(l: BandwidthMeter.EventListener) {}
    }

    /** A DataSpec needs a real Uri, which the JVM test stubs lack; the listener only passes it on. */
    private fun spec(): DataSpec {
        val u = Class.forName("sun.misc.Unsafe")
        val the = u.getDeclaredField("theUnsafe").apply { isAccessible = true }.get(null)
        return u.getMethod("allocateInstance", Class::class.java).invoke(the, DataSpec::class.java) as DataSpec
    }

    @Test fun `the meter skips transfers the app served from memory`() {
        val inner = Count()
        val spec = spec()
        val l = StartCapMeter(InnerMeter(inner)).transferListener!!
        val net = Src(mapOf("content-type" to listOf("video/mp4")))
        val local = Src(mapOf(PlaylistInterceptor.LOCAL_HEADER.lowercase() to listOf("stash")))
        l.onTransferStart(local, spec, true); l.onBytesTransferred(local, spec, true, 400_000); l.onTransferEnd(local, spec, true)
        assertEquals(0, inner.starts); assertEquals(0L, inner.bytes); assertEquals(0, inner.ends)
        l.onTransferStart(net, spec, true); l.onBytesTransferred(net, spec, true, 1000); l.onTransferEnd(net, spec, true)
        assertEquals(1, inner.starts); assertEquals(1000L, inner.bytes); assertEquals(1, inner.ends)
        val m = StartCapMeter(InnerMeter(inner))
        assertTrue("one listener for every source", m.transferListener === m.transferListener)
    }

    @Test fun `stash and memory answers carry the local marker, network answers do not`() {
        val srv = MockWebServer()
        srv.enqueue(MockResponse().setHeader("Content-Type", "application/vnd.apple.mpegurl").setBody("#EXTM3U\n#EXTINF:6,\ns0.ts\n#EXT-X-ENDLIST\n"))
        srv.enqueue(MockResponse().setBody("net"))
        srv.start()
        try {
            val cache = PlaylistCache()
            val client = PlaylistInterceptor.attach(OkHttpClient(), cache) { listOf("tel") }
            val m = srv.url("/m.m3u8").toString()
            client.newCall(Request.Builder().url(m).build()).execute().use { assertNull(it.header(PlaylistInterceptor.LOCAL_HEADER)) }
            client.newCall(Request.Builder().url(m).build()).execute().use { assertEquals("memory", it.header(PlaylistInterceptor.LOCAL_HEADER)) }
            val s0 = srv.url("/s0.ts").toString()
            cache.segments.put(s0, ByteArray(2048), "video/mp2t", cache.segments.ticket())
            client.newCall(Request.Builder().url(s0).build()).execute().use { assertEquals("stash", it.header(PlaylistInterceptor.LOCAL_HEADER)) }
            client.newCall(Request.Builder().url(s0).build()).execute().use { assertNull(it.header(PlaylistInterceptor.LOCAL_HEADER)) }
        } finally { srv.shutdown() }
    }

    @Test fun `PlayerVm wires the selection, the per-play reset and real stalls`() {
        val src = File("src/main/java/com/chitram/app/player/PlayerVm.kt").readText()
        assertTrue(src.contains("RealRateSelection.Factory(segRates)"))
        assertTrue(src.contains("segRates.reset()"))
        assertTrue(src.contains("if (stallMeter.onBuffering(at)) segRates.onStall()"))
    }
}
