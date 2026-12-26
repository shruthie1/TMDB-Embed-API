package com.chitram.app.resolve

/**
 * Server twin of lib/mmhub/mp4AudioLang.js (mp4InfoOf). The audio language an mp4
 * file's own header states: the ISO-639-2 code in the mdhd box of its one `soun`
 * trak, read with small ranged GETs: the head of the file (ftyp, moov header, first
 * trak), then the first few KB of each later trak (mdhd and hdlr sit at the start of
 * mdia). Live 2026-12-23, Srimathi 1737773: moov@32+5203763 (faststart), sound mdhd "tel".
 *
 * [Info.lang]: the lower-case code, or null: moov not at the front, no sound trak,
 * several sound traks with different codes, a failed read. Never a guess.
 * [Info.durationSec]: mvhd duration / timescale, from the same bytes, or null.
 * Shared vectors: test/fixtures/multimovies/mp4-lang-vectors.json.
 */
object Mp4AudioLang {
    const val HEAD_BYTES = 65536
    const val TRAK_BYTES = 4096
    const val MAX_TRAKS = 6
    /**
     * Every read, the head included (server MAX_READS). A moov whose other children each sit
     * past the head would cost one read per box (review of app 1.2.110: 191,814 reads for a
     * 1.6 MB file); past this many there is no answer, never a guess.
     */
    const val MAX_READS = 12

    data class Info(val lang: String?, val durationSec: Double?)

    private class Box(val type: String, val off: Int, val size: Long, val header: Int)

    private fun u32(b: ByteArray, i: Int): Long =
        ((b[i].toLong() and 0xFF) shl 24) or ((b[i + 1].toLong() and 0xFF) shl 16) or ((b[i + 2].toLong() and 0xFF) shl 8) or (b[i + 3].toLong() and 0xFF)

    private fun boxAt(b: ByteArray, off: Int): Box? {
        if (off < 0 || off + 8 > b.size) return null
        var size = u32(b, off)
        val type = String(b, off + 4, 4, Charsets.ISO_8859_1)
        var header = 8
        if (size == 1L) {
            if (off + 16 > b.size) return null
            size = (u32(b, off + 8) shl 32) or u32(b, off + 12)
            header = 16
        }
        if (size != 0L && size < header) return null
        return Box(type, off, size, header)
    }

    private fun unpackLang(code: Int): String {
        fun c(n: Int) = (((code shr n) and 31) + 0x60).toChar()
        return "${c(10)}${c(5)}${c(0)}"
    }

    private fun u16(b: ByteArray, i: Int) = ((b[i].toInt() and 0xFF) shl 8) or (b[i + 1].toInt() and 0xFF)

    /** Handler and mdhd language of one trak, from bytes that start at the trak box. */
    private fun trakInfo(b: ByteArray): Pair<String, String>? {
        val trak = boxAt(b, 0) ?: return null
        if (trak.type != "trak") return null
        val end = minOf(b.size.toLong(), if (trak.size == 0L) b.size.toLong() else trak.size).toInt()
        var off = trak.header
        while (off < end) {
            val x = boxAt(b, off) ?: return null
            if (x.size == 0L) return null
            if (x.type == "mdia") {
                var handler: String? = null
                var lang: String? = null
                val mEnd = minOf(b.size.toLong(), off + x.size).toInt()
                var o = off + x.header
                while (o < mEnd) {
                    val c = boxAt(b, o) ?: break
                    if (c.size == 0L) break
                    if (c.type == "mdhd" && o + c.size <= b.size) {
                        val v = b[o + 8].toInt() and 0xFF
                        val at = o + 12 + (if (v == 1) 24 else 12) + 4
                        if (at + 2 <= b.size) lang = unpackLang(u16(b, at))
                    }
                    if (c.type == "hdlr" && o + 20 <= b.size) handler = String(b, o + 16, 4, Charsets.ISO_8859_1)
                    if (handler != null && lang != null) break
                    o = (o + c.size).coerceAtMost(Int.MAX_VALUE.toLong()).toInt()
                }
                return if (handler != null && lang != null) handler to lang else null
            }
            off = (off + x.size).coerceAtMost(Int.MAX_VALUE.toLong()).toInt()
        }
        return null
    }

