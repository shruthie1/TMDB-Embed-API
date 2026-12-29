package com.chitram.app.engine

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * Engine 3 phased sources on the device (Node providers/types/steps: asksSession.js, asksPhased.js,
 * asksPlan.js, asksBook.js, 3proof.js, 4rows.js, lateRows.js). A source is one when it writes a
 * page `session` and `sources.mode: "phased"`: one session page per title gives the values every ask
 * sends and the ask list; the plain ask and one ask per item go out at once; each answer lists
 * sources (masters, files, MPD folders); every source is one row whose language its own tag decides
 * (one claim per title wins, record evidence).
 *
 * Such a source is run whole by [PhasedRun]; this file checks it. Every key is listed: a key not
 * listed here is refused, so nothing is accepted and skipped. Keys the server runs and the device
 * states another way are in [SERVER_SIDE] with the reason; none can add or lose a row, a language,
 * a subtitle, a quality or a header. No server names here.
 */
object PhasedParts {
    /**
     * Keys the server runs that the device states another way:
     * - fields.rowText (title, words, notes): display text the server writes; the device runs the name's text
     *   before its first field as the row label and builds the rest (quality, languages, Telugu first) from the row.
     * - sources.partialText: the server's partial note; the device marks the rows incomplete.
     * - sources.partialOn: the server's rule for its error text and cache; on the device every unheard ask
     *   (cut, any error, a 429 pause) makes the answer partial, so the kept list refreshes sooner.
     * - finish.fileLanguages: the device reads file languages after the first frame (FileTags).
     * - verify.firstSegment.disguised, .tracks, .hostGuess: the device plays the row and fails over on a bad
     *   segment (PlayerVm); the refused mark (verify.firstSegment.refused) runs here.
     * - verify.audioRenditions: a dead audio rendition fails over in the player; no label is dropped either way.
     * - pick.countOtherKinds: a filter. Its keep list names the source kinds that count; other kinds are
     *   skipped and counted (PhasedRun keepKinds), never made into a row.
     * - media.route.mpdToHls: the server turns an MPD into HLS; the device plays the signed MPD itself (media3
     *   DASH) with the same language from the same evidence (fromEvidence, fallbackOwnTag).
     */
    val SERVER_SIDE = listOf("fields.rowText", "sources.partialText", "sources.partialOn", "finish.fileLanguages", "verify.firstSegment.disguised",
        "verify.firstSegment.tracks", "verify.firstSegment.hostGuess", "verify.audioRenditions", "pick.countOtherKinds", "media.route.mpdToHls")

    private val TOP = setOf("engine", "accepts", "base", "heal", "hosts", "requestHeadersMax", "exactHeaders", "stepRedirects", "session", "statuses",
        "requests", "sources", "output", "fields", "pick", "playbackHeaders", "subtitles", "media", "languages", "verify", "finish", "late",
        "fileKind", "pageProof")
    private const val HEADERS_CEILING = 16
    private val WORD = Regex("^[A-Za-z][A-Za-z0-9_]{0,39}$")
    private val ORIGIN = Regex("^https://[A-Za-z0-9.-]+(:\\d{1,5})?$")
    private val HOST = Regex("^[A-Za-z0-9.-]{1,253}$")
    private val HEADER_NAME = Regex("^[A-Za-z0-9-]{1,40}$")
    private val ONE_LINE_BAD = Regex("[\\r\\n\\u2028\\u2029\\u0000-\\u001f\\u007f]")
    private val TOKEN = Regex("\\{([^{}]*)\\}")
    private val OPTIONAL = Regex("\\{v\\.([A-Za-z0-9]{1,20})\\?\\}")
    private val ID = Regex("^[a-z0-9_-]{1,32}$")
    private val KIND = Regex("^[a-z0-9]{1,10}$")
    private val TITLE_TOKENS = listOf("base", "tmdb", "season", "episode")

