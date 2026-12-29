package com.chitram.app.engine

import com.chitram.app.data.Level
import com.chitram.app.resolve.AudioTrack
import com.chitram.app.resolve.Resolved
import com.chitram.app.resolve.shared.SourceKey
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * Engine 3 wave 2 master keys on the device (Node providers/types/jsonSourceKeys.js and
 * jsonSourceKeysCheck.js, moves/wave2/keys.md): fields.entries (W1), decode.field (W2),
 * languages.stated 'hint' (W4), media.retry (W5), verify.firstSegment (W6), finish (W7, W8),
 * subtitles.rootList (W9), media.mediaPlaylistRow (W18), lengthProof.fromAnswerOnly (W19),
 * fields.mastersMax (W20), sources.partialOn (W21), languages.trackName 'raw' (W22),
 * fields.qualityRule (W23), media.timeoutMs (C7). Each is general and opt-in per record.
 */
object MasterKeys {
    val VERDICTS = listOf("short", "page", "dead")
    private val VALUE_NAME = Regex("^[a-z][a-zA-Z0-9]{0,19}$")

    private fun str(v: JsonElement?): String? = (v as? JsonPrimitive)?.takeIf { it.isString }?.content
    private fun o(v: JsonElement?): JsonObject? = v as? JsonObject
    private fun isTrue(v: JsonElement?) = v is JsonPrimitive && !v.isString && v.content == "true"
    private fun isBool(v: JsonElement?) = v is JsonPrimitive && !v.isString && (v.content == "true" || v.content == "false")
    private fun whole(v: JsonElement?): Long? {
        if (v !is JsonPrimitive || v.isString || v is JsonNull || isBool(v)) return null
        val d = v.content.toBigDecimalOrNull() ?: return null
        return try { d.toBigIntegerExact().toLong() } catch (_: ArithmeticException) { null }
    }
    private fun intIn(v: JsonElement?, lo: Long, hi: Long) = whole(v)?.let { it in lo..hi } == true
    private fun pathOk(v: JsonElement?) = str(v)?.let { it !in setOf("__proto__", "prototype", "constructor") && Grammar.pathValid(it) } == true
    private fun keys(err: (String, String) -> Unit, f: String, v: JsonObject, allowed: Collection<String>) {
        for (k in v.keys) if (k !in allowed) err("$f.$k", "unknown field")
    }

