package com.chitram.app.player

import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.Interceptor
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import com.chitram.app.resolve.PlaylistCache
import com.chitram.app.resolve.PlaylistInterceptor

/**
 * The master the seek-preview decoder sees. It plays video only, so audio and subtitle
 * renditions go: media3 would load every one of their playlists although none is played
 * (12 audio playlists, 4.95 MB, on a 12-language master). Variants are listed lowest
 * bandwidth first, so the playlist media3 loads first is the one the preview picks.
 * Only the preview's own client uses this; the main play's master is untouched.
 */
object PreviewMaster {
    private val DROP_TYPES = setOf("AUDIO", "SUBTITLES")
    private val TYPE = Regex("""[:,]TYPE=([A-Z-]+)""")
    private val GROUP_REF = Regex("""([:,])(?:AUDIO|SUBTITLES)="[^"]*"""")
    private val BANDWIDTH = Regex("""[:,]BANDWIDTH=(\d+)""")

    /** [text] without audio or subtitle renditions, variants lowest bandwidth first; null when it is not a multivariant playlist. */
    fun videoOnly(text: String): String? {
        val lines = text.lines()
        if (lines.none { it.startsWith("#EXT-X-STREAM-INF:") }) return null
        val head = ArrayList<String>()
        val variants = ArrayList<Pair<Long, List<String>>>()
        val tail = ArrayList<String>()
        var i = 0
        while (i < lines.size) {
            val line = lines[i]
            when {
                line.startsWith("#EXT-X-MEDIA:") && TYPE.find(line)?.groupValues?.get(1) in DROP_TYPES -> i++
                line.startsWith("#EXT-X-STREAM-INF:") -> {
                    val block = arrayListOf(dropGroupRefs(line))
                    i++
                    // The variant's URI is the next line that is neither blank nor a tag.
                    while (i < lines.size) {
                        block += lines[i]
                        val done = lines[i].isNotBlank() && !lines[i].startsWith("#")
                        i++
                        if (done) break
                    }
                    variants += (BANDWIDTH.find(line)?.groupValues?.get(1)?.toLongOrNull() ?: Long.MAX_VALUE) to block
                }
                else -> { (if (variants.isEmpty()) head else tail) += line; i++ }
            }
        }
        return (head + variants.sortedBy { it.first }.flatMap { it.second } + tail).joinToString("\n")
    }

    private fun dropGroupRefs(line: String): String =
        GROUP_REF.replace(line) { if (it.groupValues[1] == ":") ":" else "" }.replace(":,", ":")

    /**
     * Rewrites the response for [masterUrl] only; every other response passes as it came.
     * It runs on an OkHttp thread, where an error that is not an IOException (out of memory)
     * kills the app, so the master is read only when it is plain, its first bytes are #EXTM3U
     * (a BOM and blank space allowed) and it fits the playlist cap (PlaylistCache.MAX_BODY).
     * The read is a peek: anything else passes on unread and intact.
     */
    fun interceptor(masterUrl: String): Interceptor {
        val master = masterUrl.toHttpUrlOrNull()
        return Interceptor { chain ->
            val res = chain.proceed(chain.request())
            val body = res.body
            if (master == null || chain.request().url != master || !res.isSuccessful || body == null || res.header("Content-Encoding") != null) return@Interceptor res
            val len = body.contentLength()
            if (len == 0L || len > PlaylistCache.MAX_BODY) return@Interceptor res
            val src = body.source()
            if (!PlaylistInterceptor.startsHls(src.peek())) return@Interceptor res
            val peek = src.peek()
            val text = Buffer()
            while (text.size <= PlaylistCache.MAX_BODY && peek.read(text, 8192) != -1L) Unit
            if (text.size > PlaylistCache.MAX_BODY) return@Interceptor res
            val out = videoOnly(text.readUtf8().removePrefix(PlaylistInterceptor.BOM)) ?: return@Interceptor res
            val type = body.contentType()
            body.close()
            res.newBuilder().removeHeader("Content-Length").body(out.toResponseBody(type)).build()
        }
    }
}