    private fun obj(v: JsonElement?) = v as? JsonObject
    private fun str(v: JsonElement?): String? = (v as? JsonPrimitive)?.takeIf { it.isString }?.content
    private fun whole(v: JsonElement?): Long? = (v as? JsonPrimitive)?.takeIf { !it.isString && v !is JsonNull }?.content?.toLongOrNull()
    private fun isTrue(v: JsonElement?) = v == JsonPrimitive(true)
    private fun isBool(v: JsonElement?) = v == JsonPrimitive(true) || v == JsonPrimitive(false)
    private fun path(v: JsonElement?): Boolean = str(v)?.let { Grammar.pathValid(it) } == true
    private fun pattern(v: JsonElement?): Boolean = str(v)?.let { it.length <= 300 && Grammar.patternValid(it) } == true
    private fun words(v: JsonElement?, ok: (String) -> Boolean, max: Int = 32): Boolean =
        v is JsonArray && v.size in 1..max && v.all { str(it)?.let(ok) == true }
    private fun ms(v: JsonElement?, min: Long, max: Long) = whole(v)?.let { it in min..max } == true

    /** True when [source] is a phased source: [PhasedRun] runs it. */
    fun runs(source: JsonObject): Boolean =
        obj(obj(source["session"])?.get("request")) != null && str(obj(source["sources"])?.get("mode")) == "phased" &&
            obj(obj(source["find"])?.get("titleSearch")) == null

