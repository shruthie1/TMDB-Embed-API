package com.chitram.app.player

/**
 * Stall counters for one played row, sent in the `play` event (docs/api/events.md
 * `stalls`, `stallMs`, `recoveries`). Pure: PlayerVm feeds it the player's states.
 *
 * - A stall: BUFFERING after the row was READY once. The start-up load is not a stall,
 *   nor is the buffering right after a seek (the viewer moved, the stream did not stop).
 * - `stallMs`: time spent in stalls, an open stall counted up to [snapshot]'s `now`.
 * - A recovery: READY again after a stall. A stall that ends in an error or a
 *   stop (IDLE, ENDED) closes its time but is not a recovery.
 */
class StallMeter {
    data class Counts(val stalls: Int, val stallMs: Long, val recoveries: Int)

    private var readyOnce = false
    private var seeking = false
    private var stallStart = -1L
    private var stalls = 0
    private var stallMs = 0L
    private var recoveries = 0

    /** A new row starts: every counter back to 0. */
    @Synchronized fun reset() {
        readyOnce = false; seeking = false; stallStart = -1L
        stalls = 0; stallMs = 0L; recoveries = 0
    }

    /** The viewer sought: the next buffering is the seek's, not a stall. */
    @Synchronized fun onSeek() { seeking = true }

    /** True when this buffering starts a stall (SegmentRates: the next quality pick goes down). */
    @Synchronized fun onBuffering(now: Long): Boolean {
        if (!readyOnce || seeking || stallStart >= 0) return false
        stalls++
        stallStart = now
        return true
    }

    @Synchronized fun onReady(now: Long) {
        if (stallStart >= 0) { stallMs += (now - stallStart).coerceAtLeast(0); recoveries++; stallStart = -1L }
        readyOnce = true
        seeking = false
    }

    /** IDLE (error, stop) or ENDED: an open stall's time is closed, with no recovery. */
    @Synchronized fun onStopped(now: Long) {
        if (stallStart >= 0) { stallMs += (now - stallStart).coerceAtLeast(0); stallStart = -1L }
        seeking = false
    }

    @Synchronized fun snapshot(now: Long): Counts =
        Counts(stalls, stallMs + if (stallStart >= 0) (now - stallStart).coerceAtLeast(0) else 0, recoveries)
}
