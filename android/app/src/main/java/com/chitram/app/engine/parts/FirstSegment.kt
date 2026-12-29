package com.chitram.app.engine.parts

import com.chitram.app.resolve.Hls
import kotlinx.coroutines.async

/**
 * Shared engine part: verify.firstSegment (wave 2 W6) on the device. Twin of Node
 * lib/media/segmentVerify.js attempt/judgeBytes and jsonSourceKeys.segmentKind: the first
 * segment (or the EXT-X-MAP init) and the middle segment, 4096 bytes each, judged as media.
 * The playlist text is the one the master read already gave (no second playlist read).
 */
object FirstSegment {
    const val RANGE_BYTES = 4096
    const val MIN_SEGMENT_BYTES = 1024
    const val ATTEMPT_MS = 2500L

    /** One ranged answer: [status] -1 = no answer (timeout or network), with [error]. */
    class Got(val status: Int, val bytes: ByteArray, val contentType: String, val error: String? = null) {
        val ok get() = status in 200..299
    }
    class Verdict(val ok: Boolean, val reason: String?)

    private fun latin(b: ByteArray, n: Int) = String(b, 0, minOf(n, b.size), Charsets.ISO_8859_1)
    private fun looksLikeHtml(b: ByteArray): Boolean {
        val head = latin(b, 512).trimStart().lowercase()
        return head.startsWith("<!doctype") || head.startsWith("<html") || head.contains("<html") ||
            head.startsWith("<?xml") || head.startsWith("<head") || head.startsWith("<body")
    }
    private fun looksLikeText(b: ByteArray): Boolean {
        val n = minOf(b.size, 512)
        if (n == 0) return false
        var printable = 0
        for (i in 0 until n) { val c = b[i].toInt() and 0xff; if (c == 9 || c == 10 || c == 13 || c in 32..126) printable++ }
        return printable.toDouble() / n > 0.97
    }
    private fun hasBox(b: ByteArray, type: String) = latin(b, RANGE_BYTES).contains(type)
    private fun hasTsSync(b: ByteArray): Boolean {
        var i = 0
        while (i + 188 * 2 < b.size && i < 2048) {
            if (b[i] == 0x47.toByte() && b[i + 188] == 0x47.toByte() && b[i + 376] == 0x47.toByte()) return true
            i++
        }
        return false
    }
    fun containerOf(b: ByteArray): String? = when {
        hasTsSync(b) -> "ts"
        listOf("ftyp", "styp", "moof", "moov", "sidx").any { hasBox(b, it) } -> "mp4"
        b.size >= 4 && b[0] == 0x1a.toByte() && b[1] == 0x45.toByte() && b[2] == 0xdf.toByte() && b[3] == 0xa3.toByte() -> "mkv"
        latin(b, 3) == "ID3" -> "id3"
        b.size >= 2 && b[0] == 0xff.toByte() && (b[1].toInt() and 0xf6) == 0xf0 -> "adts"
        else -> null
    }
    private fun isWholeInit(b: ByteArray): Boolean {
        if (b.size < 16 || latin(b.copyOfRange(4, 8), 4) != "ftyp") return false
        val size = ((b[0].toInt() and 0xff) shl 24) or ((b[1].toInt() and 0xff) shl 16) or ((b[2].toInt() and 0xff) shl 8) or (b[3].toInt() and 0xff)
        return size >= 8 && size + 8 <= b.size && latin(b.copyOfRange(size + 4, size + 8), 4) == "moov"
    }

    /** segmentVerify.judgeBytes. */
    fun judge(g: Got, wantFtyp: Boolean, init: Boolean = false): Verdict {
        if (!g.ok) return Verdict(false, "http ${g.status}")
        if (looksLikeHtml(g.bytes)) return Verdict(false, "html")
        if (g.bytes.size < MIN_SEGMENT_BYTES && !(init && isWholeInit(g.bytes))) return Verdict(false, "short ${g.bytes.size}b")
        val container = containerOf(g.bytes)
        if (container == null && g.contentType.contains("text/html")) return Verdict(false, "html")
        if (container == null && looksLikeText(g.bytes)) return Verdict(false, "text")
        if (wantFtyp && !hasBox(g.bytes, "ftyp")) return Verdict(false, "no ftyp")
        return Verdict(true, if (container == null) "container-unknown" else null)
    }

    private fun judgeMiddle(m: Got?): Verdict? {
        if (m == null || m.error != null || !m.ok) return null
        val j = judge(m, wantFtyp = false)
        return if (j.ok) null else Verdict(false, "middle segment ${j.reason}")
    }

    private fun segmentLines(text: String) = text.split(Regex("\r?\n")).map { it.trim() }.filter { it.isNotEmpty() && !it.startsWith("#") }
    private fun mapUri(text: String, base: String): String? = text.lines().map { it.trim() }.firstOrNull { it.startsWith("#EXT-X-MAP:") }
        ?.let { Hls.attrs(it)["URI"] }?.let { Hls.resolve(it, base) }

    /**
     * segmentVerify.attempt for an HLS playlist already read: [mediaText] at [mediaUrl] (the lowest
     * variant when the master had variants). [get] reads [RANGE_BYTES] of one address.
     */
    suspend fun attempt(mediaText: String, mediaUrl: String, get: suspend (String) -> Got): Verdict = kotlinx.coroutines.coroutineScope {
        val lines = segmentLines(mediaText)
        if (lines.isEmpty()) return@coroutineScope Verdict(false, "empty-playlist")
        val init = mapUri(mediaText, mediaUrl)
        val target = init ?: Hls.resolve(lines[0], mediaUrl)
        val midLine = if (lines.size >= 3) lines[lines.size / 2] else null
        val mid = midLine?.let { l -> async { get(Hls.resolve(l, mediaUrl)) } }
        val s = get(target)
        if (s.error != null) {
            // The first read failed: a middle read with placeholder bytes is still proof.
            judgeMiddle(mid?.await())?.let { return@coroutineScope it }
            return@coroutineScope Verdict(false, if (s.error == "timeout") "timeout" else "network ${s.error.take(80)}")
        }
        val j = judge(s, wantFtyp = init != null && containerOf(s.bytes) == "mp4", init = init != null)
        if (!j.ok) { mid?.cancel(); return@coroutineScope Verdict(false, "segment ${j.reason}") }
        judgeMiddle(mid?.await()) ?: j
    }

    /** segmentVerify.inconclusive. */
    fun inconclusive(v: Verdict) = !v.ok && Regex("^(timeout|network|unreachable|error)\\b").containsMatchIn(v.reason.orEmpty())

    /** segmentVerify.provenDead: only 403, 404 and 410 prove a refusal (lib/selfheal/classify segmentVerdict). */
    private fun provenDead(v: Verdict): Boolean {
        if (v.ok || inconclusive(v)) return false
        val m = Regex("\\bhttp (\\d{3})\\b").find(v.reason.orEmpty()) ?: return true
        return m.groupValues[1].toInt() in setOf(403, 404, 410)
    }

    /** jsonSourceKeys.segmentKind: "short", "page", "dead", or null. */
    fun kindOf(v: Verdict?): String? {
        if (v == null || v.ok) return null
        val r = v.reason.orEmpty()
        if (Regex("^(middle )?segment short\\b").containsMatchIn(r)) return "short"
        if (Regex("^(middle )?segment (html|text)\\b").containsMatchIn(r)) return "page"
        if (Regex("^segment http \\d{3}\\b").containsMatchIn(r) && provenDead(v)) return "dead"
        return null
    }
}
