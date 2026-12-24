@file:OptIn(UnstableApi::class)

package com.chitram.app.player

import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.extractor.text.CuesWithTiming
import androidx.media3.extractor.text.DefaultSubtitleParserFactory
import androidx.media3.extractor.text.SubtitleParser
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.runInterruptible
import okhttp3.OkHttpClient
import okhttp3.Request

/**
 * Subtitle files from outside the stream (OpenSubtitles and the row's own), drawn by
 * the app's caption overlay (PlayerVm.cues), never attached to the media item.
 *
 * Phone trace 2026-12-24 (Vikram, vidrift): media3 1.5.1 prepares an item only when
 * every attached file has opened (each is a ProgressiveMediaSource with a
 * SubtitleExtractor), and one host answered in 8.4 s: the first frame came 4.7 s
 * after video and audio were loaded, with subtitles off. Here off fetches nothing;
 * on fetches the chosen file in the background and its lines show when it lands. A
 * failed or slow file shows no lines and never holds the picture or a seek. Subtitles
 * inside an HLS stream stay media3's own text tracks.
 * Lines are parsed by media3's own parsers (the ones its SubtitleExtractor used).
 */
class ExternalSubs {
    class Line(val startUs: Long, val endUs: Long, val texts: List<CharSequence?>)

    /** This play's files, in menu order. */
    var tracks: List<OpenSubs.Track> = emptyList(); private set
    /** Index in [tracks] on screen, or null. */
    var selected: Int? = null; private set
    /** Parsed files by url, kept while the title's list still has them. */
    private val files = HashMap<String, Index>()
    /** Files that failed: never put back on screen by a start rule (a viewer pick tries again). */
    private val bad = HashSet<String>()

    /** A new play: its list and the track that starts on (SubsPolicy, RowSubs.startIndex), or null. */
    fun reset(list: List<OpenSubs.Track>, start: Int?) {
        tracks = list
        val urls = list.map { it.url }.toSet()
        files.keys.retainAll(urls); bad.retainAll(urls)
        selected = startOf(list, start)
        picked = false
    }

    private fun startOf(list: List<OpenSubs.Track>, start: Int?): Int? = start?.takeIf { it in list.indices && list[it].url !in bad }

    /** The file at [url] failed to load: if it is on screen it goes off. True when it was on screen. */
    fun failed(url: String): Boolean {
        bad += url
        if (track()?.url != url) return false
        selected = null
        return true
    }

    /** True once the viewer chose in this play (a file, Off or a track inside the stream). */
    private var picked = false

    fun select(i: Int?) { selected = i?.takeIf { it in tracks.indices } }
    /** The viewer's choice: a later list keeps it (relist). Null for Off or a track inside the stream. */
    fun pick(i: Int?) { select(i); picked = true }

    /**
     * The title's list landed after play started: the menu gets the new list. A viewer
     * choice stays (the same file, found by url); otherwise [start] applies, as it would
     * have at play. True when a different file (or none) is now on screen.
     */
    fun relist(list: List<OpenSubs.Track>, start: Int?): Boolean {
        val before = track()?.url
        tracks = list
        selected = if (picked) before?.let { u -> list.indexOfFirst { it.url == u }.takeIf { it >= 0 } }
                   else startOf(list, start)
        return track()?.url != before
    }
    fun track(): OpenSubs.Track? = selected?.let { tracks.getOrNull(it) }
    fun has(url: String): Boolean = url in files
    fun put(url: String, lines: List<Line>) { files[url] = Index(lines); bad -= url }

    /** Texts at [positionUs] of the chosen file; null while none is chosen or it has not landed. */
    fun textsAt(positionUs: Long): List<CharSequence?>? {
        val t = track() ?: return null
        return (files[t.url] ?: return null).at(positionUs)
    }

    /**
     * One file's lines, looked up by position: a binary search for the last line started,
     * then back while an earlier line can still be on screen (running max of the ends).
     */
    class Index(lines: List<Line>) {
        private val ls = lines.sortedBy { it.startUs }
        private val starts = LongArray(ls.size) { ls[it].startUs }
        private val maxEnd = LongArray(ls.size).also { m -> var x = Long.MIN_VALUE; for (i in ls.indices) { x = maxOf(x, ls[i].endUs); m[i] = x } }

        fun at(positionUs: Long): List<CharSequence?> {
            var lo = 0; var hi = starts.size - 1; var last = -1
            while (lo <= hi) { val mid = (lo + hi) ushr 1; if (starts[mid] <= positionUs) { last = mid; lo = mid + 1 } else hi = mid - 1 }
            val on = ArrayList<Line>()
            var i = last
            while (i >= 0 && maxEnd[i] > positionUs) { if (ls[i].endUs > positionUs) on += ls[i]; i-- }
            return on.asReversed().flatMap { it.texts }
        }
    }

    companion object {
        /** How often the overlay follows the position while a file is on screen. */
        const val TICK_MS = 100L
        private const val MAX_BYTES = 4L * 1024 * 1024

        /** Web wording (web/lib/player/useSubtitles.js). */
        const val FAILED_NOTICE = "That subtitle could not be loaded."

        fun at(lines: List<Line>, positionUs: Long): List<CharSequence?> = Index(lines).at(positionUs)

        /** Parser output in time order; a cue with no duration lasts until the next one starts. */
        fun lines(cues: List<CuesWithTiming>): List<Line> {
            val sorted = cues.sortedBy { it.startTimeUs }
            return sorted.mapIndexed { i, c ->
                val end = if (c.durationUs != C.TIME_UNSET) c.endTimeUs else sorted.getOrNull(i + 1)?.startTimeUs ?: Long.MAX_VALUE
                Line(c.startTimeUs, end, c.cues.map { it.text })
            }
        }

        /**
         * [fetch] on IO, cancellable (as RowRace.probe): a cancel interrupts the read and
         * surfaces as a cancel, never as a failed file.
         */
        suspend fun load(client: OkHttpClient, t: OpenSubs.Track): List<Line> =
            try { runInterruptible(Dispatchers.IO) { fetch(client, t) } }
            catch (e: Exception) { currentCoroutineContext().ensureActive(); throw e }

        /** Blocking: download and parse one file. Throws on any failure (HTTP, size, format). */
        fun fetch(client: OkHttpClient, t: OpenSubs.Track): List<Line> {
            val body = client.newCall(Request.Builder().url(t.url).build()).execute().use { r ->
                if (!r.isSuccessful) throw java.io.IOException("http ${r.code}")
                val b = r.body ?: throw java.io.IOException("empty")
                if (b.contentLength() > MAX_BYTES) throw java.io.IOException("too large")
                // A chunked answer states no length: read at most one byte past the cap.
                val buf = okio.Buffer()
                val src = b.source()
                while (buf.size <= MAX_BYTES) if (src.read(buf, minOf(64L * 1024, MAX_BYTES + 1 - buf.size)) == -1L) break
                if (buf.size > MAX_BYTES) throw java.io.IOException("too large")
                buf.readByteArray()
            }
            val format = Format.Builder().setSampleMimeType(t.mime ?: MimeTypes.APPLICATION_SUBRIP).build()
            val factory = DefaultSubtitleParserFactory()
            if (!factory.supportsFormat(format)) throw IllegalArgumentException("unsupported ${format.sampleMimeType}")
            val out = ArrayList<CuesWithTiming>()
            factory.create(format).parse(body, SubtitleParser.OutputOptions.allCues()) { out += it }
            return lines(out)
        }
    }
}
