package com.chitram.app.resolve

/**
 * vaplayer segments (2026-12-20 review, 1384528): every HLS segment answers 200
 * `image/jpeg` and is a whole JPEG (FF D8 ... FF D9, 139160 bytes in the sample)
 * with the MPEG-TS stream after it (first sync 0x47 at 139162). media3 1.5.1 looks
 * for the TS sync only in the first 940 bytes and fails CONTAINER_MALFORMED. The
 * host ignores Range. hls.js scans for the sync, so the web could play it.
 *
 * [skip] finds where the TS starts: the first offset where 0x47 repeats at the
 * 188-byte packet stride ([CHECK_PACKETS] packets when they fit, never fewer than
 * [MIN_PACKETS]). The JPEG holds stray 0x47 bytes (543 in the sample), so one
 * sync byte proves nothing.
 */
object DisguisedTs {
    const val PACKET = 188
    const val MIN_PACKETS = 3
    const val CHECK_PACKETS = 5
    /** Bytes read to look for the sync: the sampled JPEG was 136 KB, the whole segment 492 KB. */
    const val SCAN_MAX = 2L * 1024 * 1024
    private const val SYNC = 0x47.toByte()

    fun jpegPrefixed(b: ByteArray, size: Int = b.size): Boolean =
        size >= 2 && b[0] == 0xFF.toByte() && b[1] == 0xD8.toByte()

    /** Bytes to drop before the TS stream; 0 when the body has no JPEG prefix or no TS after it. */
    fun skip(b: ByteArray, size: Int = b.size): Int {
        if (!jpegPrefixed(b, size)) return 0
        var i = 2
        while (i + (MIN_PACKETS - 1) * PACKET < size) {
            if (b[i] == SYNC && synced(b, size, i)) return i
            i++
        }
        return 0
    }

    private fun synced(b: ByteArray, size: Int, at: Int): Boolean {
        var n = 0
        var p = at
        while (n < CHECK_PACKETS && p < size) {
            if (b[p] != SYNC) return false
            n++
            p += PACKET
        }
        return n >= MIN_PACKETS
    }
}
