package com.chitram.app.engine

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/**
 * Engine 3 `hosts.relays` / `hosts.badHostMs` (engine3 SPEC 2.5): the same master path asked
 * on relay hosts, bad hosts skipped for a while, the last good host first. Twin of Node
 * lib/media/relayHosts.js. The one copy of the host order rules: HubcloudResolver's
 * hostOrder / hostWorked / hostFailed call [order], [markGood] and [markBad] (fault 6).
 *
 * The engine's state lives in [Capabilities.State] (one per record id, per engine instance;
 * map of 64, engine time EngineDeps.now in ms).
 */
object RelayHosts {
    /**
     * Host health kept between titles: host origin -> until (in the caller's clock), and the
     * last good host. The engine keeps one per record ([Capabilities.State]); HubcloudResolver
     * keeps its own (fault 6: one copy of the host order rules).
     */
    open class Book {
        /** host origin -> until; at most [BAD_MAX] (or the caller's max). */
        val badHosts = LinkedHashMap<String, Long>()
        @Volatile var lastGood: String? = null
    }

    const val BAD_MAX = 64
    const val DEFAULT_BAD_MS = 43_200_000L

    /** The public https origin of [u] (no user, no port but 443), or null. Lexical check only; the guard runs at connect. */
    fun publicOrigin(u: String?): String? {
        val x = u?.toHttpUrlOrNull() ?: return null
        if (!x.isHttps || x.username.isNotEmpty() || x.password.isNotEmpty() || x.port != 443) return null
        val h = x.host.lowercase()
        if (!h.contains('.') || Regex("[0-9.]+").matches(h) || h.contains(':') || h == "localhost" || h.endsWith('.') ||
            listOf(".localhost", ".local", ".internal", ".lan", ".home").any(h::endsWith)) return null
        return "https://$h"
    }

    /**
     * Relays from an answer: each string value that is its own public https origin, or that
     * origin plus "/"; duplicates dropped; the first [max] kept.
     */
    fun relayOrigins(list: JsonElement?, max: Int): List<String> {
        val out = ArrayList<String>()
        for (v in (list as? JsonArray).orEmpty()) {
            val s = (v as? JsonPrimitive)?.takeIf { it.isString }?.content ?: continue
            val o = publicOrigin(s) ?: continue
            if (s != o && s != "$o/") continue
            if (o !in out) out += o
            if (out.size >= max) break
        }
        return out
    }

    /** Origin (scheme://host[:port]) of [u] as written by OkHttp, or null. */
    fun originOf(u: String): String? {
        val x = u.toHttpUrlOrNull() ?: return null
        return if (x.port == okhttp3.HttpUrl.defaultPort(x.scheme)) "${x.scheme}://${x.host}" else "${x.scheme}://${x.host}:${x.port}"
    }

    /** host + path + query of [masterUrl]. */
    fun on(host: String, masterUrl: String): String {
        val x = masterUrl.toHttpUrlOrNull() ?: return masterUrl
        return host + x.encodedPath + (x.encodedQuery?.let { "?$it" } ?: "")
    }

    /**
     * The hosts to ask for [masterUrl]: its own origin, then the relays without it. Hosts marked
     * bad are dropped (an expired mark is not bad); none left = all, in that order; the last good
     * host goes first when it is in the list.
     */
    fun hostOrder(state: Book, masterUrl: String, relays: List<String>, now: Long): List<String> {
        val own = originOf(masterUrl) ?: return emptyList()
        return order(state, listOf(own) + relays, now)
    }

    /** [hosts] (duplicates dropped) by the same rule: bad ones dropped unless all are, the last good first. */
    fun order(state: Book, hosts0: List<String>, now: Long): List<String> {
        val hosts = hosts0.distinct()
        synchronized(state) {
            val healthy = hosts.filter { (state.badHosts[it] ?: Long.MIN_VALUE) <= now }
            val list = healthy.ifEmpty { hosts }
            val good = state.lastGood
            return if (good != null && good in list) listOf(good) + (list - good) else list
        }
    }

    /** A playlist: status 200 and text that starts with #EXTM3U after a BOM and leading whitespace. */
    fun isPlaylist(text: String): Boolean = text.removePrefix("\uFEFF").trimStart().startsWith("#EXTM3U")

    /** The host answered a playlist: unmarked; last good when the final URL has its origin. */
    fun markGood(state: Book, host: String, finalUrl: String = host) = synchronized(state) {
        state.badHosts.remove(host)
        if (finalUrl == host || originOf(finalUrl) == host) state.lastGood = host
    }

    /**
     * The host failed: marked bad for [ms] (map of 64, oldest dropped), or until the later end
     * already set (SPEC 10 R8: a repeat mark never shortens); last good cleared when it is that host
     * and [clearGood]. [ms] is in the unit of [now]. [max]: the map size (HubcloudResolver keeps 32).
     */
    fun markBad(state: Book, host: String, ms: Long, now: Long, max: Int = BAD_MAX, clearGood: Boolean = true) = synchronized(state) {
        val had = state.badHosts.remove(host)
        if (state.badHosts.size >= max) state.badHosts.remove(state.badHosts.keys.first())
        state.badHosts[host] = maxOf(now + ms, had ?: Long.MIN_VALUE)
        if (clearGood && state.lastGood == host) state.lastGood = null
    }
}
