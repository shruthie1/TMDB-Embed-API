package com.chitram.app.player

/**
 * The mid-play stall clock (web useRecovery "switching" stage), pure so it is
 * unit-testable. PlayerVm ticks it every 500 ms.
 *
 * It counts time spent buffering. Only real play ends a stall: [tick]'s `playedMs`
 * (the [PlayClock] total) growing by [playResetMs] since the stall began. Buffer
 * growth is not progress: a row that trickles bytes below real time buffers almost
 * all the time and played 50-160 ms bursts for minutes on 1.2.110 (pvh s03c, s03e).
 * Neither is a request starting: the web counted hls.js request starts, and a host
 * that reset every request held "Buffering" for 232 s (2026-12-26).
 *
 * `stalled`: the row played once, the viewer wants play, it is buffering and the
 * device is online. Offline the clock pauses: an outage is not a dead source.
 * A normal rebuffer (a few seconds, then play) and a seek ([reset]) never add up.
 */
class StallSwitch(private val switchMs: Long, private val playResetMs: Long = PLAY_RESET_MS) {
    private var bufferingMs = 0L
    private var lastStalledAt = 0L
    private var playedAtStart = -1L
    private var bufferedAtStart = -1L

    /** The buffer grew during the stall being counted: bytes still come, only slower than real time. */
    var grew = false
        private set

    /** True when the row should be left now. */
    fun tick(stalled: Boolean, playedMs: Long, bufferedMs: Long, now: Long): Boolean {
        // Real play ends a stall. A play clock that went back is a new row (PlayClock.reset): its stall starts from zero.
        if (playedAtStart >= 0 && (playedMs - playedAtStart >= playResetMs || playedMs < playedAtStart)) reset()
        if (!stalled) { lastStalledAt = 0; return false }
        if (playedAtStart < 0) { playedAtStart = playedMs; bufferedAtStart = bufferedMs; grew = false }
        if (bufferedMs > bufferedAtStart) grew = true
        // A tick gap (Main busy, app paused) counts at most one second.
        if (lastStalledAt > 0) bufferingMs += (now - lastStalledAt).coerceIn(0, 1_000)
        lastStalledAt = now
        if (bufferingMs >= switchMs) { reset(); return true }
        return false
    }

    /** The network came back, or the viewer seeked: judge the stall from zero. */
    fun reset() { bufferingMs = 0; lastStalledAt = 0; playedAtStart = -1; bufferedAtStart = -1 }

    companion object {
        /** Real play that ends a stall, and that a hand pick must reach before its way back is dropped. */
        const val PLAY_RESET_MS = 5_000L
    }
}

/**
 * Real play time of the row on screen, summed from isPlaying changes, so a play
 * burst counts its true length (one isPlaying sample read 58 ms as "started").
 * It does not read the play position.
 */
class PlayClock {
    private var total = 0L
    private var since = 0L

    fun onPlaying(playing: Boolean, now: Long) {
        if (playing && since == 0L) since = now
        if (!playing && since > 0L) { total += now - since; since = 0 }
    }

    fun ms(now: Long): Long = total + if (since > 0L) now - since else 0

    fun reset(now: Long, playing: Boolean) { total = 0; since = if (playing) now else 0 }
}
