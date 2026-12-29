package com.chitram.app.engine

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * Engine 3 step-part keys on the device (Node providers/types/steps: 1asks.js, 4rows.js, 3proof.js).
 * This file holds the key lists and the checks; [StepPartsRun] runs them.
 *
 * The device runs these keys only for a source whose rows are built from its answer without a
 * read (`fields.files`). Such a source is run by [StepPartsRun] alone, so every key it does not
 * run is refused here ("not with fields.files on the device"): nothing is accepted and skipped
 * by the general flow. Keys the server runs and the device states another way are listed in
 * [SERVER_SIDE] with the reason; none of them can add a row, a language or a subtitle.
 *
 * No server names here.
 */
object StepParts {
    /** Source keys (engine 3) this part owns. */
    val SOURCE_KEYS = setOf("throttle", "verify", "finish", "playback", "requestHeadersMax")
    /** Keys inside engine 3 blocks this part adds. */
    private val BLOCK_KEYS: Map<String, Set<String>> = mapOf(
        "hosts" to setOf("pairs"),
        "sources" to setOf("noRowsError", "learnOrder", "readInTurn"),
        "media" to setOf("containerProbe", "route"),
    )
    val WALK_KEYS = setOf("failStatus", "goneCheck")
    val ASK_EACH_KEYS = setOf("plain", "query")
    val PICK_KEYS = setOf("dropCodecs")
    val FIELD_KEYS = setOf("files", "subtitles", "rowText", "variant")
    val SUBTITLE_KEYS = setOf("asListed")

    /**
     * Keys the server runs that the device states another way (none can add or lose a row's
     * language, subtitle, quality or header):
     * - verify.firstSegment: the device plays the row and fails over on a dead segment (PlayerVm).
     * - finish.fileLanguages: the device reads file languages after the first frame (FileTags).
     * - sources.learnOrder: an order hint only; the device asks in the listed order.
     * - media.containerProbe.urlSuffix: the device states the kind in Resolved.progressive.
     * - hosts.pairs.frontHeal: the device uses the served pairs (hosts.pairs.fromConfig).
     */
    val SERVER_SIDE = listOf("verify.firstSegment", "finish.fileLanguages", "sources.learnOrder", "media.containerProbe.urlSuffix", "hosts.pairs.frontHeal")

    /** Request headers per set: Node jsonSource2 HEADERS_MAX and REQUEST_HEADERS_CEILING. */
    const val HEADERS_MAX = 10
    private const val REQUEST_HEADERS_CEILING = 16

    /** Source keys a [runs] source may write, and the block keys inside each. Anything else is refused. */
    private val RUN_KEYS: Map<String, Set<String>?> = mapOf(
        "engine" to null, "accepts" to null, "base" to null, "requests" to null, "statuses" to null, "output" to null,
        "fields" to setOf("url", "files", "subtitles", "rowText", "variant"),
        "subtitles" to null, "throttle" to null, "verify" to null, "finish" to null, "playback" to null, "requestHeadersMax" to null,
        "hosts" to setOf("walk", "pairs"),
        "sources" to setOf("mode", "afterMs", "firstErrorStops", "noRowsError", "learnOrder", "readInTurn", "askEach"),
        "media" to setOf("containerProbe", "route"),
        "pageProof" to setOf("idInAddress"),
        "pick" to setOf("item", "notHereWhen", "dropCodecs"),
    )

    private val ORIGIN = Regex("^https://[A-Za-z0-9.-]+(:\\d{1,5})?$")
    private val WORD = Regex("^[A-Za-z0-9_.-]{1,40}$")
    private val KIND = setOf("mp4", "mkv", "hls")
    private val HEADER_NAME = Regex("^[A-Za-z0-9-]{1,40}$")
    private val ONE_LINE_BAD = Regex("[\\r\\n\\u2028\\u2029\\u0000-\\u001f\\u007f]")
    private val TOKEN = Regex("\\{([^{}]*)\\}")
    private const val DAY = 86_400_000L

