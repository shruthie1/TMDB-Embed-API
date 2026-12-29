package com.chitram.app.engine

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody

/**
 * media.route.inlinePlaylist on the device (twin of the server's lib/media/routes/inlineRoute.js):
 * a playlist the answer gives as text is kept in memory and served from the app's own OkHttp
 * stack at [HOST], so the row plays with no server. Every OkHttp client the app builds from
 * Api.buildClient carries [Interceptor]; a request to [HOST] never leaves the device (the name
 * ends in the reserved `.invalid`, so a client without the interceptor fails at DNS, never
 * reaching another host).
 *
 * Same rules as the server route: the text must be a playlist whose every uri is absolute
 * https; scope, variant and name rules; 30 minutes per text, at most 40 kept, 4 MB each.
 * On the device also at most [MAX_TOTAL_CHARS] in all (review rev-app 7): the oldest texts go first.
 * The title the player holds ([hold]: playing or paused, its master and variants) is never evicted
 * and never expires while held (rev-app recheck 4). A read by anyone else (a tag probe, the cast
 * proxy) changes nothing.
 */
object InlinePlaylists {
    const val HOST = "inline.chitram.invalid"
    private const val PATH = "/media/inline/"
    private const val KEEP_MS = 30 * 60 * 1000L
    private const val MAX_KEPT = 40
    private const val MAX_BYTES = 4 * 1024 * 1024
    /** All kept texts together, in chars (UTF-16 in memory: about 32 MB at most). */
    const val MAX_TOTAL_CHARS = 4L * MAX_BYTES
    private val SCOPE = Regex("^[a-z][a-z0-9-]{0,39}$")
    private val VARIANT = Regex("^[A-Za-z0-9_-]{1,32}$")
    private val NAME = Regex("^([a-z][a-z0-9-]{0,39})~(movie|tv)-(\\d{1,10})(?:-(\\d{1,4})-(\\d{1,5}))?-([A-Za-z0-9_-]{1,32})$")

    private class Kept(val text: String, val until: Long)
    private val kept = LinkedHashMap<String, Kept>()
    private var keptChars = 0L
    /** The titles ([titleOf]) the player holds: playing or paused. */
    private var held: Set<String> = emptySet()

    /** Clock; tests replace it. */
    @Volatile var now: () -> Long = System::currentTimeMillis

    /** A media or master playlist whose every uri is absolute https (server `usable`). */
    fun usable(text: String?): Boolean {
        if (text == null || text.length > MAX_BYTES || !text.trimStart().startsWith("#EXTM3U")) return false
        val uris = text.lineSequence().map { it.trim() }.filter { it.isNotEmpty() && !it.startsWith("#") }.toList()
        val tags = Regex("\\bURI=\"([^\"]*)\"").findAll(text).map { it.groupValues[1] }.toList()
        return uris.isNotEmpty() && (uris + tags).all { it.startsWith("https://", ignoreCase = true) }
    }

    /**
     * Keeps [text] and returns the device url that serves it, or null when it cannot be served (not a
     * usable playlist, or a scope or variant name the rules refuse). [names]: the record's variant pattern.
     */
    fun urlFor(scope: String, title: EngineTitle, variant: String, names: String, text: String): String? {
        if (!usable(text) || !SCOPE.matches(scope) || !VARIANT.matches(variant)) return null
        if (!Grammar.patternFinds("^(?:$names)$", variant)) return null
        val ep = if (title.type == "tv") "-${title.season.coerceAtLeast(1)}-${title.episode.coerceAtLeast(1)}" else ""
        val name = "$scope~${if (title.type == "tv") "tv" else "movie"}-${title.tmdbId}$ep-$variant"
        if (!NAME.matches(name)) return null
        synchronized(kept) {
            val t = now()
            drop(name)
            kept.keys.filter { kept[it]!!.until <= t && titleOf(it) !in held }.forEach(::drop)
            // Oldest first; a held title's texts never.
            val order = kept.keys.filter { titleOf(it) !in held }
            for (old in order) {
                if (kept.size < MAX_KEPT && keptChars + text.length <= MAX_TOTAL_CHARS) break
                drop(old)
            }
            kept[name] = Kept(text, t + KEEP_MS)
            keptChars += text.length
        }
        return "https://$HOST$PATH$name.m3u8"
    }

    /** The kept text for a device url, or null (gone, expired, or not one of ours). */
    fun textOf(url: String): String? {
        val u = runCatching { java.net.URI(url) }.getOrNull() ?: return null
        if (u.host != HOST || u.rawPath?.startsWith(PATH) != true || !u.rawPath.endsWith(".m3u8")) return null
        val name = u.rawPath.removePrefix(PATH).removeSuffix(".m3u8")
        return synchronized(kept) { kept[name]?.takeIf { it.until > now() || titleOf(name) in held }?.text }
    }

    /** True for a device url of this store: only this app can open it, never a cast device. */
    fun isInline(url: String?): Boolean = runCatching { java.net.URI(url ?: return false).host }.getOrNull().equals(HOST, ignoreCase = true)

    /**
     * The player holds the title of these urls (the row it plays or keeps paused, and a paired audio
     * row): their texts stay, past [KEEP_MS] and the size limits, until the next hold. An empty list
     * (player stopped or closed) holds none; other urls are ignored.
     */
    fun hold(urls: List<String?>) {
        val titles = urls.mapNotNull { u ->
            val p = runCatching { java.net.URI(u ?: return@mapNotNull null) }.getOrNull() ?: return@mapNotNull null
            if (p.host != HOST || p.rawPath?.startsWith(PATH) != true || !p.rawPath.endsWith(".m3u8")) null
            else titleOf(p.rawPath.removePrefix(PATH).removeSuffix(".m3u8"))
        }.toSet()
        synchronized(kept) { held = titles }
    }

    private fun drop(name: String) { kept.remove(name)?.let { keptChars -= it.text.length } }

    /** "scope~movie-1-variant" -> "scope~movie-1": a title's master and variants share it. */
    private fun titleOf(name: String): String = name.substringBeforeLast('-')

    /** Answers every request to [HOST] from memory: 200 with the text, else 404. Other hosts pass through. */
    object Interceptor : okhttp3.Interceptor {
        override fun intercept(chain: okhttp3.Interceptor.Chain): Response {
            val req = chain.request()
            if (req.url.host != HOST) return chain.proceed(req)
            val text = textOf(req.url.toString())
            val b = Response.Builder().request(req).protocol(Protocol.HTTP_1_1).header("Cache-Control", "no-store")
            return if (text != null) b.code(200).message("OK").body(text.toResponseBody("application/vnd.apple.mpegurl".toMediaType())).build()
            else b.code(404).message("Not Found").body("no playlist for this title now".toResponseBody("text/plain".toMediaType())).build()
        }
    }

    /** Tests only. */
    internal fun clear() = synchronized(kept) { kept.clear(); keptChars = 0L; held = emptySet() }
}