    /** Checks a phased [source] (engine 3). [err] is SourceSpec's checker. */
    fun check(source: JsonObject, err: (String, String) -> Unit) {
        for (k in source.keys) if (k !in TOP) err("source.$k", "not with a phased source on the device")
        fun only(at: String, o: JsonObject, keys: Set<String>) { for (k in o.keys) if (k !in keys) err("$at.$k", "unknown field") }
        fun objAt(at: String, v: JsonElement?): JsonObject? = obj(v) ?: run { if (v != null) err(at, "an object"); null }

        if (str(source["base"])?.let { ORIGIN.matches(it) } != true) err("source.base", "an https origin")
        objAt("source.accepts", source["accepts"])?.let { a ->
            only("source.accepts", a, setOf("movie", "tv", "id"))
            if (a["movie"] != null && !isBool(a["movie"])) err("source.accepts.movie", "true or false")
            if (a["tv"] != null && !isBool(a["tv"])) err("source.accepts.tv", "true or false")
            if (a["id"] != null && str(a["id"]) != "tmdb") err("source.accepts.id", "'tmdb'")
        } ?: err("source.accepts", "required")
        objAt("source.heal", source["heal"])?.let { h ->
            only("source.heal", h, setOf("startHost"))
            h["startHost"]?.let { s -> if (obj(s)?.keys != setOf("seedField") || str(obj(s)?.get("seedField"))?.let { WORD.matches(it) } != true) err("source.heal.startHost", "{ seedField }") }
        }
        // hosts.walk: the other addresses, in order, after the seed field and source.base (PhasedRun.hostsOf).
        objAt("source.hosts", source["hosts"])?.let { h ->
            only("source.hosts", h, setOf("walk"))
            objAt("source.hosts.walk", h["walk"])?.let { w ->
                only("source.hosts.walk", w, setOf("list"))
                val l = w["list"] as? JsonArray
                if (l == null || l.size !in 1..4 || !l.all { v -> str(v)?.let { ORIGIN.matches(it) && RelayHosts.publicOrigin(it) == it } == true }) err("source.hosts.walk.list", "1 to 4 https origins")
            } ?: err("source.hosts.walk", "required")
        }
        val headersMax = whole(source["requestHeadersMax"])?.toInt() ?: StepParts.HEADERS_MAX
        if (source.containsKey("requestHeadersMax") && headersMax !in 1..HEADERS_CEILING) err("source.requestHeadersMax", "a whole number 1 to $HEADERS_CEILING")
        if (source.containsKey("exactHeaders") && !isTrue(source["exactHeaders"])) err("source.exactHeaders", "true or absent")
        if (source.containsKey("stepRedirects") && str(source["stepRedirects"]) != "answer") err("source.stepRedirects", "'answer'")
        if (source.containsKey("output") && str(source["output"]) != "master") err("source.output", "'master'")
        if (source.containsKey("fileKind") && str(source["fileKind"]) != "hls") err("source.fileKind", "'hls'")
        objAt("source.statuses", source["statuses"])?.let { s ->
            only("source.statuses", s, setOf("notListed", "throttled"))
            for ((k, v) in s) if (v !is JsonArray || v.any { whole(it)?.let { n -> n in 100..599 } != true }) err("source.statuses.$k", "a list of HTTP statuses")
        }

        // session: one page request
        val session = obj(source["session"])!!
        only("source.session", session, setOf("request"))
        val set = obj(session["request"])!!
        only("source.session.request", set, setOf("url", "read", "headers", "value", "markerWithoutValue", "failOn", "onError", "stepMs"))
        urlSpec("source.session.request.url", set["url"], TITLE_TOKENS, err)
        if (set.containsKey("read") && str(set["read"]) !in listOf("page", "json")) err("source.session.request.read", "'page' or 'json'")
        headers("source.session.request.headers", set["headers"], TITLE_TOKENS, headersMax, err)
        val values = obj(set["value"])
        if (values == null || values.isEmpty() || values.size > 4) err("source.session.request.value", "one to four named values")
        values?.forEach { (n, v) ->
            val at = "source.session.request.value.$n"
            if (!Regex("^[A-Za-z][A-Za-z0-9]{0,19}$").matches(n) || n == "url" || n == "query") err(at, "a value name: a letter, then up to 19 letters or digits; not url or query")
            when {
                v is JsonObject -> {
                    only(at, v, setOf("pattern", "decode", "max"))
                    if (!pattern(v["pattern"])) err("$at.pattern", "a pattern with one group")
                    if (v.containsKey("decode") && str(v["decode"]) != "jsonString") err("$at.decode", "'jsonString'")
                    if (v.containsKey("max") && !ms(v["max"], 1, 65536)) err("$at.max", "1 to 65536")
                }
                str(set["read"]) == "json" && path(v) -> {}
                else -> err(at, "{ pattern, decode, max }, or a path with read 'json'")
            }
        }
        objAt("source.session.request.markerWithoutValue", set["markerWithoutValue"])?.let { m ->
            only("source.session.request.markerWithoutValue", m, setOf("pattern", "status"))
            if (!pattern(m["pattern"])) err("source.session.request.markerWithoutValue.pattern", "a pattern")
            if (!ms(m["status"], 400, 599)) err("source.session.request.markerWithoutValue.status", "an HTTP status 400 to 599")
        }
        if (set.containsKey("failOn") && com.chitram.app.engine.parts.SessionStep.failOnOf(str(set["failOn"])) == null) err("source.session.request.failOn", "'>=NNN' then any '!NNN'")
        if (set.containsKey("onError") && str(set["onError"]) != "continue") err("source.session.request.onError", "'continue'")
        if (set.containsKey("stepMs") && !ms(set["stepMs"], 100, 60_000)) err("source.session.request.stepMs", "ms 100 to 60000")
        val sessionValues = values?.keys.orEmpty().map { "v.$it" } + "v.url"

        // requests: one ask step
        val steps = (source["requests"] as? JsonArray)?.mapNotNull { obj(it) }.orEmpty()
        if (steps.size != 1 || (source["requests"] as JsonArray).size != 1) err("source.requests", "one ask step")
        val step = steps.firstOrNull()
        step?.let { s ->
            only("source.requests.0", s, setOf("name", "url", "headers"))
            if (str(s["name"])?.let { WORD.matches(it) } != true) err("source.requests.0.name", "a step name")
            urlSpec("source.requests.0.url", s["url"], TITLE_TOKENS + sessionValues, err, optional = listOf("query"))
            headers("source.requests.0.headers", s["headers"], TITLE_TOKENS + sessionValues, headersMax, err)
        }

        // sources
        val sv = obj(source["sources"])!!
        only("source.sources", sv, setOf("mode", "phased", "emptyTrust", "partialOn", "askEach", "sourceCoolDown", "partialText"))
        objAt("source.sources.phased", sv["phased"])?.let { p ->
            only("source.sources.phased", p, setOf("stepMs", "reserveMs", "lateMs", "settleMs"))
            for (k in p.keys) if (!ms(p[k], 0, 120_000)) err("source.sources.phased.$k", "ms 0 to 120000")
        } ?: err("source.sources.phased", "required with mode 'phased'")
        if (sv.containsKey("emptyTrust") && str(sv["emptyTrust"]) != "plainOrAll") err("source.sources.emptyTrust", "'plainOrAll'")
        if (sv.containsKey("partialOn") && str(sv["partialOn"]) != "transient") err("source.sources.partialOn", "'transient'")
        val ask = obj(sv["askEach"])
        if (ask == null) err("source.sources.askEach", "required with a phased source")
        ask?.let { a ->
            only("source.sources.askEach", a, setOf("as", "fromStep", "plain", "query", "listPath"))
            val asName = str(a["as"])
            if (asName == null || !Regex("^[A-Za-z][A-Za-z0-9]{0,19}$").matches(asName)) err("source.sources.askEach.as", "a value name")
            if (step != null && str(a["fromStep"]) != str(step["name"])) err("source.sources.askEach.fromStep", "the ask step's name")
            objAt("source.sources.askEach.plain", a["plain"])?.let { p ->
                only("source.sources.askEach.plain", p, setOf("at", "label"))
                if (str(p["at"]) !in listOf("first", "last")) err("source.sources.askEach.plain.at", "'first' or 'last'")
                if (p.containsKey("label") && str(p["label"])?.let { WORD.matches(it) } != true) err("source.sources.askEach.plain.label", "a short name")
            }
            objAt("source.sources.askEach.query", a["query"])?.let { q ->
                only("source.sources.askEach.query", q, setOf("each"))
                val each = str(q["each"])
                if (each == null || asName == null || !each.contains("{v.$asName}") || !(each.startsWith("?") || each.startsWith("&")) || each.length > 80 ||
                    TOKEN.findAll(each).any { it.groupValues[1] != "v.$asName" }) err("source.sources.askEach.query.each", "query text starting ? or & that holds {v.$asName}")
            } ?: err("source.sources.askEach.query", "required")
            objAt("source.sources.askEach.listPath", a["listPath"])?.let { l ->
                val at = "source.sources.askEach.listPath"
                only(at, l, setOf("from", "pattern", "idPattern", "fallback", "cacheMs", "addNamed", "withKept"))
                if (str(l["from"]) != "session") err("$at.from", "'session'")
                if (!pattern(l["pattern"])) err("$at.pattern", "a pattern with one group")
                if (l.containsKey("idPattern") && !pattern(l["idPattern"])) err("$at.idPattern", "a pattern")
                if (l.containsKey("fallback") && !words(l["fallback"], { ID.matches(it) })) err("$at.fallback", "a list of item ids")
                if (l.containsKey("cacheMs") && !ms(l["cacheMs"], 1000, 86_400_000)) err("$at.cacheMs", "ms 1000 to one day")
                if (l.containsKey("addNamed") && !path(l["addNamed"])) err("$at.addNamed", "a dotted path")
                if (l.containsKey("withKept") && !isTrue(l["withKept"])) err("$at.withKept", "true or absent")
            } ?: err("source.sources.askEach.listPath", "required")
        }
        objAt("source.sources.sourceCoolDown", sv["sourceCoolDown"])?.let { c ->
            val at = "source.sources.sourceCoolDown"
            only(at, c, setOf("streak", "coolMs", "never", "pause429Ms", "hostPause429Ms"))
            if (!ms(c["streak"], 1, 20)) err("$at.streak", "1 to 20")
            if (!ms(c["coolMs"], 1000, 86_400_000)) err("$at.coolMs", "ms 1000 to one day")
            if (c.containsKey("never") && c["never"] !is JsonArray) err("$at.never", "a list of item ids")
            (c["never"] as? JsonArray)?.forEach { if (str(it)?.let { s -> ID.matches(s) } != true) err("$at.never", "a list of item ids") }
            for (k in listOf("pause429Ms", "hostPause429Ms")) if (c.containsKey(k) && !ms(c[k], 1000, 86_400_000)) err("$at.$k", "ms 1000 to one day")
        }
        objAt("source.sources.partialText", sv["partialText"])?.let { p ->
            only("source.sources.partialText", p, setOf("unheard", "throttled"))
            for ((k, v) in p) if (str(v)?.let { it.length <= 200 && !ONE_LINE_BAD.containsMatchIn(it) } != true) err("source.sources.partialText.$k", "one line of text")
        }

        checkFields(obj(source["fields"]), ask, err)
        objAt("source.pick", source["pick"])?.let { p ->
            only("source.pick", p, setOf("sameFile", "countOtherKinds"))
            objAt("source.pick.sameFile", p["sameFile"])?.let { s ->
                only("source.pick.sameFile", s, setOf("key", "join"))
                if (str(s["key"]) != "sourceKey") err("source.pick.sameFile.key", "'sourceKey'")
                if (str(s["join"]) != "first") err("source.pick.sameFile.join", "'first'")
            }
            objAt("source.pick.countOtherKinds", p["countOtherKinds"])?.let { c ->
                only("source.pick.countOtherKinds", c, setOf("keep"))
                if (!words(c["keep"], { KIND.matches(it) }, 8)) err("source.pick.countOtherKinds.keep", "a list of kinds")
            }
        }
        headers("source.playbackHeaders", source["playbackHeaders"], listOf("base"), HEADERS_CEILING, err)
        objAt("source.subtitles", source["subtitles"])?.let { s ->
            only("source.subtitles", s, setOf("fromMasterFiles"))
            objAt("source.subtitles.fromMasterFiles", s["fromMasterFiles"])?.let { f ->
                only("source.subtitles.fromMasterFiles", f, setOf("idPrefix"))
                if (f.containsKey("idPrefix") && str(f["idPrefix"])?.let { Regex("^[a-z0-9-]{1,20}$").matches(it) } != true) err("source.subtitles.fromMasterFiles.idPrefix", "a short prefix")
            }
        }
        objAt("source.media", source["media"])?.let { m ->
            only("source.media", m, setOf("timeoutMs", "mediaPlaylistRow", "route", "headerProfiles"))
            if (m.containsKey("timeoutMs") && !ms(m["timeoutMs"], 100, 60_000)) err("source.media.timeoutMs", "ms 100 to 60000")
            if (m.containsKey("mediaPlaylistRow") && !isTrue(m["mediaPlaylistRow"])) err("source.media.mediaPlaylistRow", "true or absent")
            objAt("source.media.route", m["route"])?.let { r ->
                only("source.media.route", r, setOf("mpdToHls"))
                val t = r["mpdToHls"]
                if (t != null && !isTrue(t)) objAt("source.media.route.mpdToHls", t)?.let { o ->
                    only("source.media.route.mpdToHls", o, setOf("fromEvidence", "fallbackOwnTag"))
                    if (o.containsKey("fromEvidence") && !isBool(o["fromEvidence"])) err("source.media.route.mpdToHls.fromEvidence", "true or false")
                    o["fallbackOwnTag"]?.let { codes("source.media.route.mpdToHls.fallbackOwnTag", it, err) }
                }
            }
            objAt("source.media.headerProfiles", m["headerProfiles"])?.let { h ->
                if (h.keys != setOf("alternate")) err("source.media.headerProfiles", "an object { alternate: { header: value } }")
                headers("source.media.headerProfiles.alternate", h["alternate"], listOf("base"), HEADERS_CEILING, err)
            }
        }
        checkLanguages(obj(source["languages"]), err)
        objAt("source.verify", source["verify"])?.let { v ->
            only("source.verify", v, setOf("firstSegment", "audioRenditions"))
            objAt("source.verify.firstSegment", v["firstSegment"])?.let { f ->
                val at = "source.verify.firstSegment"
                only(at, f, setOf("on", "disguised", "refused", "timeoutMs", "tracks", "hostGuess"))
                if (f.containsKey("on") && !words(f["on"], { it == "master" || it == "file" }, 2)) err("$at.on", "'master' and/or 'file'")
                for (k in listOf("disguised", "refused")) if (f.containsKey(k) && str(f[k]) != "mark") err("$at.$k", "'mark'")
                if (f.containsKey("timeoutMs") && !ms(f["timeoutMs"], 100, 30_000)) err("$at.timeoutMs", "ms 100 to 30000")
                if (f.containsKey("tracks") && !isBool(f["tracks"])) err("$at.tracks", "true or false")
                objAt("$at.hostGuess", f["hostGuess"])?.let { g -> only("$at.hostGuess", g, setOf("cacheMs")); if (!ms(g["cacheMs"], 1000, 7 * 86_400_000L)) err("$at.hostGuess.cacheMs", "ms 1000 to 7 days") }
            }
            objAt("source.verify.audioRenditions", v["audioRenditions"])?.let { a ->
                only("source.verify.audioRenditions", a, setOf("timeoutMs"))
                if (a.containsKey("timeoutMs") && !ms(a["timeoutMs"], 100, 30_000)) err("source.verify.audioRenditions.timeoutMs", "ms 100 to 30000")
            }
        }
        objAt("source.finish", source["finish"])?.let { f ->
            only("source.finish", f, setOf("fileLanguages"))
            objAt("source.finish.fileLanguages", f["fileLanguages"])?.let { l ->
                only("source.finish.fileLanguages", l, setOf("probe", "from", "ignoreTags"))
                if (l.containsKey("probe") && str(l["probe"]) != "ts") err("source.finish.fileLanguages.probe", "'ts'")
                if (l.containsKey("from") && str(l["from"]) != "firstSegment") err("source.finish.fileLanguages.from", "'firstSegment'")
                if (l.containsKey("ignoreTags") && !words(l["ignoreTags"], { com.chitram.app.data.Ranking.knownLanguageName(it) != null }, 8)) err("source.finish.fileLanguages.ignoreTags", "a list of languages")
            }
        }
        objAt("source.late", source["late"])?.let { l ->
            only("source.late", l, setOf("lateRows"))
            objAt("source.late.lateRows", l["lateRows"])?.let { r ->
                only("source.late.lateRows", r, setOf("keepMs", "titlesMax"))
                if (!ms(r["keepMs"], 1000, 86_400_000)) err("source.late.lateRows.keepMs", "ms 1000 to one day")
                if (r.containsKey("titlesMax") && !ms(r["titlesMax"], 1, 5000)) err("source.late.lateRows.titlesMax", "1 to 5000")
            }
        }
        objAt("source.pageProof", source["pageProof"])?.let { p ->
            only("source.pageProof", p, setOf("idInAddress"))
            if (p.containsKey("idInAddress") && obj(p["idInAddress"])?.isEmpty() != true) err("source.pageProof.idInAddress", "{}")
        }
    }

