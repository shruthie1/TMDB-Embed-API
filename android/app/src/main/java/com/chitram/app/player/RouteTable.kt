package com.chitram.app.player

import com.chitram.app.BuildConfig
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

/**
 * The per-provider proxy/direct table. Written in one place only:
 * lib/routing/providerRoutes.js. The server serves the effective table as
 * `routes` in /api/resolve-config; [BAKED] is the generated copy
 * (lib/routing/provider-routes.generated.json, BuildConfig.PROVIDER_ROUTES).
 * [merge] applies a fetched `routes` block per provider the way the server's
 * routeConfig applies a remote override: a word replaces web/apk (a surface
 * word, off or device, is kept as it is and never means proxy), a given hostPatterns or hosts
 * replaces the baked list. A provider the fetched block does not name keeps its
 * baked row.
 */
data class RouteTable(val providers: Map<String, Rule>) {
    data class Pattern(val re: String, val web: String, val apk: String)
    data class Host(val web: String, val apk: String)
    data class Rule(
        val web: String = PROXY,
        val apk: String = DIRECT,
        val proxyReason: String? = null,
        val checkedAt: String? = null,
        val hostPatterns: List<Pattern> = emptyList(),
        val hosts: Map<String, Host> = emptyMap(),
        /** Selfheal E: this provider's segment read timeout (ms), or null for the app default. */
        val segmentTimeoutMs: Long? = null,
    )

    /**
     * Selfheal E (2026-12-19): OneTouchTV's uncached segments take about 30 s,
     * so a 20 s cut-off called it dead. The server table sets 35000 for it.
     * Null when the table does not name one; clamped to 5..120 s.
     */
    fun segmentTimeoutMs(provider: String?): Long? =
        providers[provider.orEmpty().lowercase()]?.segmentTimeoutMs?.coerceIn(SEGMENT_MIN_MS, SEGMENT_MAX_MS)

    /**
     * The APK route for [host] (as the server's routeFor): a matching host pattern,
     * then the longest matching host suffix, then the provider's word. A provider
     * not in the table: direct (the server's default for the APK).
     */
    fun apk(provider: String?, host: String?): String {
        val r = providers[provider.orEmpty().lowercase()] ?: return DIRECT
        val h = host.orEmpty().lowercase()
        if (h.isNotEmpty()) {
            r.hostPatterns.firstOrNull { p -> regex(p.re)?.containsMatchIn(h) == true }?.let { return it.apk }
            r.hosts.filterKeys { h == it || h.endsWith(".$it") }.maxByOrNull { it.key.length }?.let { return it.value.apk }
        }
        return r.apk
    }

    fun merge(fetched: JsonObject?): RouteTable {
        if (fetched == null) return this
        val out = providers.toMutableMap()
        for ((name, v) in fetched) {
            val o = v as? JsonObject ?: continue
            val p = name.lowercase()
            val base = out[p] ?: Rule()
            out[p] = base.copy(
                web = o.surfaceOrRoute("web") ?: base.web,
                apk = o.surfaceOrRoute("apk") ?: base.apk,
                proxyReason = o.text("proxyReason") ?: base.proxyReason,
                checkedAt = o.text("checkedAt") ?: base.checkedAt,
                hostPatterns = (o["hostPatterns"] as? JsonArray)?.let { patterns(it, base) } ?: base.hostPatterns,
                hosts = (o["hosts"] as? JsonObject)?.let { hosts(it, base) } ?: base.hosts,
                segmentTimeoutMs = o.millis("segmentTimeoutMs") ?: base.segmentTimeoutMs,
            )
        }
        return RouteTable(out)
    }

    companion object {
        const val DIRECT = "direct"
        const val PROXY = "proxy"
        private const val RE_MAX = 200
        const val SEGMENT_MIN_MS = 5_000L
        const val SEGMENT_MAX_MS = 120_000L
        private val json = Json { ignoreUnknownKeys = true; isLenient = true }
        private val compiled = java.util.concurrent.ConcurrentHashMap<String, Regex>()
        private val bad = java.util.Collections.newSetFromMap(java.util.concurrent.ConcurrentHashMap<String, Boolean>())

        /** Generated from the server table at build time. Unreadable: empty (every row direct, proxy fallback). */
        val BAKED: RouteTable by lazy { parseBaked(BuildConfig.PROVIDER_ROUTES) }

        fun parseBaked(text: String): RouteTable = runCatching {
            RouteTable(emptyMap()).merge((json.parseToJsonElement(text) as JsonObject)["routes"] as? JsonObject)
        }.getOrDefault(RouteTable(emptyMap()))

        private fun regex(re: String): Regex? {
            if (re.length > RE_MAX || re in bad) return null
            compiled[re]?.let { return it }
            return runCatching { Regex(re) }.getOrNull()?.also { compiled[re] = it } ?: run { bad += re; null }
        }

        private fun JsonObject.text(k: String): String? = (this[k] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull?.takeIf { it.isNotBlank() }
        private fun JsonObject.millis(k: String): Long? =
            (this[k] as? JsonPrimitive)?.takeIf { !it.isString }?.contentOrNull?.toDoubleOrNull()?.takeIf { it > 0 }?.toLong()
        private val SURFACE = mapOf("off" to "off", "none" to "off", "device" to "device", "on-device" to "device")
        /** Provider level: direct, proxy, off or device (server code words none / on-device too); else null. */
        private fun JsonObject.surfaceOrRoute(k: String): String? = word(k) ?: text(k)?.lowercase()?.let { SURFACE[it] }
        /** direct / proxy only; anything else is null. */
        private fun JsonObject.word(k: String): String? = text(k)?.lowercase()?.takeIf { it == DIRECT || it == PROXY }
        /** Inside a host entry: invalid keeps [fallback], missing is proxy (server entryWord). */
        private fun JsonObject.entryWord(k: String, fallback: String): String =
            if (this[k] == null) PROXY else word(k) ?: fallback

        private fun patterns(a: JsonArray, base: Rule): List<Pattern> = a.mapNotNull { e ->
            val o = e as? JsonObject ?: return@mapNotNull null
            val re = o.text("re")?.takeIf { regex(it) != null } ?: return@mapNotNull null
            Pattern(re, o.entryWord("web", base.web), o.entryWord("apk", base.apk))
        }

        private fun hosts(o: JsonObject, base: Rule): Map<String, Host> = o.mapNotNull { (h, v) ->
            val e = v as? JsonObject ?: return@mapNotNull null
            val k = h.lowercase()
            val b = base.hosts[k]
            k to Host(e.entryWord("web", b?.web ?: base.web), e.entryWord("apk", b?.apk ?: base.apk))
        }.toMap()
    }
}