    private fun obj(v: JsonElement?) = v as? JsonObject
    private fun str(v: JsonElement?): String? = (v as? JsonPrimitive)?.takeIf { it.isString }?.content
    private fun whole(v: JsonElement?): Long? = (v as? JsonPrimitive)?.takeIf { !it.isString && v !is JsonNull }?.content?.toLongOrNull()
    private fun isTrue(v: JsonElement?) = v == JsonPrimitive(true)
    private fun isBool(v: JsonElement?) = v == JsonPrimitive(true) || v == JsonPrimitive(false)
    private fun pathOk(v: JsonElement?, blankOk: Boolean = false): Boolean = str(v)?.let { (blankOk && it.isEmpty()) || Grammar.pathValid(it) } == true
    private fun pathList(v: JsonElement?): Boolean = pathOk(v) || (v is JsonArray && v.size in 1..4 && v.all { pathOk(it) })

    /** Block keys this part adds to [block]. */
    fun blockKeys(block: String): Set<String> = BLOCK_KEYS[block].orEmpty()

    /** True when [source]'s rows are built from its answer without a read: [StepPartsRun] runs it. */
    fun runs(source: JsonObject): Boolean = obj(obj(source["fields"])?.get("files")) != null

    /** source.requestHeadersMax when valid, else [HEADERS_MAX]. */
    fun requestHeadersMax(source: JsonObject): Int =
        whole(source["requestHeadersMax"])?.takeIf { it in (HEADERS_MAX + 1)..REQUEST_HEADERS_CEILING }?.toInt() ?: HEADERS_MAX

    /** Value names this part gives before step 0: query text (askEach.query or plain) and the host's front (hosts.pairs). */
    fun valuesBefore(source: JsonObject): List<String> {
        val a = obj(obj(source["sources"])?.get("askEach"))
        return listOfNotNull("query".takeIf { a != null && (a.containsKey("query") || a.containsKey("plain")) },
            "front".takeIf { obj(obj(source["hosts"])?.get("pairs")) != null })
    }

    /** Value names written {v.<name>?} (blank = nothing) in a request address. */
    fun queryValues(source: JsonObject): List<String> = valuesBefore(source).filter { it == "query" }

    /** Every step-part key [source] writes, as a field path. */
    private fun written(source: JsonObject): List<String> {
        val out = ArrayList<String>()
        for (k in SOURCE_KEYS) if (source.containsKey(k)) out += "source.$k"
        for ((b, keys) in BLOCK_KEYS) for (k in keys) if (obj(source[b])?.containsKey(k) == true) out += "source.$b.$k"
        val walk = obj(obj(source["hosts"])?.get("walk"))
        for (k in WALK_KEYS) if (walk?.containsKey(k) == true) out += "source.hosts.walk.$k"
        val ask = obj(obj(source["sources"])?.get("askEach"))
        for (k in ASK_EACH_KEYS) if (ask?.containsKey(k) == true) out += "source.sources.askEach.$k"
        for (k in PICK_KEYS) if (obj(source["pick"])?.containsKey(k) == true) out += "source.pick.$k"
        for (k in FIELD_KEYS) if (obj(source["fields"])?.containsKey(k) == true) out += "source.fields.$k"
        for (k in SUBTITLE_KEYS) if (obj(source["subtitles"])?.containsKey(k) == true) out += "source.subtitles.$k"
        if (obj(source["subtitles"])?.containsKey("rootList") == true) out += "source.subtitles.rootList"
        return out
    }

