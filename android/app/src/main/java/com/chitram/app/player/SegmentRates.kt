@file:OptIn(UnstableApi::class)

package com.chitram.app.player

import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.TrackGroup
import androidx.media3.common.util.Clock
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.source.chunk.Chunk
import androidx.media3.exoplayer.source.chunk.MediaChunk
import androidx.media3.exoplayer.source.chunk.MediaChunkIterator
import androidx.media3.exoplayer.trackselection.AdaptiveTrackSelection
import androidx.media3.exoplayer.upstream.BandwidthMeter
import com.google.common.collect.ImmutableList
import androidx.media3.exoplayer.trackselection.AdaptiveTrackSelection as A

/**
 * Real bit rate of each video rendition of one play, from the segments it loads.
 *
 * Phone trace 2026-12-24 (Vikram, vidrift): the master declares 1080p at 1,128,000
 * bps, its segments are 2.7 to 3.6 Mbps. media3 trusts the declared rate, climbed to
 * 1080p on a 0.9 to 1.7 Mbps phone and stalled four times in 65 s.
 *
 * factor = loaded bytes * 8 / segment time / declared rate, per rendition (keyed by
 * its declared rate). A rendition not loaded yet takes the stream's highest factor.
 * Never below 1: an honest stream is chosen exactly as media3 chooses it.
 * After a real stall the next choice is below the stalled rendition; at or above it a
 * rendition needs its real rate times [UP_MARGIN] to fit again.
 * Bytes are bytes wherever they came from, so a kept (stashed) segment measures
 * the same; the bandwidth estimate never sees it (StartCapMeter).
 *
 * Review 2026-12-25: a film's rate varies by scene, and one heavy 720p segment kept
 * 720p out for 570 segments. A level last measured [STALE_MS] ago is judged afresh:
 * its next segment starts a new measurement, and it may be tried (at most once per
 * [STALE_MS]) when [TRIAL_MIN_BUFFER_US] or more is buffered, under [CANCEL_BUFFER_US]
 * so an oversized trial is dropped at open, and the estimate carries it at the
 * stream's current factor with [UP_MARGIN].
 */
class SegmentRates(private val nowMs: () -> Long = { System.nanoTime() / 1_000_000 }) {
    private val bytes = HashMap<Int, Long>()
    private val durationUs = HashMap<Int, Long>()
    private val lastAt = HashMap<Int, Long>()
    private var trialAt = Long.MIN_VALUE / 2
    @Volatile private var bufferedUs = 0L
    private val seen = HashSet<String>()
    private var ceiling = Int.MAX_VALUE
    private var downPending = false
    @Volatile private var stallPending = false
    /** Bumped by [reset]: a selection of the previous play stops reporting into this one. */
    @Volatile var generation = 0; private set

    /** A new play: nothing measured, no stall. */
    @Synchronized fun reset() {
        generation++
        bytes.clear(); durationUs.clear(); seen.clear(); lastAt.clear(); trialAt = Long.MIN_VALUE / 2
        ceiling = Int.MAX_VALUE; downPending = false; stallPending = false
    }

    /** One segment of the rendition declared at [declaredBps], counted once per [key]. */
    @Synchronized fun add(key: String, declaredBps: Int, size: Long, segmentUs: Long): Boolean {
        if (declaredBps <= 0 || size <= 0 || segmentUs <= 0 || !seen.add(key)) return false
        if (stale(declaredBps)) { bytes.remove(declaredBps); durationUs.remove(declaredBps) }
        lastAt[declaredBps] = nowMs()
        bytes[declaredBps] = (bytes[declaredBps] ?: 0L) + size
        durationUs[declaredBps] = (durationUs[declaredBps] ?: 0L) + segmentUs
        return true
    }

    private fun own(declaredBps: Int): Double? {
        val us = durationUs[declaredBps] ?: return null
        return (bytes[declaredBps] ?: 0L) * 8.0 * 1_000_000.0 / us / declaredBps
    }

    @Synchronized fun factor(declaredBps: Int): Double {
        if (declaredBps <= 0) return 1.0
        val f = own(declaredBps) ?: durationUs.keys.maxOfOrNull { own(it) ?: 1.0 } ?: 1.0
        return f.coerceAtLeast(1.0)
    }

