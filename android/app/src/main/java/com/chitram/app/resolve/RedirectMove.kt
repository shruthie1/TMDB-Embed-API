package com.chitram.app.resolve

import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/**
 * Twin of the server's lib/selfheal/redirectMove.js: a 301/302/307/308 from a
 * configured base is a move CANDIDATE only. 2026-12-23 hdplay4u.tv began
 * answering 301 to hdplay4u.net (same path), and the APK refused it.
 *
 * A candidate is https, a public host without port or credentials, on the
 * SAME path and query, with the same registrable brand label under a
 * different single-label suffix or subdomain (OkHttp's public suffix list).
 * A multi-label or private suffix (co.uk, pages.dev) is refused. The caller
 * follows one hop and adopts it only after its own title proof passes there.
 */
object RedirectMove {
    data class Move(val to: String, val status: Int, val origin: String? = null, val refused: String? = null)

    private val STATUS = setOf(301, 302, 307, 308)

    /** null: not a move redirect (or same host). Else a candidate (`origin`) or a refusal (`refused`). */
    fun candidate(requestUrl: String, status: Int, location: String?): Move? {
        if (status !in STATUS || location.isNullOrBlank()) return null
        val from = requestUrl.toHttpUrlOrNull() ?: return null
        val to = from.resolve(location) ?: return null
        if (to.host.equals(from.host, ignoreCase = true) && to.port == from.port) return null
        val out = Move(to.host.lowercase(), status)
        if (!to.isHttps) return out.copy(refused = "not https")
        if (to.username.isNotEmpty() || to.password.isNotEmpty() || to.port != 443 || to.host.endsWith('.') || !publicHost(to.host))
            return out.copy(refused = "not a public origin")
        if (to.encodedPath != from.encodedPath || to.encodedQuery != from.encodedQuery) return out.copy(refused = "different path")
        val a = brand(from.host); val b = brand(to.host)
        if (a == null || b == null || a.first != b.first) return out.copy(refused = "different brand")
        if (a.second.contains('.') || b.second.contains('.')) return out.copy(refused = "shared or multi-label suffix")
        return out.copy(origin = "https://${to.host.lowercase()}")
    }

    /** "HTTP 301 moved to <host>[, needs approval (<why>)]": the server's classify.js reads it as moved. */
    fun describe(m: Move): String = "HTTP ${m.status} moved to ${m.to}" + (m.refused?.let { ", needs approval ($it)" } ?: "")

    /** (brand label, public suffix) from the public suffix list, or null. */
    internal fun brand(host: String): Pair<String, String>? {
        val top = "https://$host/".toHttpUrlOrNull()?.topPrivateDomain()?.lowercase() ?: return null
        val dot = top.indexOf('.')
        if (dot <= 0 || dot == top.length - 1) return null
        return top.substring(0, dot) to top.substring(dot + 1)
    }

    private fun publicHost(host: String): Boolean {
        val h = host.lowercase()
        return h.contains('.') && !Regex("[0-9.]+").matches(h) && !h.contains(':') && h != "localhost" &&
            listOf(".localhost", ".local", ".internal", ".lan").none(h::endsWith)
    }
}