    /** Checks the step-part keys of an engine 3 [source]. [err] is SourceSpec's checker. */
    fun check(source: JsonObject, err: (String, String) -> Unit) {
        val keys = written(source)
        if (keys.isEmpty()) return
        if (!runs(source)) {
            // requestHeadersMax is a plain request rule; the rest need the answer-built rows.
            // A whole block the engine runs only inside step parts stays an unknown field elsewhere.
            // verify and finish in the general flow are MasterKeys' (wave 2 W6 to W8).
            for (k in keys) if (k != "source.requestHeadersMax" && k != "source.subtitles.rootList" && k != "source.verify" && k != "source.finish")
                err(k, if (k.removePrefix("source.") in SOURCE_KEYS) "unknown field" else "only with fields.files on the device (rows built from the answer)")
            checkHeadersMax(source, err)
            return
        }
        for ((k, v) in source) {
            if (k !in RUN_KEYS) { err("source.$k", "not with fields.files on the device"); continue }
            val allowed = RUN_KEYS[k] ?: continue
            obj(v)?.keys?.forEach { bk -> if (bk !in allowed && bk != "on") err("source.$k.$bk", "not with fields.files on the device") }
        }
        for (b in listOf("hosts", "sources", "media", "pageProof", "throttle", "verify", "finish", "playback")) {
            if (str(obj(source[b])?.get("on")) == "server") err("source.$b.on", "a fields.files source runs whole on one side: not 'server' on the device")
        }
        if (str(source["output"]) != "master") err("source.fields.files", "needs output 'master' (the files are built without a read)")
        val steps = (source["requests"] as? JsonArray)?.mapNotNull { obj(it) }.orEmpty()
        if (steps.size != 1) err("source.requests", "one step with fields.files on the device")
        val ask = obj(obj(source["sources"])?.get("askEach"))
        if (ask != null && str(ask["fromStep"]) != str(steps.firstOrNull()?.get("name"))) err("source.sources.askEach.fromStep", "the one request step")
        val mode = str(obj(source["sources"])?.get("mode"))
        if (mode != null && mode != "hedge" && mode != "inTurn") err("source.sources.mode", "'hedge' or 'inTurn' with fields.files on the device")
        checkHeadersMax(source, err)
        checkAsks(source, ask, err)
        checkHosts(source, err)
        checkRows(source, err)
        checkProofAndFinish(source, err)
    }

    private fun checkHeadersMax(source: JsonObject, err: (String, String) -> Unit) {
        if (source.containsKey("requestHeadersMax") && whole(source["requestHeadersMax"])?.let { it in (HEADERS_MAX + 1)..REQUEST_HEADERS_CEILING } != true)
            err("source.requestHeadersMax", "a whole number ${HEADERS_MAX + 1} to $REQUEST_HEADERS_CEILING")
    }

    private fun checkAsks(source: JsonObject, ask: JsonObject?, err: (String, String) -> Unit) {
        val at = "source.sources.askEach"
        val sv = obj(source["sources"])
        val asName = str(ask?.get("as"))
        ask?.get("plain")?.let { p ->
            val o = obj(p)
            if (o == null) err("$at.plain", "an object { at, label }")
            else {
                for (k in o.keys) if (k != "at" && k != "label") err("$at.plain.$k", "unknown field")
                if (str(o["at"]) !in listOf("first", "last")) err("$at.plain.at", "'first' or 'last'")
                if (o.containsKey("label") && str(o["label"])?.let { WORD.matches(it) } != true) err("$at.plain.label", "a short name")
                val words = (ask?.get("list") as? JsonArray)?.mapNotNull { str(it) }.orEmpty()
                if (plainLabel(o) in words) err("$at.plain.label", "not a word of sources.askEach.list")
            }
        }
        ask?.get("query")?.let { q ->
            val o = obj(q)
            if (o == null) err("$at.query", "an object { each, extra }")
            else {
                for (k in o.keys) if (k != "each" && k != "extra") err("$at.query.$k", "unknown field")
                val each = str(o["each"])
                if (each == null || asName == null || !each.contains("{v.$asName}") || !(each.startsWith("?") || each.startsWith("&")) || each.length > 80 ||
                    TOKEN.findAll(each).any { it.groupValues[1] != "v.$asName" })
                    err("$at.query.each", "query text starting ? or & that holds {v.${asName ?: "<as>"}}")
                o["extra"]?.let { x ->
                    val xo = obj(x)
                    if (xo == null || xo.values.any { v -> str(v)?.let { Regex("^[?&][A-Za-z0-9_=&.-]{0,39}$").matches(it) } != true }) err("$at.query.extra", "item value to short query text")
                }
            }
        }
        if (sv == null) return
        sv["noRowsError"]?.let { if (str(it) != "firstSource") err("source.sources.noRowsError", "'firstSource'") }
        sv["readInTurn"]?.let { if (!isTrue(it)) err("source.sources.readInTurn", "true or absent") }
        sv["learnOrder"]?.let { l ->
            val o = obj(l)
            if (o == null) err("source.sources.learnOrder", "an object { reprobeMs, budgetCutWrites }")
            else {
                for (k in o.keys) if (k != "reprobeMs" && k != "budgetCutWrites") err("source.sources.learnOrder.$k", "unknown field")
                if (o.containsKey("reprobeMs") && whole(o["reprobeMs"])?.let { it in 60_000..7 * DAY } != true) err("source.sources.learnOrder.reprobeMs", "ms 60000 to 7 days")
                if (o.containsKey("budgetCutWrites") && o["budgetCutWrites"] != JsonPrimitive(false)) err("source.sources.learnOrder.budgetCutWrites", "only false")
            }
        }
        if ((sv.containsKey("readInTurn") || sv.containsKey("noRowsError") || sv.containsKey("learnOrder")) && ask == null) err("source.sources", "readInTurn, noRowsError and learnOrder need sources.askEach")
    }

