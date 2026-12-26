package com.chitram.app.resolve

import okhttp3.Call
import okhttp3.Callback
import okhttp3.Request
import okhttp3.Response
import okio.Timeout
import java.io.IOException
import java.util.concurrent.TimeUnit

/**
 * Phone 1.2.108 (2026-12-26): while the player started a row, 17 checks went to the
 * same host and shared its link. From play() to the first frame the playing host is
 * held: a check (FirstSegment.bounded) to it waits for the frame, up to its own deadline.
 * A check that runs out reads as "no answer" (unknown), so its row stays as it was. The
 * player's own loads are never held. [MAX_MS] bounds a hold nobody released.
 */
object HostHold {
    const val MAX_MS = 45_000L
    private val lock = Object()
    private var host: String? = null
    private var until = 0L

    fun hold(h: String?) = synchronized(lock) { host = h?.lowercase(); until = System.currentTimeMillis() + MAX_MS; lock.notifyAll() }
    fun release() = synchronized(lock) { host = null; lock.notifyAll() }
    fun held(h: String): Boolean = synchronized(lock) { host != null && host == h.lowercase() && System.currentTimeMillis() < until }

    /** Blocks while [h] is held, up to [deadlineMs]. True when the call may go. */
    fun await(h: String, deadlineMs: Long): Boolean = synchronized(lock) {
        while (host != null && host == h.lowercase()) {
            val now = System.currentTimeMillis()
            val stop = minOf(until, deadlineMs)
            if (now >= until) return true
            if (now >= deadlineMs) return false
            lock.wait(stop - now)
        }
        true
    }

    /** [c] whose execute waits out a hold of its host first; the deadline covers the wait. */
    fun gate(c: Call, deadlineMs: Long): Call = Gated(c, deadlineMs)

    private class Gated(private val c: Call, private val deadlineMs: Long) : Call by c {
        private fun pass() {
            val h = c.request().url.host
            if (!held(h)) return
            val t0 = System.currentTimeMillis()
            val go = try { await(h, deadlineMs) } catch (_: InterruptedException) { Thread.currentThread().interrupt(); false }
            if (!go) { c.cancel(); throw IOException("held: $h is starting the film (${System.currentTimeMillis() - t0}ms)") }
            val left = deadlineMs - System.currentTimeMillis()
            if (left <= 0) { c.cancel(); throw IOException("held: no time left") }
            if (deadlineMs != Long.MAX_VALUE) c.timeout().timeout(left, TimeUnit.MILLISECONDS)
        }
        override fun execute(): Response { pass(); return c.execute() }
        override fun enqueue(responseCallback: Callback) {
            if (!held(c.request().url.host)) return c.enqueue(responseCallback)
            Thread {
                try { pass(); c.enqueue(responseCallback) } catch (e: IOException) { responseCallback.onFailure(this, e) }
            }.apply { isDaemon = true }.start()
        }
        override fun clone(): Call = Gated(c.clone(), deadlineMs)
        override fun request(): Request = c.request()
        override fun timeout(): Timeout = c.timeout()
    }
}