    /** Server mvhdSeconds: mvhd is among moov's first children in faststart files. */
    internal fun mvhdSeconds(b: ByteArray, moovOff: Int, moovSize: Long, moovHeader: Int): Double? {
        val end = minOf(b.size.toLong(), moovOff + (if (moovSize == 0L) b.size.toLong() else moovSize)).toInt()
        var off = moovOff + moovHeader
        var n = 0
        while (off + 8 <= end && n < 4) {
            val x = boxAt(b, off) ?: return null
            if (x.size == 0L) return null
            if (x.type == "mvhd") {
                val v = b[off + 8].toInt() and 0xFF
                val ts = if (v == 1) off + 28 else off + 20
                if (ts + (if (v == 1) 12 else 8) > b.size) return null
                val scale = u32(b, ts)
                val dur = if (v == 1) (u32(b, ts + 4) shl 32) or u32(b, ts + 8) else u32(b, ts + 4)
                val sec = if (scale > 0) dur.toDouble() / scale else 0.0
                return if (sec > 0 && sec < 86400 && dur != 0xffffffffL) Math.round(sec * 10) / 10.0 else null
            }
            off = (off + x.size).coerceAtMost(Int.MAX_VALUE.toLong()).toInt()
            n++
        }
        return null
    }

    /**
     * [read] (start, endInclusive) -> those bytes (fewer at the end of the file), or null
     * / throws on a failed read. Same reads, same answers as the server.
     */
    suspend fun infoOf(read: suspend (Long, Long) -> ByteArray?): Info {
        var durationSec: Double? = null
        val lang = try {
            run lang@{
                var reads = 1
                val head = read(0, HEAD_BYTES - 1L) ?: return@lang null
                var off = 0
                var moov: Box? = null
                for (i in 0 until 8) {
                    val x = boxAt(head, off) ?: return@lang null
                    if (x.size == 0L) return@lang null
                    if (x.type == "moov") { moov = x; break }
                    if (x.type == "mdat") return@lang null // moov at the end: not read here
                    off = (off + x.size).coerceAtMost(Int.MAX_VALUE.toLong()).toInt()
                }
                val m = moov ?: return@lang null
                durationSec = mvhdSeconds(head, m.off, m.size, m.header)
                val langs = LinkedHashSet<String>()
                var at = m.off.toLong() + m.header
                val moovEnd = m.off + m.size
                var n = 0
                while (at < moovEnd && n < MAX_TRAKS + 2) {
                    var x: Box? = if (at + 16 <= head.size) boxAt(head, at.toInt()) else null
                    var buf: ByteArray? = null
                    if (x != null && x.type == "trak" && at + minOf(x.size, TRAK_BYTES.toLong()) <= head.size) buf = head.copyOfRange(at.toInt(), head.size)
                    if (x == null || (x.type == "trak" && buf == null)) {
                        if (reads >= MAX_READS) return@lang null
                        reads += 1
                        buf = read(at, at + TRAK_BYTES - 1) ?: return@lang null
                        x = boxAt(buf, 0) ?: return@lang null
                    }
                    if (x.size == 0L) return@lang null
                    if (x.type == "trak") {
                        n += 1
                        if (n > MAX_TRAKS) return@lang null
                        val info = trakInfo(buf ?: head.copyOfRange(at.toInt(), head.size)) ?: return@lang null
                        if (info.first == "soun") langs += info.second.lowercase()
                    }
                    at += x.size
                }
                langs.singleOrNull()
            }
        } catch (x: Exception) {
            if (x is kotlinx.coroutines.CancellationException) throw x
            null
        }
        return Info(lang, durationSec)
    }
}