    private fun checkHosts(source: JsonObject, err: (String, String) -> Unit) {
        val h = obj(source["hosts"]) ?: return
        val walk = obj(h["walk"])
        walk?.get("failStatus")?.let { if (str(it) != "rank") err("source.hosts.walk.failStatus", "'rank'") }
        walk?.get("goneCheck")?.let { if (whole(it) != 410L) err("source.hosts.walk.goneCheck", "410") }
        val p = h["pairs"] ?: return
        val f = "source.hosts.pairs"
        val o = obj(p)
        if (o == null) { err(f, "an object { list, frontHeal, fromConfig }"); return }
        for (k in o.keys) if (k !in setOf("list", "frontHeal", "fromConfig")) err("$f.$k", "unknown field")
        val l = o["list"] as? JsonArray
        if (l == null || l.size !in 1..4 || l.any { e -> obj(e)?.let { x -> x.keys == setOf("host", "front") && bareOrigin(str(x["host"])) && bareOrigin(str(x["front"])) } != true })
            err("$f.list", "1 to 4 { host, front } https origins")
        if (o.containsKey("frontHeal") && !isBool(o["frontHeal"])) err("$f.frontHeal", "true or false")
        o["fromConfig"]?.let { fc ->
            val c = obj(fc)
            if (c == null || c.keys != setOf("field", "host", "front") || c.values.any { v -> str(v)?.let { WORD.matches(it) } != true }) err("$f.fromConfig", "{ field, host, front } names")
        }
    }

