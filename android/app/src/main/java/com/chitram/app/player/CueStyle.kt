package com.chitram.app.player

import android.graphics.Typeface
import android.text.Spanned
import android.text.style.StyleSpan
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shadow
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle

/**
 * Caption look and text, matched to the HubCloud player study
 * (docs/diagnostics/2026-12-19-hubcloud-player-study.md, section 3).
 *
 * Size and bottom offset are shares of the player height, so a caption keeps
 * its proportion on any screen. Colour #f2f2f2, weight 500, line height 1.25,
 * no box: the edge is four tight shadows, three of them scaled with the text.
 * Italics and bold from the cue's StyleSpans are kept.
 */
internal object CueStyle {
    /** Text height as a share of player height. */
    const val TV_SHARE = 0.0266f
    const val PHONE_SHARE = 0.042f
    /** Resting gap under the caption, as a share of player height. */
    const val BOTTOM_SHARE = 0.08f
    /** Clearance above the controls while they are shown. */
    const val BAR_GAP_DP = 12f
    /** Height of the bottom controls (seek bar and button row), without the gap. */
    const val PHONE_CONTROLS_DP = 118f
    const val TV_CONTROLS_DP = 158f
    const val MAX_LINES = 2
    const val LINE_HEIGHT = 1.25f
    val COLOR = Color(0xFFF2F2F2)

    /** Base caption size in dp for a player this tall. */
    fun fontDp(heightDp: Float, isTv: Boolean): Float =
        (heightDp * if (isTv) TV_SHARE else PHONE_SHARE).coerceIn(if (isTv) 11f else 13f, 96f)

    /** Gap under the caption: 8% of the player, or clear of the controls while shown (controlsDp > 0). */
    fun bottomDp(heightDp: Float, controlsDp: Float): Float {
        val rest = heightDp * BOTTOM_SHARE
        return if (controlsDp > 0f) maxOf(rest, controlsDp + BAR_GAP_DP) else rest
    }

    /**
     * The edge, drawn as one text pass per shadow under a plain fill.
     * [onePx] is one CSS-pixel equivalent (1 dp) in px, for the fixed soft layer.
     */
    fun edge(fontPx: Float, onePx: Float): List<Shadow> = listOf(
        Shadow(Color.Black.copy(alpha = 0.9f), Offset.Zero, fontPx * 0.05f),
        Shadow(Color.Black.copy(alpha = 0.85f), Offset(fontPx * 0.03f, fontPx * 0.03f), fontPx * 0.04f),
        Shadow(Color.Black.copy(alpha = 0.6f), Offset(-fontPx * 0.03f, fontPx * 0.03f), fontPx * 0.04f),
        Shadow(Color.Black.copy(alpha = 0.5f), Offset(0f, onePx), onePx * 4f),
    )

    data class StyleRange(val start: Int, val end: Int, val italic: Boolean, val bold: Boolean)
    data class Run(val text: String, val italic: Boolean, val bold: Boolean)

    /** Style ranges from a media3 cue text (StyleSpan). Device only: android.text is a stub on the JVM. */
    fun rangesOf(text: CharSequence): List<StyleRange> {
        if (text !is Spanned) return emptyList()
        return text.getSpans(0, text.length, StyleSpan::class.java).mapNotNull { s ->
            val italic = s.style == Typeface.ITALIC || s.style == Typeface.BOLD_ITALIC
            val bold = s.style == Typeface.BOLD || s.style == Typeface.BOLD_ITALIC
            if (italic || bold) StyleRange(text.getSpanStart(s), text.getSpanEnd(s), italic, bold) else null
        }
    }

    /** Cut [text] into runs of one style each. Overlapping ranges combine. */
    fun runs(text: String, ranges: List<StyleRange>): List<Run> {
        if (text.isEmpty()) return emptyList()
        val cuts = (ranges.flatMap { listOf(it.start, it.end) } + 0 + text.length)
            .map { it.coerceIn(0, text.length) }.distinct().sorted()
        val out = mutableListOf<Run>()
        for (i in 0 until cuts.size - 1) {
            val a = cuts[i]; val b = cuts[i + 1]
            if (a == b) continue
            val on = ranges.filter { it.start <= a && it.end >= b }
            val run = Run(text.substring(a, b), on.any { it.italic }, on.any { it.bold })
            val last = out.lastOrNull()
            if (last != null && last.italic == run.italic && last.bold == run.bold) out[out.size - 1] = last.copy(text = last.text + run.text)
            else out += run
        }
        return out
    }

    /**
     * All active cues as display lines: one line per newline, mojibake repaired
     * per run, blank lines dropped, edges trimmed, at most [MAX_LINES]. Lines past
     * the cap fold into the last one, so no words are lost.
     */
    fun lines(cues: List<List<Run>>): List<List<Run>> {
        val all = mutableListOf<MutableList<Run>>(mutableListOf())
        cues.forEachIndexed { ci, cue ->
            if (ci > 0) all += mutableListOf<Run>()
            for (run in cue) {
                run.text.split('\n').forEachIndexed { pi, part ->
                    if (pi > 0) all += mutableListOf<Run>()
                    if (part.isNotEmpty()) all.last() += run.copy(text = Mojibake.fix(part))
                }
            }
        }
        val kept = all.map(::trimLine).filter { line -> line.any { it.text.isNotBlank() } }
        if (kept.size <= MAX_LINES) return kept
        val tail = mutableListOf<Run>()
        for (line in kept.drop(MAX_LINES - 1)) {
            if (tail.isNotEmpty()) tail[tail.size - 1] = tail.last().let { it.copy(text = it.text + " ") }
            tail += line
        }
        return kept.take(MAX_LINES - 1) + listOf(tail)
    }

    private fun trimLine(line: List<Run>): List<Run> {
        val out = line.toMutableList()
        while (out.isNotEmpty() && out.first().text.isBlank()) out.removeAt(0)
        while (out.isNotEmpty() && out.last().text.isBlank()) out.removeAt(out.size - 1)
        if (out.isEmpty()) return out
        out[0] = out[0].copy(text = out[0].text.trimStart())
        out[out.size - 1] = out.last().copy(text = out.last().text.trimEnd())
        return out
    }

    /** Display lines as styled text: italic and bold become span styles. */
    fun annotate(lines: List<List<Run>>): AnnotatedString = buildAnnotatedString {
        lines.forEachIndexed { li, line ->
            if (li > 0) append('\n')
            for (run in line) {
                if (!run.italic && !run.bold) { append(run.text); continue }
                withStyle(SpanStyle(fontStyle = if (run.italic) FontStyle.Italic else null, fontWeight = if (run.bold) FontWeight.Bold else null)) { append(run.text) }
            }
        }
    }

    /** media3 cue texts to the caption shown on screen. */
    fun fromCues(texts: List<CharSequence?>): AnnotatedString =
        annotate(lines(texts.filterNotNull().map { runs(it.toString(), rangesOf(it)) }))
}
