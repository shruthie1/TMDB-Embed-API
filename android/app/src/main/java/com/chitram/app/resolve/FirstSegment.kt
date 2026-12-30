package com.chitram.app.resolve

import okhttp3.Call

/**
 * Does a row's first media segment answer? The engine's phased run (PhasedRun)
 * uses [status]; the start race and the engine use [bounded].
 *
 * VidBolt on O.M 1384528 (2026-12-19): master and variant answer 200, every
 * segment answers 403, from the VM, the laptop and the phone alike.
 */
object FirstSegment {
    /** A segment answering one of these is refused by its origin: nothing on our side fixes it. */
    val REFUSED_CODES = setOf(403, 404, 410)

    /**
     * Blocking. The variant's HTTP code when it is not 2xx; else the code of its
     * first segment, asked with `Range: bytes=0-15`; null when the playlist lists
     * no segment. The variant is read only as far as its first URI (relay
     * variants are 0.5-1.2 MB). [call] builds a call with the row's headers.
     * Throws on a network failure (no answer).
     */
    fun status(call: (url: String, range: Boolean) -> Call, variantUrl: String): Int? {
        val v = call(variantUrl, false)
        try {
            v.execute().use { r ->
                if (!r.isSuccessful) return r.code
                val src = r.body?.source() ?: return null
                var seg: String? = null
                var n = 0
                while (seg == null && n++ < 5000) {
                    val line = src.readUtf8Line() ?: break
                    val t = line.trim()
                    if (t.isNotEmpty() && !t.startsWith("#")) seg = t
                }
                val s = seg ?: return null
                val base = r.request.url.toString()
                val c = call(Hls.resolve(s, base), true)
                try { return c.execute().use { it.code } } finally { c.cancel() }
            }
        } finally { v.cancel() }
    }

    /**
     * [c] with an OkHttp call timeout of the time left until [deadlineMs]
     * (System.currentTimeMillis). A blocking socket read ignores thread interrupts,
     * so a coroutine timeout alone does not stop it (a 5 s hang held a 400 ms cap).
     */
    fun bounded(c: Call, deadlineMs: Long): Call {
        val left = deadlineMs - System.currentTimeMillis()
        if (left <= 0) { c.cancel(); return c }
        c.timeout().timeout(left, java.util.concurrent.TimeUnit.MILLISECONDS)
        // A check to the host the player is starting waits for its first frame (HostHold).
        return HostHold.gate(c, deadlineMs)
    }
}