    private fun realBps(declaredBps: Int): Double = declaredBps * factor(declaredBps)

    private fun stale(declaredBps: Int): Boolean = lastAt[declaredBps]?.let { nowMs() - it >= STALE_MS } == true

    /** The selection's buffer now (updateSelectedTrack). */
    fun buffered(us: Long) { bufferedUs = us }

    /** A stale level may be tried: see the class note. Marks the trial. */
    private fun trial(declaredBps: Int, allocatedBps: Long): Boolean {
        if (downPending || !stale(declaredBps) || bufferedUs < TRIAL_MIN_BUFFER_US || bufferedUs >= CANCEL_BUFFER_US) return false
        if (nowMs() - trialAt < STALE_MS) return false
        val current = durationUs.keys.filter { !stale(it) }.mapNotNull { own(it) }.maxOrNull() ?: return false
        // At or above a stall: never below the level's own last rate, so a trial is never where the
        // stall rule would send it straight down again (review 4: a stall each minute, or a bounce).
        val f = if (declaredBps >= ceiling) maxOf(current, own(declaredBps) ?: current) else current
        if (declaredBps * f.coerceAtLeast(1.0) * UP_MARGIN > allocatedBps) return false
        trialAt = nowMs()
        return true
    }

    /** PlayerVm: a real stall (StallMeter: buffering after READY, not a seek). */
    fun onStall() { stallPending = true }

    /** The selection takes a pending stall: renditions at or above [playingBps] are held. */
    @Synchronized fun takeStall(playingBps: Int): Boolean {
        if (!stallPending) return false
        stallPending = false
        if (playingBps > 0) ceiling = minOf(ceiling, playingBps)
        downPending = true
        return true
    }

    /** The choice after a stall was made: from now on proof lifts the hold. */
    @Synchronized fun downDone() { downPending = false }

    /** media3's canSelectFormat with the real rate. [allocatedBps]: its share of the estimate (0.7). */
    @Synchronized fun canSelect(declaredBps: Int, allocatedBps: Long): Boolean {
        if (declaredBps <= 0) return declaredBps <= allocatedBps
        if (trial(declaredBps, allocatedBps)) return true
        if (declaredBps >= ceiling) return !downPending && realBps(declaredBps) * UP_MARGIN <= allocatedBps
        return realBps(declaredBps) <= allocatedBps
    }

    /**
     * Drop the segment loading now: its own size is known (Content-Length) and does
     * not fit, a lower rendition exists, and less than [CANCEL_BUFFER_US] is buffered.
     */
    @Synchronized fun shouldCancel(declaredBps: Int, lowest: Boolean, bufferedUs: Long, allocatedBps: Long): Boolean {
        if (lowest || bufferedUs >= CANCEL_BUFFER_US || declaredBps <= 0) return false
        val f = own(declaredBps) ?: return false
        return declaredBps * f.coerceAtLeast(1.0) > allocatedBps
    }

    companion object {
        /** Climbing back to a rendition that stalled: its real rate * 1.3 must fit. */
        const val UP_MARGIN = 1.3
        /** Below media3's 25 s down-switch hold, so a cancelled load is never chosen again at once. */
        const val CANCEL_BUFFER_US = 15_000_000L
        /** A level measured this long ago is judged afresh; also the least time between trials. */
        const val STALE_MS = 60_000L
        /** media3's own minimum buffer for a step up (10 s). */
        const val TRIAL_MIN_BUFFER_US = 10_000_000L

        fun contentLength(headers: Map<String, List<String>>): Long? =
            headers.entries.firstOrNull { it.key.equals("Content-Length", ignoreCase = true) }
                ?.value?.firstOrNull()?.trim()?.toLongOrNull()?.takeIf { it > 0 }
    }
}

/**
 * media3's AdaptiveTrackSelection (1.5.1, defaults unchanged) that judges each video
 * rendition by its real rate (SegmentRates) instead of the declared one. A segment
 * counts as soon as its own response states its size, so the first heavy segment is
 * dropped while it loads, not after a stall. Audio groups and a viewer's fixed
 * quality (one track: FixedTrackSelection) are media3's own.
 */
