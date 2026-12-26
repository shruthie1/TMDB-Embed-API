package com.chitram.app.resolve

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.Call
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request

/**
 * Does a row's first media segment answer? The server twin is segmentStatus
 * (providers/multimovies.js); MultiMoviesResolver and the player's pre-check
 * (PreCheck) both use [status].
 *
 * VidBolt on O.M 1384528 (2026-12-19): master and variant answer 200, every
 * segment answers 403, from the VM, the laptop and the phone alike.
 */
object FirstSegment {
    enum class Verdict { OK, REFUSED, UNKNOWN }
    data class Result(val verdict: Verdict, val code: Int? = null, val note: String = "")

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

    /** [code] as a verdict: 2xx OK, 403/404/410 REFUSED, anything else (or none) UNKNOWN. */
    fun verdictOf(code: Int?): Result = when {
        code == null -> Result(Verdict.UNKNOWN, null, "no segment")
        code in 200..299 -> Result(Verdict.OK, code)
        code in REFUSED_CODES -> Result(Verdict.REFUSED, code)
        else -> Result(Verdict.UNKNOWN, code)
    }

    /**
     * Blocking. [url] is a master or a media playlist. A master's start rung
     * ([MasterPlaylist.startVariant] under [StartCap.START_BPS], the one the
     * player loads first) is checked. A master that does not answer 2xx is
     * UNKNOWN: a playlist error is a stale link, handled by FailPolicy as before.
     */
    fun check(client: OkHttpClient, url: String, deadlineMs: Long = Long.MAX_VALUE): Result {
        fun call(u: String, range: Boolean): Call = bounded(client.newCall(Request.Builder().url(u).apply { if (range) header("Range", "bytes=0-15") }.build()), deadlineMs)
        val m = call(url, false)
        val variant: String = try {
            m.execute().use { r ->
                if (!r.isSuccessful) return Result(Verdict.UNKNOWN, r.code, "master")
                val text = r.body?.string() ?: return Result(Verdict.UNKNOWN, null, "empty master")
                if (!MasterPlaylist.isMaster(text)) {
                    // Already a media playlist: its first segment.
                    val seg = text.lineSequence().map { it.trim() }.firstOrNull { it.isNotEmpty() && !it.startsWith("#") }
                        ?: return Result(Verdict.UNKNOWN, null, "no segment")
                    val c = call(Hls.resolve(seg, r.request.url.toString()), true)
                    return try { verdictOf(c.execute().use { it.code }) } finally { c.cancel() }
                }
                val start = MasterPlaylist.startVariant(MasterPlaylist.variants(text), StartCap.START_BPS)
                    ?: return Result(Verdict.UNKNOWN, null, "no variant")
                r.request.url.resolve(start.uri)?.toString() ?: return Result(Verdict.UNKNOWN, null, "bad variant")
            }
        } finally { m.cancel() }
        return verdictOf(status(::call, variant))
    }

    /**
     * [check] with a hard cap of [capMs]: no answer in time, a network or TLS
     * failure, is UNKNOWN (never "dead": only an answer proves that).
     */
    suspend fun probe(client: OkHttpClient, url: String, capMs: Long): Result {
        if (url.toHttpUrlOrNull() == null) return Result(Verdict.UNKNOWN, null, "bad url")
        return try {
            val deadline = System.currentTimeMillis() + capMs
            withTimeoutOrNull(capMs + 250) { runInterruptible(Dispatchers.IO) { check(client, url, deadline) } } ?: Result(Verdict.UNKNOWN, null, "timeout ${capMs}ms")
        } catch (e: Exception) {
            if (e is kotlinx.coroutines.CancellationException) throw e
            Result(Verdict.UNKNOWN, null, e.javaClass.simpleName)
        }
    }
}
