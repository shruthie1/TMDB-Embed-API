package com.chitram.app

import com.chitram.app.data.CodecSupport
import com.chitram.app.data.Ranking
import com.chitram.app.data.Source
import com.chitram.app.data.StreamsResponse
import com.chitram.app.resolve.FileTags
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Fire TV 1.2.99 (2026-12-25, Leo 949229): the ?full=1 merge ran from 12:13:15.0 to 12:13:25.97
 * and ART freed 9.7 M objects (261 MB) in that window, none in the next 24 s. mergeMoreLanguages
 * worked out FileTags.fileKey (two HttpUrl parses, sometimes a SHA-1) for every shown row once per
 * full row: 85 x 48 = 4080 keys per compute. The shown rows are now keyed once.
 *
 * [legacy] is the 1.2.99 function, word for word, so the list, ids and languages are proven the same.
 */
class FullMergeKeysOnceTest {
    private val codecs = CodecSupport { _, _ -> true }
    private val names = listOf("streams-949229-full.json", "streams-800383.json", "streams-965489.json", "streams-857598.json")

    private fun legacy(sources: List<Source>, more: StreamsResponse, preferred: String, codecs: CodecSupport, pin: String? = null, manual: Boolean = false, runtimeMin: Int? = null): Pair<List<Source>, List<String>> {
        fun key(s: Source) = s.provider.lowercase() to FileTags.fileKey(s.directUrl ?: s.url)
        val out = sources.toMutableList()
        val updated = ArrayList<String>()
        val absorbed = HashSet<Int>()
        var rerank = false
        more.streams.forEachIndexed { i, raw ->
            val f = Ranking.toSource(raw, i, codecs) ?: return@forEachIndexed
            if (f.provider.equals("netmirror", true)) return@forEachIndexed
            val k = key(f)
            val hits = out.indices.filter { key(out[it]) == k }
            if (hits.isEmpty()) return@forEachIndexed
            absorbed += i
            for (j in hits) {
                FileTags.mergeLanguages(out[j], f)?.let { out[j] = it; updated += it.provider }
                if (f.bytesRefused && !out[j].bytesRefused) { out[j] = out[j].copy(bytesRefused = true); rerank = true }
                FileTags.mergeLength(out[j], f, runtimeMin)?.let { out[j] = it; rerank = true }
            }
        }
        val changed = if (updated.isEmpty() && !rerank) sources else Ranking.applyPin(Ranking.rank(out, preferred), pin, preferred, manual)
        return Ranking.mergeMore(changed, more.copy(streams = more.streams.filterIndexed { i, _ -> i !in absorbed }), preferred, codecs, pin, manual) to updated
    }

    /** Shown lists that hit the merge's branches: device copies of the full rows (all, some, none matching). */
    private fun shownCases(name: String): List<List<Source>> {
        val rows = Ranking.fromResponse(LeoList.more(name), "Telugu", codecs)
        return listOf(
            LeoList.shown(name),
            rows,
            rows.take(10),
            rows.filterIndexed { i, _ -> i % 3 == 0 }.map { it.copy(id = "device-${it.id}", onDevice = it.provider, languages = LeoList.MM_LANGS) },
            rows.map { it.copy(durationSec = null, lengthSuspect = false, languages = emptyList()) },
            emptyList(),
        )
    }

    @Test fun sameListIdsAndLanguagesAsBefore() {
        var compared = 0
        for (name in names) {
            val more = LeoList.more(name)
            for (shown in shownCases(name)) for (pin in listOf(null, "CastleTV", "multimovies")) for (lang in listOf("Telugu", "Hindi")) for (rt in listOf(null, 165)) {
                val want = legacy(shown, more, lang, codecs, pin, false, rt)
                val got = Ranking.mergeMoreLanguages(shown, more, lang, codecs, pin, false, rt)
                assertEquals("$name pin=$pin lang=$lang rt=$rt rows", want.first, got.first)
                assertEquals("$name pin=$pin lang=$lang rt=$rt updated", want.second, got.second)
                compared++
            }
        }
        assertTrue(compared >= 4 * 6 * 3 * 2 * 2)
    }

    /** Each row is keyed once: shown rows plus full rows, never shown x full. */
    @Test fun eachRowKeyedOnce() {
        val more = LeoList.more()
        val shown = LeoList.shown()
        var calls = 0
        Ranking.mergeMoreLanguages(shown, more, "Telugu", codecs, fileKeyOf = { calls++; FileTags.fileKey(it) })
        assertTrue("fileKey calls $calls for ${shown.size} shown + ${more.streams.size} full rows", calls <= shown.size + more.streams.size)
    }
}