    private fun checkFields(f: JsonObject?, ask: JsonObject?, err: (String, String) -> Unit) {
        if (f == null) { err("source.fields", "required"); return }
        val at = "source.fields"
        for (k in f.keys) if (k !in setOf("list", "url", "language", "kind", "mastersMax", "qualityFrom", "fileEntries", "rowText", "variant",
                "bareRows", "codecPattern", "durationFrom", "noReferrer")) err("$at.$k", "unknown field")
        for (k in listOf("list", "url")) if (!path(f[k])) err("$at.$k", "a dotted path")
        for (k in listOf("language", "kind")) if (f.containsKey(k) && !path(f[k])) err("$at.$k", "a dotted path")
        if (f.containsKey("mastersMax") && !ms(f["mastersMax"], 1, 64)) err("$at.mastersMax", "1 to 64")
        if (f.containsKey("qualityFrom") && !words(f["qualityFrom"], { it == "width" || it == "field" }, 2)) err("$at.qualityFrom", "a list of width, field")
        obj(f["fileEntries"])?.let { e ->
            for (k in e.keys) if (k !in setOf("kind", "kinds", "quality")) err("$at.fileEntries.$k", "unknown field")
            if (!path(e["kind"])) err("$at.fileEntries.kind", "a dotted path")
            if (!words(e["kinds"], { KIND.matches(it) }, 8)) err("$at.fileEntries.kinds", "a list of kinds")
            if (e.containsKey("quality") && !path(e["quality"])) err("$at.fileEntries.quality", "a dotted path")
        } ?: run { if (f.containsKey("fileEntries")) err("$at.fileEntries", "an object") }
        f["rowText"]?.let { if (it !is JsonObject) err("$at.rowText", "an object") }
        f["variant"]?.let { v ->
            val o = obj(v)
            if (o == null || o.keys != setOf("plainNamed") || !path(o["plainNamed"])) err("$at.variant", "{ plainNamed: path }")
            else if (obj(ask?.get("plain")) == null) err("$at.variant.plainNamed", "needs sources.askEach.plain")
        }
        if (f.containsKey("bareRows") && !isTrue(f["bareRows"])) err("$at.bareRows", "true or absent")
        f["codecPattern"]?.let { c ->
            val o = obj(c)
            if (o == null || !pattern(o["pattern"]) || (o.containsKey("codec") && str(o["codec"]) !in listOf("hevc", "avc", "av1")) || o.keys.any { it !in setOf("pattern", "codec") })
                err("$at.codecPattern", "{ pattern, codec }")
        }
        if (f.containsKey("durationFrom") && !words(f["durationFrom"], { it in setOf("mp4Head", "mpd", "mediaPlaylist") }, 3)) err("$at.durationFrom", "a list of mp4Head, mpd, mediaPlaylist")
        f["noReferrer"]?.let { n ->
            val o = obj(n)
            if (o == null || !path(o["path"]) || o.keys.any { it !in setOf("path", "keep") } ||
                (o.containsKey("keep") && !words(o["keep"], { HEADER_NAME.matches(it) }, 8))) err("$at.noReferrer", "{ path, keep: [header names] }")
        }
    }

