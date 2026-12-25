package com.chitram.app.player

/**
 * Repairs repeated video frame times. CastleTV's Vikram stamps every third frame
 * with the time of the frame before it and leaves the next slot empty (0, 0, 83 ms).
 * media3 skips a frame whose release time equals the last one, so the Fire TV showed
 * 16 of 24 frames a second (2026-12-25). The repeated frame moves one frame on, into
 * the empty slot. Good files pass through unchanged: only a repeat is ever moved.
 *
 * Decoder output order. [peek] may be asked many times for one frame; [commit] when
 * the renderer is done with it.
 */
internal class FrameTimes {
    private val raws = LongArray(WINDOW)
    private var n = 0
    private var lastRaw = NONE
    private var lastOut = NONE
    /** The frame before was a repeat; and whether an empty slot followed the last repeat. */
    private var afterRepeat = false
    private var room = false

    fun reset() { n = 0; lastRaw = NONE; lastOut = NONE; afterRepeat = false; room = false }

    fun peek(raw: Long): Long {
        if (lastRaw == NONE || raw < lastRaw || raw - lastRaw >= SAME_US) return raw
        val out = lastRaw + (step() ?: return raw)
        // A third frame on one time, or a file with no empty slot after a repeat: leave it, media3 skips it as before.
        return if (room && !afterRepeat) out else maxOf(raw, lastOut)
    }

    fun commit(raw: Long) {
        if (lastRaw != NONE && (raw < lastRaw || raw - lastRaw > JUMP_US)) reset()
        lastOut = peek(raw)
        val repeat = lastRaw != NONE && raw - lastRaw < SAME_US
        if (afterRepeat) room = step()?.let { raw - lastRaw > it + it / 2 } ?: false
        afterRepeat = repeat
        raws[n % WINDOW] = raw
        n++
        lastRaw = raw
    }

    /** Mean time between frames over the window, repeats counted; null until it is known. */
    private fun step(): Long? {
        if (n < MIN_FRAMES) return null
        val k = minOf(n, WINDOW)
        val s = (raws[(n - 1) % WINDOW] - raws[(n - k) % WINDOW]) / (k - 1)
        return s.takeIf { it in 8_000L..70_000L }
    }

    companion object {
        private const val NONE = Long.MIN_VALUE
        /** Vikram's repeats differ by 0 or 11 us. */
        private const val SAME_US = 2_000L
        private const val JUMP_US = 500_000L
        private const val WINDOW = 48
        private const val MIN_FRAMES = 12
    }
}