    /** Value rules of the keys above (Node jsonSourceKeysCheck.js texts). The key lists live in SourceSpec and Capabilities. */
    fun check(source: JsonObject, err: (String, String) -> Unit) {
        val master = str(source["output"]) == "master"
        val fields = o(source["fields"])
        fields?.get("entries")?.let { e ->
            val ef = "source.fields.entries"
            val eo = o(e)
            if (eo == null) err(ef, "an object { at, keyAs, noneIs }")
            else {
                keys(err, ef, eo, listOf("at", "keyAs", "noneIs"))
                if (eo.containsKey("noneIs") && str(eo["noneIs"]) != "dropped") err("$ef.noneIs", "'dropped' or absent")
                if (eo.containsKey("at") && !pathOk(eo["at"])) err("$ef.at", "a dotted path of field names, like data.items")
                if (eo.containsKey("keyAs") && str(eo["keyAs"])?.let { VALUE_NAME.matches(it) } != true) err("$ef.keyAs", "a value name: a letter, then up to 19 letters or digits")
            }
            if (fields.containsKey("list")) err(ef, "not with fields.list")
            if (!master) err(ef, "only with output master")
            if (fields.containsKey("label") && !fields.containsKey("list")) {
                val l = fields["label"]
                val list = if (l is JsonArray) l.toList() else listOf(l)
                if (list.isEmpty() || list.size > 3 || list.any { !pathOk(it) }) err("source.fields.label", "a list of 1 to 3 dotted paths")
            }
        }
        if (fields?.containsKey("mastersMax") == true && !intIn(fields["mastersMax"], 1, 16)) err("source.fields.mastersMax", "1 to 16")
        if (fields?.containsKey("qualityRule") == true && str(fields["qualityRule"]) !in listOf("height", "widthOrHeight")) err("source.fields.qualityRule", "one of 'height', 'widthOrHeight'")
        o(source["decode"])?.let { d ->
            if (d.containsKey("field")) {
                if (str(d["field"]) != "url") err("source.decode.field", "only 'url'")
                if (d.containsKey("into")) err("source.decode.into", "not with decode.field")
            }
        }
        o(source["sources"])?.let { s ->
            if (s.containsKey("partialOn") && str(s["partialOn"]) !in listOf("any", "transient")) err("source.sources.partialOn", "one of 'any', 'transient'")
        }
        o(source["lengthProof"])?.let { l ->
            if (l.containsKey("fromAnswerOnly")) {
                if (!isTrue(l["fromAnswerOnly"])) err("source.lengthProof.fromAnswerOnly", "true or absent")
                if (!isTrue(l["perSource"])) err("source.lengthProof.fromAnswerOnly", "needs perSource")
            }
        }
        val media = o(source["media"]) ?: JsonObject(emptyMap())
        media["retry"]?.let { r ->
            val rf = "source.media.retry"
            val ro = o(r)
            if (ro == null) err(rf, "an object { on, times, delayMs }")
            else {
                keys(err, rf, ro, listOf("on", "times", "delayMs"))
                val on = ro["on"] as? JsonArray
                if (on == null || on.size !in 1..4 || on.any { !intIn(it, 400, 599) }) err("$rf.on", "1 to 4 statuses 400 to 599")
                if (!intIn(ro["times"], 1, 2)) err("$rf.times", "1 to 2")
                if (!intIn(ro["delayMs"], 0, 2000)) err("$rf.delayMs", "whole milliseconds 0 to 2000")
            }
            if (!master) err(rf, "only with output master")
        }
        if (media.containsKey("timeoutMs")) {
            if (!intIn(media["timeoutMs"], 500, 15000)) err("source.media.timeoutMs", "whole milliseconds 500 to 15000")
            if (!master) err("source.media.timeoutMs", "only with output master")
        }
        if (media.containsKey("mediaPlaylistRow")) {
            if (!isTrue(media["mediaPlaylistRow"])) err("source.media.mediaPlaylistRow", "true or absent")
            if (!master) err("source.media.mediaPlaylistRow", "only with output master")
        }
        if (!StepParts.runs(source)) o(source["verify"])?.let { v ->
            keys(err, "source.verify", v, listOf("firstSegment", "on"))
            if (!v.containsKey("firstSegment")) return@let
            val vf = "source.verify.firstSegment"
            val fs = o(v["firstSegment"])
            if (fs == null) err(vf, "an object { short, page, dead, secondLook }")
            else {
                keys(err, vf, fs, VERDICTS + "secondLook")
                for (k in VERDICTS) if (fs.containsKey(k) && str(fs[k]) !in listOf("drop", "mark")) err("$vf.$k", "one of 'drop', 'mark'")
                if (fs.containsKey("secondLook") && !isBool(fs["secondLook"])) err("$vf.secondLook", "true or false")
            }
            if (!master) err(vf, "only with output master")
        }
        if (!StepParts.runs(source)) o(source["finish"])?.let { fin ->
            keys(err, "source.finish", fin, listOf("fileLanguages", "subtitles", "on"))
            fin["fileLanguages"]?.let { fl ->
                val ff = "source.finish.fileLanguages"
                val flo = o(fl)
                if (flo == null) err(ff, "an object { probe, when }")
                else {
                    keys(err, ff, flo, listOf("probe", "when"))
                    if (str(flo["probe"]) != "ts") err("$ff.probe", "only 'ts'")
                    if (str(flo["when"]) !in listOf("now", "later")) err("$ff.when", "one of 'now', 'later'")
                }
                if (!isTrue(media["mediaPlaylistRow"])) err(ff, "needs media.mediaPlaylistRow")
            }
            fin["subtitles"]?.let { fs ->
                val sf = "source.finish.subtitles"
                val fso = o(fs)
                if (fso == null) err(sf, "an object { waitMs, keepLate }")
                else {
                    keys(err, sf, fso, listOf("waitMs", "keepLate"))
                    if (!intIn(fso["waitMs"], 0, 2000)) err("$sf.waitMs", "whole milliseconds 0 to 2000")
                    if (fso.containsKey("keepLate") && !isBool(fso["keepLate"])) err("$sf.keepLate", "true or false")
                }
                if (o(o(source["subtitles"])?.get("request")) == null) err(sf, "needs subtitles.request")
            }
        }
    }

    class Retry(val on: Set<Int>, val times: Int, val delayMs: Long)
    class Entries(val at: String?, val keyAs: String, val noneDropped: Boolean)

    /** The settings of one checked source; null / false = off. */
    class Opts(src: JsonObject) {
        private val fields = o(src["fields"])
        private val media = o(src["media"])
        val entries: Entries? = o(fields?.get("entries"))?.let { Entries(str(it["at"]), str(it["keyAs"]) ?: "key", str(it["noneIs"]) == "dropped") }
        val mastersMax: Int? = whole(fields?.get("mastersMax"))?.toInt()
        val widthOrHeight: Boolean = str(fields?.get("qualityRule")) == "widthOrHeight"
        val partialTransient: Boolean = str(o(src["sources"])?.get("partialOn")) == "transient"
        val fromAnswerOnly: Boolean = isTrue(o(src["lengthProof"])?.get("fromAnswerOnly"))
        val retry: Retry? = o(media?.get("retry"))?.let { r ->
            Retry((r["on"] as? JsonArray).orEmpty().mapNotNull { whole(it)?.toInt() }.toSet(), whole(r["times"])?.toInt() ?: 0, whole(r["delayMs"]) ?: 0L)
        }
        val mediaPlaylistRow: Boolean = isTrue(media?.get("mediaPlaylistRow"))
        val mediaTimeoutMs: Long? = whole(media?.get("timeoutMs"))
        /** verdict kind -> "drop" | "mark"; secondLook. */
        val firstSegment: Map<String, String>? = o(o(src["verify"])?.get("firstSegment"))?.let { fs -> VERDICTS.mapNotNull { k -> str(fs[k])?.let { k to it } }.toMap() }
        val secondLook: Boolean = isTrue(o(o(src["verify"])?.get("firstSegment"))?.get("secondLook"))
        val decodeField: String? = str(o(src["decode"])?.get("field"))
        val rootList: Boolean = o(src["subtitles"])?.get("rootList") == JsonPrimitive(true)
        /** True when one key of this file is on. */
        val anyOn: Boolean = entries != null || mastersMax != null || widthOrHeight || partialTransient || fromAnswerOnly || retry != null ||
            mediaPlaylistRow || mediaTimeoutMs != null || firstSegment != null || decodeField != null || o(src["finish"]) != null
    }

