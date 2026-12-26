@file:OptIn(UnstableApi::class)

package com.chitram.app.player

import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.TransferListener
import androidx.media3.exoplayer.upstream.BandwidthMeter
import com.chitram.app.resolve.PlaylistInterceptor
import com.chitram.app.resolve.StartCap

/**
 * The player's bandwidth meter with the start cap (StartCap): while [capped]
 * (a play() before its first frame) the adaptive selection sees at most
 * StartCap.START_BPS, so the first segments come from a lower rendition. After
 * the first frame it sees the measured estimate and climbs on its own, with no
 * track reselection (a reselection would drop the buffered segment).
 */
class StartCapMeter(private val inner: BandwidthMeter, private val hostBps: () -> Long? = { null }) : BandwidthMeter by inner {
    @Volatile var capped = false

    /** [hostBps]: bytes/s the playing row's host gave for a whole playlist (PlaylistCache.hostRate); the start never asks more. */
    override fun getBitrateEstimate(): Long = StartCap.estimate(inner.bitrateEstimate, capped, if (capped) hostBps() else null)
    override fun getTimeToFirstByteEstimateUs(): Long = inner.timeToFirstByteEstimateUs

    private val skip: TransferListener? by lazy { inner.transferListener?.let { LocalSkip(it) } }
    override fun getTransferListener(): TransferListener? = skip
}

/**
 * The estimate's transfer listener without the answers the app gave from memory
 * (PlaylistInterceptor.LOCAL_HEADER: a stashed first segment, a kept playlist). Such an
 * answer takes about 1 ms, so counted it would lift the estimate far above the link.
 */
private class LocalSkip(private val inner: TransferListener) : TransferListener {
    private val local: MutableSet<DataSource> = java.util.Collections.newSetFromMap(java.util.concurrent.ConcurrentHashMap())

    override fun onTransferInitializing(source: DataSource, dataSpec: DataSpec, isNetwork: Boolean) = inner.onTransferInitializing(source, dataSpec, isNetwork)
    override fun onTransferStart(source: DataSource, dataSpec: DataSpec, isNetwork: Boolean) {
        if (source.responseHeaders.keys.any { it.equals(PlaylistInterceptor.LOCAL_HEADER, ignoreCase = true) }) local += source
        else inner.onTransferStart(source, dataSpec, isNetwork)
    }
    override fun onBytesTransferred(source: DataSource, dataSpec: DataSpec, isNetwork: Boolean, bytesTransferred: Int) {
        if (source !in local) inner.onBytesTransferred(source, dataSpec, isNetwork, bytesTransferred)
    }
    override fun onTransferEnd(source: DataSource, dataSpec: DataSpec, isNetwork: Boolean) {
        if (!local.remove(source)) inner.onTransferEnd(source, dataSpec, isNetwork)
    }
}