class RealRateSelection(
    group: TrackGroup, tracks: IntArray, type: Int,
    private val meter: BandwidthMeter,
    checkpoints: ImmutableList<AdaptiveTrackSelection.AdaptationCheckpoint>,
    private val rates: SegmentRates,
    private val generation: Int = rates.generation,
) : AdaptiveTrackSelection(
    group, tracks, type, meter,
    A.DEFAULT_MIN_DURATION_FOR_QUALITY_INCREASE_MS.toLong(), A.DEFAULT_MAX_DURATION_FOR_QUALITY_DECREASE_MS.toLong(),
    A.DEFAULT_MIN_DURATION_TO_RETAIN_AFTER_DISCARD_MS.toLong(), A.DEFAULT_MAX_WIDTH_TO_DISCARD, A.DEFAULT_MAX_HEIGHT_TO_DISCARD,
    A.DEFAULT_BANDWIDTH_FRACTION, A.DEFAULT_BUFFERED_FRACTION_TO_LIVE_EDGE_FOR_QUALITY_INCREASE, checkpoints, Clock.DEFAULT,
) {
    override fun updateSelectedTrack(playbackPositionUs: Long, bufferedDurationUs: Long, availableDurationUs: Long,
                                     queue: List<MediaChunk>, mediaChunkIterators: Array<MediaChunkIterator>) {
        val mine = generation == rates.generation
        if (mine) {
            rates.buffered(bufferedDurationUs)
            queue.forEach(::measure)
            rates.takeStall((queue.lastOrNull()?.trackFormat ?: selectedFormat).bitrate)
        }
        super.updateSelectedTrack(playbackPositionUs, bufferedDurationUs, availableDurationUs, queue, mediaChunkIterators)
        if (mine) rates.downDone()
    }

    override fun canSelectFormat(format: Format, trackBitrate: Int, effectiveBitrate: Long): Boolean =
        rates.canSelect(trackBitrate, effectiveBitrate)

    override fun shouldCancelChunkLoad(playbackPositionUs: Long, loadingChunk: Chunk, queue: List<MediaChunk>): Boolean {
        if (loadingChunk !is MediaChunk || generation != rates.generation) return false
        measure(loadingChunk)
        val i = indexOf(loadingChunk.trackFormat)
        if (i == C.INDEX_UNSET) return false
        val cancel = rates.shouldCancel(loadingChunk.trackFormat.bitrate, lowest = i == length() - 1,
            bufferedUs = loadingChunk.startTimeUs - playbackPositionUs,
            allocatedBps = (meter.bitrateEstimate * A.DEFAULT_BANDWIDTH_FRACTION).toLong())
        if (cancel) android.util.Log.i("Chitram", "[abr] dropped a ${loadingChunk.trackFormat.height}p segment: real ${loadingChunk.trackFormat.bitrate * rates.factor(loadingChunk.trackFormat.bitrate) / 1e6} Mbps, estimate ${meter.bitrateEstimate / 1e6} Mbps")
        return cancel
    }

    /** The segment's own size: its Content-Length once open, else its bytes when complete. */
    private fun measure(c: MediaChunk) {
        val size = (if (c.bytesLoaded() > 0) SegmentRates.contentLength(c.responseHeaders) else null)
            ?: if (c.isLoadCompleted) c.bytesLoaded() else return
        rates.add("${c.trackFormat.bitrate}:${c.chunkIndex}:${c.startTimeUs}", c.trackFormat.bitrate, size, c.endTimeUs - c.startTimeUs)
    }

    /** media3's default factory; video groups get [RealRateSelection]. */
    class Factory(private val rates: SegmentRates) : AdaptiveTrackSelection.Factory() {
        override fun createAdaptiveTrackSelection(group: TrackGroup, tracks: IntArray, type: Int, bandwidthMeter: BandwidthMeter,
                                                  adaptationCheckpoints: ImmutableList<AdaptiveTrackSelection.AdaptationCheckpoint>): AdaptiveTrackSelection =
            if (group.type == C.TRACK_TYPE_VIDEO) RealRateSelection(group, tracks, type, bandwidthMeter, adaptationCheckpoints, rates)
            else super.createAdaptiveTrackSelection(group, tracks, type, bandwidthMeter, adaptationCheckpoints)
    }
}