    /** W1 fields.entries: an object's own keys whose values are objects, in key order; the key copied in as [keyAs]. null = not an object. */
    fun entriesOf(value: JsonElement?, keyAs: String): List<JsonObject>? {
        if (value !is JsonObject) return null
        return value.entries.filter { it.value is JsonObject }.map { (k, v) -> JsonObject((v as JsonObject) + (keyAs to JsonPrimitive(k))) }
    }

    /** W23 qualityRule 'widthOrHeight': the top-bandwidth variant, width or height decides (Node masterRow.tierWidthOrHeight). */
    fun tierWidthOrHeight(levels: List<Level>): Int? {
        val top = levels.maxByOrNull { it.bandwidth } ?: return null
        val w = top.width; val h = top.height
        return when {
            w >= 3200 || h >= 2000 -> 2160
            w >= 2400 || h >= 1400 -> 1440
            w >= 1800 || h >= 1000 -> 1080
            w >= 1200 || h >= 700 -> 720
            w >= 800 || h >= 460 -> 480
            w >= 600 || h >= 340 -> 360
            else -> null
        }
    }

    private val ENDLIST = Regex("^#EXT-X-ENDLIST\\s*$", RegexOption.MULTILINE)
    private val EXTINF = Regex("^#EXTINF:\\s*([0-9.]+)", RegexOption.MULTILINE)

    /** hls.isMedia: a playlist with segments and no variants. */
    fun isMediaPlaylist(text: String): Boolean = text.trimStart().startsWith("#EXTM3U") && !text.contains("#EXT-X-STREAM-INF") && text.contains("#EXTINF")

    /** W18 mediaPlaylistRow: a media playlist is one Auto row, no levels, no renditions (Node rowFromMaster `single`). */
    fun mediaRow(url: String, provider: String, label: String, headers: Map<String, String>): Resolved =
        Resolved(provider = provider, label = label, url = url, headers = headers, segmentToken = null, audio = emptyList(),
            levels = emptyList(), codecs = null, key = "$provider-" + SourceKey.of(url))

    /** W19: the seconds of a finished media playlist (#EXT-X-ENDLIST), else null. */
    fun answerSeconds(text: String): Double? {
        if (!ENDLIST.containsMatchIn(text)) return null
        return EXTINF.findAll(text).sumOf { it.groupValues[1].toDoubleOrNull() ?: 0.0 }.takeIf { it > 0 }
    }

    /**
     * W22 trackName 'raw': every AUDIO rendition as written (no group filter), an untagged one named by its NAME.
     * Node masterRow.js with raw: language = canonical(LANGUAGE) || NAME.
     */
    fun rawAudio(text: String, url: String): List<AudioTrack> = text.lines().map { it.trim() }.filter { it.startsWith("#EXT-X-MEDIA:") }
        .map { com.chitram.app.resolve.Hls.attrs(it) }.filter { it["TYPE"] == "AUDIO" }
        .map { a ->
            val code = a["LANGUAGE"]?.trim()?.takeIf { it.isNotEmpty() }
            val lang = code ?: a["NAME"]?.trim()?.takeIf { it.isNotEmpty() }
            AudioTrack(lang, a["NAME"], a["DEFAULT"] == "YES", tagged = true,
                uri = a["URI"]?.let { com.chitram.app.resolve.Hls.resolve(it, url) }, channels = a["CHANNELS"]?.substringBefore('/')?.toIntOrNull(), codec = a["CODECS"])
        }

    /**
     * W4 languages.stated 'hint': the link's language goes on the row only when a rendition names it
     * (its language or its NAME). Never guessed: no rendition naming it = the row keeps its own languages.
     */
    fun statedHint(row: Resolved, stated: String?): Resolved {
        val s = stated?.trim().orEmpty()
        val want = Grammar.canonicalLanguage(s)
        val confirmed = s.isNotEmpty() && want != null && row.audio.any { a -> listOf(a.language, a.name).any { v -> v != null && Grammar.canonicalLanguage(v) == want } }
        val langs = (listOfNotNull(if (confirmed) want else null) + row.languages).distinct()
        return row.copy(languages = langs)
    }

    /** W21 sources.partialOn 'transient': a 5xx, timeout or network error; a 4xx or an unplayable answer is not. */
    fun isTransient(status: Int?, notPlayable: Boolean): Boolean = when {
        status != null -> status >= 500
        notPlayable -> false
        else -> true
    }
}
