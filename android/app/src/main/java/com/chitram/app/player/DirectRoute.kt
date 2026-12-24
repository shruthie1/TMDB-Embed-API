package com.chitram.app.player

import com.chitram.app.data.Source
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/**
 * APK direct-vs-proxy decision for one backend row (owner rules 2026-11-21 and
 * 2026-12-19: proxy only for providers that do not support direct play).
 *
 * Every row plays direct first: the server's `directUrl` + `directHeaders`, or
 * the upstream inside its proxied `url` ([unwrap]), unless the server marked it
 * `route.proxyOnly` or the route table says proxy for its host ([proxyOnly]). It
 * plays from the upstream with those headers (StreamInterceptor on the
 * OkHttp data source). If it fails before the first frame, the SAME row is
 * retried once through its proxied `url` before FailPolicy runs (refresh,
 * device twin, failover). A row that failed direct stays on the proxy for the
 * rest of the session.
 */
object DirectRoute {
    /** Longest a direct play may go without a first frame, as before. */
    const val FIRST_FRAME_MS = 10_000L
    /**
     * A direct play with no media segment finished by now goes to the proxy at
     * once. Measured 2026-11-22 (phone + emulator, 11 direct starts that framed):
     * first segment done 1.6-5.7 s after play for 9 of them, 7.4 and 8.0 s for the
     * other two; proxied rows 1.9-3.3 s. Krack direct (img.rousav.tech): no segment
     * by 8.8 s, frame only after the 10 s fallback. 4 s would have sent 6 of the 11
     * good direct starts to the proxy.
     */
    const val FIRST_SEGMENT_MS = 6_000L

    /**
     * The no-frame check at [elapsedMs] after play: the reason to fall back to the
     * proxy, or null to keep waiting. No segment by [FIRST_SEGMENT_MS] and no byte
     * for [idleMs] >= [FIRST_SEGMENT_MS] (gap 6.3): fall back; no frame by
     * [FIRST_FRAME_MS]: fall back, as before.
     */
    fun stallReason(elapsedMs: Long, framed: Boolean, segmentLoaded: Boolean, idleMs: Long = elapsedMs, progressive: Boolean = false): String? = when {
        framed -> null
        // 1.2.54: a progressive file still downloading its moov is not stalled; the proxy
        // would restart the same download. Bytes stopped, or 45 s: fall back as before.
        progressive && elapsedMs >= PlayPolicy.SWITCH_FLOWING_MAX_MS -> "no-first-frame-45s"
        progressive && elapsedMs >= FIRST_FRAME_MS && idleMs < PlayPolicy.SWITCH_FLOW_GAP_MS -> null
        elapsedMs >= FIRST_FRAME_MS -> "no-first-frame-10s"
        // Gap 6.3: slow 2G still sending the first segment is not a stall; only a 6 s byte silence is.
        elapsedMs >= FIRST_SEGMENT_MS && !segmentLoaded && idleMs >= FIRST_SEGMENT_MS -> "no-first-segment-6s"
        else -> null
    }

    /** Identity of a row across its direct and proxied forms. */
    fun key(s: Source): String = "${s.id}|${s.directUrl.orEmpty()}"

    fun isDirect(s: Source?): Boolean = s?.proxyUrl != null

    /** The form to play: direct when allowed and not failed before, else [s] unchanged. */
    fun forPlay(s: Source, directFailed: Set<String>): Source {
        val d = s.directUrl
        if (d.isNullOrEmpty() || s.onDevice != null || s.proxyUrl != null || key(s) in directFailed || certBlocked(s.provider, d)) return s
        return s.copy(url = d, headers = s.directHeaders, proxyUrl = s.url)
    }

    /**
     * Certificate failures (Fire TV clock 17 days behind, 2026-12-24: "Chain
     * validation failed", "Trust anchor"). Certificate checks are never relaxed.
     * A direct row that fails its check goes to its proxy at once (or the next
     * row), and every direct row of that provider on that host skips the direct
     * try for the rest of the session (process).
     */
    private val certFailed: MutableSet<String> = java.util.concurrent.ConcurrentHashMap.newKeySet()

    private fun certKey(provider: String?, url: String?) = "${provider.orEmpty().lowercase()}|${host(url).lowercase()}"

    fun noteCertFailed(provider: String?, url: String?) { if (host(url) != "?") certFailed += certKey(provider, url) }

    /**
     * F5: a failure on a segment or key host blocks that host and the row's own
     * direct host, so the row's next direct try (forPlay keys on directUrl) is skipped.
     */
    fun noteCertFailed(s: Source, failingUrl: String?) {
        noteCertFailed(s.provider, failingUrl)
        noteCertFailed(s.provider, s.directUrl)
    }

    fun certBlocked(provider: String?, url: String?): Boolean = certKey(provider, url) in certFailed

    internal fun resetCertForTest() = certFailed.clear()

    /** The proxied form of a row playing direct; [s] itself when it is not. */
    fun proxyOf(s: Source): Source {
        val p = s.proxyUrl ?: return s
        return s.copy(url = p, headers = emptyMap(), proxyUrl = null)
    }