    private fun checkLanguages(l: JsonObject?, err: (String, String) -> Unit) {
        l ?: return
        val at = "source.languages"
        for (k in l.keys) if (k !in setOf("statedText", "stated", "oneClaimWins")) err("$at.$k", "unknown field")
        obj(l["statedText"])?.let { s ->
            for (k in s.keys) if (k !in setOf("none", "noSubtitleWords")) err("$at.statedText.$k", "unknown field")
            if (s.containsKey("none") && !words(s["none"], { it.length in 1..40 }, 16)) err("$at.statedText.none", "a list of words")
            if (s.containsKey("noSubtitleWords") && !isBool(s["noSubtitleWords"])) err("$at.statedText.noSubtitleWords", "true or false")
        }
        obj(l["stated"])?.let { s ->
            for (k in s.keys) if (k != "oneRendition") err("$at.stated.$k", "unknown field")
            obj(s["oneRendition"])?.let { o ->
                for (k in o.keys) if (k !in setOf("genericNames", "zeroRenditions")) err("$at.stated.oneRendition.$k", "unknown field")
                if (o.containsKey("genericNames") && (!pattern(o["genericNames"]) || runCatching { Regex(str(o["genericNames"])!!) }.isFailure)) err("$at.stated.oneRendition.genericNames", "a pattern")
                if (o.containsKey("zeroRenditions") && o["zeroRenditions"] != JsonPrimitive(false)) err("$at.stated.oneRendition.zeroRenditions", "false or absent")
            }
        }
        obj(l["oneClaimWins"])?.let { o ->
            val w = "$at.oneClaimWins"
            for (k in o.keys) if (k !in setOf("language", "acrossAnswers", "keepQualityTwins", "evidence")) err("$w.$k", "unknown field")
            if (com.chitram.app.data.Ranking.knownLanguageName(str(o["language"])) != str(o["language"])) err("$w.language", "a language name")
            if (o.containsKey("acrossAnswers") && !isTrue(o["acrossAnswers"])) err("$w.acrossAnswers", "true or absent")
            if (o.containsKey("keepQualityTwins") && str(o["keepQualityTwins"]) != "file") err("$w.keepQualityTwins", "'file'")
            obj(o["evidence"])?.let { e ->
                for (k in e.keys) if (k !in setOf("mpd", "mp4Head", "timeoutMs", "lateHeaderMs")) err("$w.evidence.$k", "unknown field")
                obj(e["mpd"])?.let { m ->
                    for (k in m.keys) if (k !in setOf("host", "signParams", "codes")) err("$w.evidence.mpd.$k", "unknown field")
                    if (str(m["host"])?.let { HOST.matches(it) } != true) err("$w.evidence.mpd.host", "a host name")
                    if (!words(m["signParams"], { Regex("^[A-Za-z0-9_-]{1,40}$").matches(it) }, 6)) err("$w.evidence.mpd.signParams", "a list of query names")
                    codes("$w.evidence.mpd.codes", m["codes"], err)
                }
                if (e.containsKey("mp4Head") && !isBool(e["mp4Head"])) err("$w.evidence.mp4Head", "true or false")
                if (e.containsKey("timeoutMs") && !ms(e["timeoutMs"], 100, 30_000)) err("$w.evidence.timeoutMs", "ms 100 to 30000")
                // lateHeaderMs: a header read goes on past timeoutMs to this time and re-plans the rows given (PhasedRun.replanLate).
                if (e.containsKey("lateHeaderMs")) {
                    val floor = (whole(e["timeoutMs"]) ?: 2_500L) + 1
                    if (!ms(e["lateHeaderMs"], floor, 60_000)) err("$w.evidence.lateHeaderMs", "ms above timeoutMs, at most 60000")
                    if (!isTrue(e["mp4Head"])) err("$w.evidence.lateHeaderMs", "only with mp4Head true")
                }
            } ?: err("$w.evidence", "required")
        }
    }

