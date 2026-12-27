package com.chitram.app.resolve.shared

import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/**
 * Shared provider part (resolve/shared): one link's stable identity across re-resolves. Moved
 * from MultiMoviesResolver.unwrap / masterKey (2026-12-26); server twin
 * lib/providers/shared/sourceKey.js (which keeps the host + path plain, not hashed).
 */
object SourceKey {
    private val ENCODE_ID = Regex("""/(\d{10,})_""")

    /** A url's inner target: `?<query>=` wrappers decoded, up to [depth] deep. */
    fun unwrap(url: String, query: String = "url", depth: Int = 3): String {
        var u = url
        repeat(depth) {
            val inner = u.toHttpUrlOrNull()?.queryParameter(query)?.takeIf { it.startsWith("http") } ?: return u
            u = inner
        }
        return u
    }

    /**
     * The encode id when the url names one, else a hash of the inner host and
     * path (the query holds rotating signatures and keys).
     */
    fun of(url: String, pattern: Regex = ENCODE_ID): String {
        val inner = unwrap(url)
        pattern.find(inner)?.let { return it.groupValues[1] }
        val h = inner.toHttpUrlOrNull()
        val stem = if (h != null) h.host + h.encodedPath else inner.substringBefore('?')
        val d = java.security.MessageDigest.getInstance("SHA-1").digest(stem.toByteArray())
        return d.take(5).joinToString("") { "%02x".format(it) }
    }
}
