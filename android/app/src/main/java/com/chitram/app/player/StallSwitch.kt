package com.chitram.app.player

/**
 * The mid-play stall clock (web useRecovery "switching" stage), pure so it is
 * unit-testable. PlayerVm ticks it every 500 ms.
 *
 * Progress is buffered media growing ([tick]'s `bufferedMs`), never a request
 * starting. The web counted hls.js request starts as progress, so a host that
 * reset every request held the ladder on "Buffering" for 232 s (2026-12-26).
 * ExoPlayer retrying a reset connection adds no buffer, so this clock runs out.
 *
 * `stalled`: the row played once, the viewer wants play, it is buffering and the
 * device is online. Offline the clock stops: an outage is not a dead source.
 */
class StallSwitch(private val switchMs: Long) {
    private var since = 0L
    private var buffered = -1L

    /** True when the row should be left now. */
    fun tick(stalled: Boolean, bufferedMs: Long, now: Long): Boolean {
        if (!stalled) { since = 0; return false }
        if (since == 0L || bufferedMs > buffered) { since = now; buffered = bufferedMs; return false }
        if (now - since >= switchMs) { since = 0; return true }
        return false
    }

    /** The network came back: judge the stall from zero. */
    fun reset() { since = 0 }
}