    private fun codes(at: String, v: JsonElement?, err: (String, String) -> Unit) {
        val o = obj(v)
        if (o == null || o.isEmpty() || o.size > 40 || o.any { (k, x) -> !Regex("^[a-z]{2,3}$").matches(k) || com.chitram.app.data.Ranking.knownLanguageName(str(x)) != str(x) })
            err(at, "an object { code: language }")
    }

    private fun urlSpec(at: String, v: JsonElement?, tokens: List<String>, err: (String, String) -> Unit, optional: List<String> = emptyList()) {
        val parts: List<Pair<String, JsonElement?>> = when (v) {
            is JsonObject -> { for (k in v.keys) if (k !in setOf("movie", "tv")) err("$at.$k", "unknown field"); v.entries.map { "$at.${it.key}" to it.value } }
            else -> listOf(at to v)
        }
        for ((p, u) in parts) {
            val s = str(u)
            if (s == null || s.length > 300 || ONE_LINE_BAD.containsMatchIn(s) || !s.startsWith("{base}/")) { err(p, "an address starting {base}/"); continue }
            OPTIONAL.findAll(s).forEach { if (it.groupValues[1] !in optional) err(p, "{v.${it.groupValues[1]}?} is not a value this part gives") }
            TOKEN.findAll(s.replace(OPTIONAL, "")).forEach { if (it.groupValues[1] !in tokens) err(p, "unknown value {${it.groupValues[1]}}") }
        }
    }

    private fun headers(at: String, v: JsonElement?, tokens: List<String>, max: Int, err: (String, String) -> Unit) {
        v ?: return
        val o = obj(v) ?: run { err(at, "an object of headers"); return }
        if (o.size > max) err(at, "at most $max headers")
        for ((k, x) in o) {
            val s = str(x)
            if (!HEADER_NAME.matches(k)) err("$at.$k", "a header name")
            if (s == null || s.length > 600 || ONE_LINE_BAD.containsMatchIn(s)) { err("$at.$k", "one line of text"); continue }
            TOKEN.findAll(s).forEach { if (it.groupValues[1] !in tokens) err("$at.$k", "unknown value {${it.groupValues[1]}}") }
        }
    }
}