    private fun checkRows(source: JsonObject, err: (String, String) -> Unit) {
        val fields = obj(source["fields"]) ?: return
        val f = "source.fields"
        val files = obj(fields["files"])!!
        for (k in files.keys) if (k !in setOf("path", "url", "else", "quality", "codec", "height", "qualityDefault", "plainRow")) err("$f.files.$k", "not run on the device")
        if (!pathOk(files["path"])) err("$f.files.path", "a dotted path")
        if (!pathOk(files["url"])) err("$f.files.url", "a dotted path")
        for (k in listOf("else", "quality", "codec", "height")) if (files.containsKey(k) && !pathOk(files[k])) err("$f.files.$k", "a dotted path")
        if (files.containsKey("qualityDefault") && str(files["qualityDefault"])?.let { Regex("^[0-9]{3,4}p$").matches(it) } != true) err("$f.files.qualityDefault", "a quality like 1080p")
        if (files.containsKey("plainRow") && !isTrue(files["plainRow"])) err("$f.files.plainRow", "true or absent")
        fields["subtitles"]?.let { s ->
            val o = obj(s)
            if (o == null) err("$f.subtitles", "an object { path, url, lang, idPrefix }")
            else {
                for (k in o.keys) if (k !in setOf("path", "url", "lang", "idPrefix")) err("$f.subtitles.$k", "unknown field")
                if (!pathOk(o["path"])) err("$f.subtitles.path", "a dotted path")
                for (k in listOf("url", "lang")) if (!pathList(o[k])) err("$f.subtitles.$k", "a dotted path or 1 to 4")
                if (o.containsKey("idPrefix") && str(o["idPrefix"])?.let { WORD.matches(it) } != true) err("$f.subtitles.idPrefix", "a short name")
            }
        }
        fields["rowText"]?.let { r ->
            val o = obj(r)
            if (o == null) err("$f.rowText", "an object { name, title, labelPath }")
            else {
                for (k in o.keys) if (k !in setOf("name", "title", "labelPath")) err("$f.rowText.$k", "unknown field")
                val t = str(o["title"])
                if (t == null || t.length > 80 || ONE_LINE_BAD.containsMatchIn(t) || TOKEN.findAll(t).any { !Regex("^linkLabel(\\|[^{}|]{1,20})?$").matches(it.groupValues[1]) } ||
                    TOKEN.replace(t, "").any { it == '{' || it == '}' }) err("$f.rowText.title", "text up to 80 characters; only {linkLabel} or {linkLabel|fallback}")
                if (o.containsKey("name") && str(o["name"]) == null) err("$f.rowText.name", "text")
                if (o.containsKey("labelPath") && !pathOk(o["labelPath"])) err("$f.rowText.labelPath", "a dotted path")
            }
        }
        fields["variant"]?.let { if (!isTrue(it)) err("$f.variant", "true (the row carries its ask name)") }
        obj(source["pick"])?.get("dropCodecs")?.let { d ->
            val o = obj(d)
            val ok = o != null && o.keys.all { it in setOf("codecs", "path", "allDroppedRow") } && pathOk(o["path"]) &&
                (o["codecs"] as? JsonArray)?.let { c -> c.size in 1..4 && c.all { x -> str(x)?.let { Regex("^[a-z0-9]{1,10}$").matches(it) } == true } } == true &&
                (!o.containsKey("allDroppedRow") || str(o["allDroppedRow"]) == "sourceUrl")
            if (!ok) err("source.pick.dropCodecs", "{ codecs: [codec], path, allDroppedRow: 'sourceUrl' }")
        }
        val pick = obj(source["pick"])
        if (pick != null && pick.containsKey("item") && str(pick["item"]) != "") err("source.pick.item", "'' (the answer is the item) with fields.files on the device")
        val media = obj(source["media"])
        media?.get("containerProbe")?.let { c ->
            val o = obj(c)
            val ok = o != null && o.keys.all { it in setOf("timeoutMs", "fallback", "fallbackWhenListed", "urlSuffix") } &&
                whole(o["timeoutMs"])?.let { it in 100..10_000 } == true && str(o["fallback"]) in KIND &&
                (!o.containsKey("fallbackWhenListed") || str(o["fallbackWhenListed"]) in KIND) && (!o.containsKey("urlSuffix") || isBool(o["urlSuffix"]))
            if (!ok) err("source.media.containerProbe", "{ timeoutMs 100 to 10000, fallback and fallbackWhenListed mp4 | mkv | hls, urlSuffix }")
        }
        media?.get("route")?.let { r ->
            val il = obj(obj(r)?.get("inlinePlaylist"))
            val ok = obj(r)?.keys == setOf("inlinePlaylist") && il != null && il.keys.all { it == "path" || it == "names" } && pathOk(il["path"]) &&
                str(il["names"])?.let { it.length in 1..80 && Grammar.patternValid("^(?:$it)$") } == true
            if (!ok) err("source.media.route", "{ inlinePlaylist: { path, names } } (mpdToHls is not run on the device)")
        }
        val subs = obj(source["subtitles"])
        if (subs != null) {
            if (subs.containsKey("asListed") && !isTrue(subs["asListed"])) err("source.subtitles.asListed", "true or absent")
            if (subs["rootList"] == JsonPrimitive(true) && !subs.containsKey("request")) err("source.subtitles.rootList", "only with subtitles.request on the device")
        }
        obj(source["playback"])?.let { pb ->
            for (k in pb.keys) if (k != "headers") err("source.playback.$k", "unknown field")
            val h = obj(pb["headers"])
            if (h == null || h.size !in 1..HEADERS_MAX) err("source.playback.headers", "1 to $HEADERS_MAX { Header: template }")
            else for ((k, x) in h) {
                val hf = "source.playback.headers.$k"
                val v = str(x)
                if (!HEADER_NAME.matches(k) || SourceSpec.BAD_HEADER.matches(k)) { err(hf, "bad or refused header name"); continue }
                if (v == null || v.isEmpty() || v.length > 300 || ONE_LINE_BAD.containsMatchIn(v)) { err(hf, "value must be one line up to 300 characters"); continue }
                if (SourceSpec.SECRET_NAME.containsMatchIn(k) || SourceSpec.looksSecret(v)) { err(hf, "looks like a secret"); continue }
                if (TOKEN.findAll(v).any { it.groupValues[1] !in setOf("base", "v.front") } || TOKEN.replace(v, "").any { it == '{' || it == '}' }) err(hf, "only {base} and {v.front}")
                if (v.contains("{v.front}") && obj(obj(source["hosts"])?.get("pairs")) == null) err(hf, "{v.front} needs hosts.pairs")
            }
        }
        obj(source["throttle"])?.let { t ->
            for (k in t.keys) if (k != "challenge") err("source.throttle.$k", "not run on the device")
            t["challenge"]?.let { c ->
                val o = obj(c)
                val ok = o != null && o.keys.all { it == "pattern" || it == "header" } && str(o["pattern"])?.let { it.length <= 200 && Grammar.patternValid(it) } == true &&
                    (!o.containsKey("header") || str(o["header"])?.let { HEADER_NAME.matches(it) } == true)
                if (!ok) err("source.throttle.challenge", "{ pattern, header }")
            }
        }
    }