    /**
     * Retry the same row via proxy: only a direct play that never reached a frame,
     * and only while the VM (the proxy) is up (gap 6.4); else the normal failover.
     * Kept for no answer at all (connect, TLS, timeout, reset): the phone's route to
     * the origin failed and the VM's may not. Not for [segmentRefused]: the origin
     * answered 403/404/410, and the proxy asks that same origin (O.M 1384528: VM
     * ts-proxy 403 too, 10 s lost on each try).
     */
    fun shouldFallBack(s: Source?, framed: Boolean, vmUp: Boolean = true, segmentRefused: Boolean = false): Boolean =
        isDirect(s) && !framed && vmUp && !segmentRefused

    /**
     * The no-first-frame check ([stallReason]). [playing] is `current` now, which recordAudio
     * may have replaced with a copy, so the row is matched by [key], not identity.
     */
    fun timerShouldFallBack(playing: Source?, started: Source, framedThisPlay: Boolean, vmUp: Boolean = true): Boolean =
        playing != null && key(playing) == key(started) && isDirect(playing) && !framedThisPlay && vmUp

    /**
     * On-device merge (re-review m-B): the failed request went to the donor's
     * host, not the picture's, so the donor is at fault and pairFailed should run
     * before any proxy retry of the picture. Unknown or shared host: false.
     */
    fun donorAtFault(failedUri: String?, playing: Source?, donor: Source?): Boolean {
        if (failedUri == null || playing == null || donor == null) return false
        val h = host(failedUri)
        if (h == "?" || h == host(playing.url)) return false
        // The donor plays from its pairAudio url only, never its directUrl (m-C).
        return h == host(donor.url)
    }

    /**
     * Owner rule 2026-12-19: "avoid proxy wherever it's possible. Proxy is just for
     * some providers who just don't support directly." Which provider hosts the APK
     * never plays direct comes from the one server table
     * (lib/routing/providerRoutes.js): the fetched config's `routes`, else the
     * generated copy baked in at build time ([RouteTable.BAKED]). App points this
     * at the ResolveConfigStore; tests may replace it.
     */
    @Volatile var table: () -> RouteTable = { RouteTable.BAKED }

    /** True when the table routes [provider] on [url]'s host through the proxy for the APK. */
    fun proxyOnly(provider: String?, url: String?, routes: RouteTable = table()): Boolean {
        val h = host(url)
        return routes.apk(provider, if (h == "?") "" else h) == RouteTable.PROXY
    }

    /** Wrapper params that change nothing the APK needs: codecs= is a CODECS hint MasterCodecs adds itself. */
    private val UNWRAP_PARAMS = setOf("url", "headers", "codecs")

    /**
     * The upstream url and headers inside this server's own proxy wrapper
     * (`/m3u8-proxy?url=&headers=` or `/ts-proxy?url=&headers=`, any host, as
     * proxyServer.extractOriginalUrl). Null for anything else, and for a wrapper
     * with any other param (hybrid `rebase`/`pts`, ts-proxy range options): those
     * need the VM. A server that predates directUrl on every row still lets the
     * APK go direct this way.
     */
    fun unwrap(proxied: String?): Pair<String, Map<String, String>>? {
        val u = proxied?.toHttpUrlOrNull() ?: return null
        val last = u.pathSegments.lastOrNull()
        if (last != "m3u8-proxy" && last != "ts-proxy") return null
        if (u.queryParameterNames.any { it !in UNWRAP_PARAMS }) return null
        val inner = u.queryParameter("url")?.takeIf { it.startsWith("https://") || it.startsWith("http://") } ?: return null
        if (inner.toHttpUrlOrNull() == null) return null
        val headers = runCatching {
            com.chitram.app.data.Api.json.parseToJsonElement(u.queryParameter("headers") ?: "{}").jsonObject
                .mapNotNull { (k, v) -> (v as? JsonPrimitive)?.content?.let { k to it } }.toMap()
        }.getOrDefault(emptyMap())
        return inner to headers
    }

    /**
     * The direct form of a parsed row: the server's directUrl + directHeaders, else
     * the upstream inside the proxy wrapper. Null when the server marked the row
     * proxy-only (`route.proxyOnly`, measured) or the route table does ([proxyOnly]).
     */
    fun directOf(provider: String?, url: String, serverDirect: String?, serverHeaders: Map<String, String>, serverProxyOnly: Boolean): Pair<String, Map<String, String>>? {
        if (serverProxyOnly) return null
        val d = serverDirect?.takeIf { it.isNotBlank() }?.let { it to serverHeaders } ?: unwrap(url) ?: return null
        return d.takeIf { !proxyOnly(provider, it.first) }
    }

    /**
     * A media segment answered [code] on a direct play before its first frame. 403:
     * the SAME row once via the proxy (a token bound to the resolving IP, or a host
     * that refuses this network). 404/410, or a row the VM itself saw refused
     * (server byteCheck, [Source.bytesRefused]): the proxy asks the same origin, so
     * no proxy try (O.M 1384528, VidBolt: VM ts-proxy 403 too).
     */
    fun refusedFallsBack(s: Source?, framed: Boolean, vmUp: Boolean, code: Int?): Boolean =
        code == 403 && shouldFallBack(s, framed, vmUp, segmentRefused = s?.bytesRefused == true)

    fun host(url: String?): String = runCatching { java.net.URI(url).host }.getOrNull() ?: "?"

    /** One greppable line per decision: `[route] apk <event> provider=.. host=..`. */
    fun logLine(event: String, s: Source, extra: String = ""): String =
        "[route] apk $event provider=${s.provider} host=${host(s.directUrl ?: s.url)}" + if (extra.isEmpty()) "" else " $extra"
}
