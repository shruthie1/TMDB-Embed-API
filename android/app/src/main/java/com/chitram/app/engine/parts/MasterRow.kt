package com.chitram.app.engine.parts

import com.chitram.app.resolve.AudioTrack
import com.chitram.app.resolve.Hls
import com.chitram.app.resolve.Resolved
import com.chitram.app.resolve.shared.SourceKey

/**
 * Shared engine part (moved from resolve/TaggedHls.kt, 2026-12-26).
 * One row from a master whose ONLY language source is its own
 * #EXT-X-MEDIA:TYPE=AUDIO LANGUAGE tags (server twin lib/media/masterRow.js).
 * Used by VIDOUT and HubCloud (MultiMovies servers).
 *
 * - Audio: the first variant's group only. A master that repeats every
 *   rendition in a failover group (Insertunit did) would double the Audio menu.
 * - An untagged rendition stays unknown: its NAME is not kept, so no label is
 *   read back from it (AudioTrack.label falls back to the name).
 * - DEFAULT stays as the master says. The player picks the viewer's language
 *   (setPreferredAudioLanguages), not the DEFAULT=YES Russian track.
 */
object MasterRow {
    fun row(text: String, url: String, provider: String, label: String, headers: Map<String, String>): Resolved? {
        val m = Hls.parse(text, url)
        if (m.levels.isEmpty()) return null
        val lines = text.lines().map { it.trim() }
        val group = lines.filter { it.startsWith("#EXT-X-STREAM-INF:") }.map(Hls::attrs)
            .sortedWith(compareByDescending<Map<String, String>> { it["RESOLUTION"]?.substringAfter('x')?.toIntOrNull() ?: 0 }
                .thenByDescending { it["BANDWIDTH"]?.toLongOrNull() ?: 0 }).firstOrNull()?.get("AUDIO")
        val audio = lines.filter { it.startsWith("#EXT-X-MEDIA:") }.map { Hls.attrs(it) }
            .filter { it["TYPE"] == "AUDIO" && (group == null || it["GROUP-ID"] == null || it["GROUP-ID"] == group) }
            .map { a ->
                val lang = a["LANGUAGE"]?.trim()?.takeIf { it.isNotEmpty() }
                AudioTrack(lang, a["NAME"], a["DEFAULT"] == "YES", tagged = true,
                    uri = a["URI"]?.let { Hls.resolve(it, url) }, channels = a["CHANNELS"]?.substringBefore('/')?.toIntOrNull(), codec = a["CODECS"])
            }
        return Resolved(
            provider = provider,
            label = label,
            url = url,
            headers = headers,
            audioTagsOnly = true,
            segmentToken = null,
            audio = audio,
            levels = m.levels,
            codecs = m.codecs,
            variantCodecs = m.variantCodecs,
            key = "$provider-" + SourceKey.of(url),
        )
    }

    /** `[name] ok <id> in <ms>ms rows=1 langs=[..]` detail line. */
    fun langsOf(r: Resolved): String = Hls.languages(r.audio).joinToString(",")
}

/**
 * Fault 1 (shared decision 1): one length rule, set per record. Server twin
 * lib/media/masterRow.js lengthVerdict(rule, ...). Resolved from the record, never stored:
 * engine 1 is [LengthRule.oneLevel]; engine 2 and 3 are [LengthRule.twoLevel], unless an engine 3
 * record sets `lengthProof.rule` (wave 1 K2).
 */
@Suppress("EnumEntryName")
enum class LengthRule {
    /** Below 0.82 of the TMDB runtime is another film (PlayPolicy.runtimeVerdict). */
    oneLevel,
    /** A film from 0.6 to 0.82 is a shorter copy, kept and marked (PlayPolicy.lengthVerdict). */
    twoLevel,
}

/** The rule of a record: its own `lengthProof.rule` ([rule], engine 3) first, then its `source.engine` value (absent = 1). */
fun lengthRuleOf(version: Int, rule: String? = null): LengthRule = when (rule) {
    "oneLevel" -> LengthRule.oneLevel
    "twoLevel" -> LengthRule.twoLevel
    else -> if (version >= 2) LengthRule.twoLevel else LengthRule.oneLevel
}

/** A film file of [seconds] against a TMDB runtime of [wantMin] minutes, by [rule]. */
fun lengthVerdict(rule: LengthRule, wantMin: Int?, seconds: Double): com.chitram.app.player.PlayPolicy.Runtime {
    val ms = (seconds * 1000).toLong()
    return when (rule) {
        LengthRule.oneLevel -> com.chitram.app.player.PlayPolicy.runtimeVerdict(wantMin, ms)
        LengthRule.twoLevel -> com.chitram.app.player.PlayPolicy.lengthVerdict(wantMin, ms, movie = true)
    }
}