    private fun checkProofAndFinish(source: JsonObject, err: (String, String) -> Unit) {
        obj(source["verify"])?.let { v ->
            for (k in v.keys) if (k != "firstSegment") err("source.verify.$k", "unknown field")
            val fs = obj(v["firstSegment"])
            if (v.containsKey("firstSegment") && (fs == null || fs.keys.any { it !in setOf("on", "short", "page", "fresh") })) err("source.verify.firstSegment", "{ on, short, page, fresh }")
        }
        obj(source["finish"])?.let { fin ->
            for (k in fin.keys) if (k != "fileLanguages" && k != "subtitles") err("source.finish.$k", "unknown field")
            fin["fileLanguages"]?.let { fl -> if (obj(fl)?.keys?.all { it in setOf("probe", "from", "when") } != true) err("source.finish.fileLanguages", "{ probe, from, when }") }
            fin["subtitles"]?.let { s ->
                val o = obj(s)
                val ok = o != null && o.keys.all { it in setOf("waitMs", "keepLate", "onlyWhenNone", "onAnsweringHost") } && whole(o["waitMs"])?.let { it in 0..5_000 } == true &&
                    listOf("keepLate", "onlyWhenNone", "onAnsweringHost").all { !o.containsKey(it) || isBool(o[it]) }
                if (!ok) err("source.finish.subtitles", "{ waitMs 0 to 5000, keepLate, onlyWhenNone, onAnsweringHost }")
                if (obj(source["subtitles"])?.containsKey("request") != true) err("source.finish.subtitles", "needs subtitles.request")
            }
        }
    }

    private fun bareOrigin(v: String?): Boolean = v != null && ORIGIN.matches(v) && RelayHosts.publicOrigin(v) == v

    /** The plain ask's label (askEach.plain), "default" when unnamed. */
    fun plainLabel(plain: JsonObject): String = str(plain["label"]) ?: "default"
}
