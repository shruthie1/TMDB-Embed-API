package com.chitram.app.engine

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * Engine 3 catalogue sources on the device (Node providers/types/steps: 1asks.js session and
 * askEach.listPath/times/fallbackWithout, 2catalogue.js, 3proof.js languages.fromItems, 4rows.js
 * pick.gated/sameFile and fields.files/subtitles/rowText). A source is one when it writes
 * `session` and `find.titleSearch.catalogue`: a per-title session value opens every answer
 * (a decode body hook), a catalogue search finds the item, its details list the episodes and the
 * language items, and one ask per language item and resolution gives the files.
 *
 * Such a source is run whole by [CatalogueRun]; this file checks it. Every key is listed: a key
 * not listed here is refused, so nothing is accepted and skipped. Keys the server runs and the
 * device states another way are in [SERVER_SIDE] with the reason; none can add or lose a row, a
 * language, a subtitle, a quality or a header. No server names here.
 */
object CatalogueParts {
    /**
     * Keys the server runs that the device states another way:
     * - finish.fileLanguages: the device reads file languages after the first frame (FileTags, from the record).
     * - lengthProof.catalogueLanguage: a note for the server's length check; it never names a row's language.
     * - fields.rowText.name/title: display text the server writes; the app builds its own row text.
     * - playback.keepAliveConnection: the app's HTTP client keeps connections alive already.
     * - sources.partialText: the server's partial text; the device marks the rows incomplete.
     */
    val SERVER_SIDE = listOf("finish.fileLanguages", "lengthProof.catalogueLanguage", "fields.rowText.name", "fields.rowText.title",
        "playback.keepAliveConnection", "sources.partialText")

    private val TOP = setOf("engine", "accepts", "base", "heal", "privateFields", "configFields", "session", "statuses", "requests", "decode",
        "find", "pageProof", "lengthProof", "sources", "languages", "pick", "output", "fields", "finish", "playbackHeaders", "playback")
    /** Quality readers (Node rowsQuality READERS) the device runs. */
    val READERS = setOf("description", "pathHeight", "entryNumber", "urlTokens")
    const val HEADERS_MAX = 10

    private val WORD = Regex("^[A-Za-z][A-Za-z0-9_]{0,39}$")
    private val ORIGIN = Regex("^https://[A-Za-z0-9.-]+(:\\d{1,5})?$")
    private val HEADER_NAME = Regex("^[A-Za-z0-9-]{1,40}$")
    private val ONE_LINE_BAD = Regex("[\\r\\n\\u2028\\u2029\\u0000-\\u001f\\u007f]")
    private val TOKEN = Regex("\\{([^{}]*)\\}")
    private val LIST_URL = Regex("^([A-Za-z0-9_]+)\\[\\]\\.([A-Za-z0-9_]+)$")
    /** One listPath segment that picks a list item by a value: `episodes[id={v.episode}]`. */
    val SELECT = Regex("^([A-Za-z0-9_]+)\\[([A-Za-z0-9_]+)=\\{v\\.([A-Za-z0-9]{1,20})\\}\\]$")

    private fun obj(v: JsonElement?) = v as? JsonObject
    private fun str(v: JsonElement?): String? = (v as? JsonPrimitive)?.takeIf { it.isString }?.content
    private fun whole(v: JsonElement?): Long? = (v as? JsonPrimitive)?.takeIf { !it.isString && v !is JsonNull }?.content?.toLongOrNull()
    private fun isBool(v: JsonElement?) = v == JsonPrimitive(true) || v == JsonPrimitive(false)
    private fun path(v: JsonElement?): Boolean = str(v)?.let { Grammar.pathValid(it) } == true
    private fun paths(v: JsonElement?, max: Int = 4): Boolean = v is JsonArray && v.size in 1..max && v.all { path(it) }
    private fun word(v: JsonElement?) = str(v)?.let { WORD.matches(it) } == true

    private val NUMBER = Regex("""^\d+(\.\d+)?$""")
    private val ISO_DATE = Regex("""^(\d{4})-\d{2}-\d{2}""")
    private fun utcYear(ms: Long) = java.util.Calendar.getInstance(java.util.TimeZone.getTimeZone("UTC")).apply { timeInMillis = ms }.get(java.util.Calendar.YEAR)

    /**
     * A catalogue item's publish time as a year (Node catalogue year): epoch ms, epoch seconds, a
     * 4-digit year or an ISO date. Outside 1900..now+2 is unknown (null, so the title alone matches):
     * a format change can never make every film 1970. ISO is read from its date part (minSdk 25 has no java.time).
     */
    fun publishYear(raw: String?, now: Long = System.currentTimeMillis()): Int? {
        val text = raw?.trim().orEmpty()
        val y: Int? = when {
            text.isEmpty() -> null
            text.length == 4 && text.all(Char::isDigit) -> text.toInt()
            NUMBER.matches(text) -> text.toDouble().toLong().takeIf { it > 0 }?.let { n -> utcYear(if (n < 100_000_000_000L) n * 1000 else n) }
            else -> ISO_DATE.find(text)?.groupValues?.get(1)?.toInt()
        }
        return y?.takeIf { it in 1900..(utcYear(now) + 2) }
    }

    /** True when [source] is a catalogue source: [CatalogueRun] runs it. */
    fun runs(source: JsonObject): Boolean =
        obj(source["session"]) != null && obj(obj(obj(source["find"])?.get("titleSearch"))?.get("catalogue")) != null

    /** A listPath's segments: split at dots outside a `{v.x}` value. */
    fun segments(p: String): List<String> = p.split(Regex("\\.(?![^{}]*\\})"))

    /** A listPath path: dotted names, one segment may pick an item by a value (`a.b[id={v.x}].c`). */
    fun listPathValid(p: String?): Boolean {
        if (p == null || p.length > 120) return false
        val segs = segments(p)
        return segs.isNotEmpty() && segs.count { SELECT.matches(it) } <= 1 && segs.all { SELECT.matches(it) || Grammar.pathValid(it) }
    }

    /** The value names a listPath segment reads ({v.<name>}). */
    private fun selectValues(p: String?): List<String> = p?.let(::segments)?.mapNotNull { SELECT.matchEntire(it)?.groupValues?.get(3) }.orEmpty()

    /** Checks a catalogue [source] (engine 3). [err] is SourceSpec's checker. */
    fun check(source: JsonObject, err: (String, String) -> Unit) {
        for (k in source.keys) if (k !in TOP) err("source.$k", "not with a catalogue source on the device")
        val steps = (source["requests"] as? JsonArray)?.mapNotNull { obj(it) }.orEmpty()
        val names = steps.mapNotNull { str(it["name"]) }
        if (steps.size != 3 || names.size != 3 || names.toSet().size != 3) err("source.requests", "three named steps: search, details, ask")
        val find = obj(source["find"])
        val ts = obj(find?.get("titleSearch"))
        val cat = obj(ts?.get("catalogue"))
        val ask = obj(obj(source["sources"])?.get("askEach"))
        val searchStep = str(ts?.get("step"))
        val detailsStep = str(cat?.get("details"))
        val askStep = str(ask?.get("fromStep"))
        if (listOf(searchStep, detailsStep, askStep) != names) err("source.requests", "in order: find.titleSearch.step, find.titleSearch.catalogue.details, sources.askEach.fromStep")
        val asName = str(ask?.get("as"))
        val timesName = str(obj(ask?.get("times"))?.get("as"))
        val keyword = str(cat?.get("keyword"))
        val sessionNames = obj(obj(obj(source["session"])?.get("request"))?.get("value"))?.keys.orEmpty()
        val privates = EngineSecrets.privateNames(source)
        val configs = obj(source["configFields"])?.flatMap { (f, keys) -> obj(keys)?.keys.orEmpty().map { "$f.$it" } }.orEmpty()

        // accepts, base, heal, statuses, output
        val acc = obj(source["accepts"])
        if (acc == null || acc.keys.any { it !in setOf("movie", "tv", "id") } || !isBool(acc["movie"]) || !isBool(acc["tv"]) || str(acc["id"]) !in listOf(null, "tmdb"))
            err("source.accepts", "{ movie, tv, id: 'tmdb' }")
        if (str(source["base"])?.let { ORIGIN.matches(it) && RelayHosts.publicOrigin(it) == it } != true) err("source.base", "an https origin")
        obj(source["heal"])?.let { h ->
            for (k in h.keys) if (k != "startHost") err("source.heal.$k", "not with a catalogue source on the device")
            h["startHost"]?.let { s -> if (obj(s)?.keys != setOf("seedField") || !word(obj(s)?.get("seedField"))) err("source.heal.startHost", "{ seedField }") }
        }
        if (source.containsKey("heal") && obj(source["heal"]) == null) err("source.heal", "an object")
        obj(source["statuses"])?.let { st ->
            for ((k, v) in st) if (k !in setOf("notListed", "throttled") || (v as? JsonArray)?.all { whole(it)?.let { n -> n in 400..599 } == true } != true) err("source.statuses.$k", "a list of HTTP statuses")
        }
        if (str(source["output"]) != "master") err("source.output", "'master' (files are built from the answer)")
        if (source.containsKey("privateFields")) EngineSecrets.checkPrivate(source, err)

        checkConfigFields(source, err)
        checkSession(source, err)
        // Requests: url, method, headers, take, body.
        steps.forEachIndexed { i, s ->
            val f = "source.requests.$i"
            for (k in s.keys) if (k !in setOf("name", "url", "method", "headers", "take", "body")) err("$f.$k", "not with a catalogue source on the device")
            val name = str(s["name"])
            val values = when (name) { searchStep -> listOfNotNull(keyword); else -> listOf("item") + if (name == askStep) listOfNotNull("episode", asName, timesName) else emptyList() }
            val url = str(s["url"])
            val urlTokens = listOf("base") + configs.map { "config.$it" } + values.filter { name != askStep || it == "item" }.map { "v.$it" }
            if (url == null || url.length > 400 || ONE_LINE_BAD.containsMatchIn(url) || !url.startsWith("{base}/")) err("$f.url", "an address on {base}")
            else {
                val optional = if (name == searchStep && keyword != null) "{v.$keyword?}" else null
                if (optional != null && !url.contains(optional)) err("$f.url", "holds $optional (the search word)")
                val rest = if (optional != null) url.replace(optional, "") else url
                if (TOKEN.findAll(rest).any { it.groupValues[1] !in urlTokens } || TOKEN.replace(rest, "").any { it == '{' || it == '}' }) err("$f.url", "only ${urlTokens.joinToString(" ") { "{$it}" }}")
            }
            val method = str(s["method"]) ?: "GET"
            if (method != "GET" && method != "POST") err("$f.method", "'GET' or 'POST'")
            if ((method == "POST") != (name == askStep)) err("$f.method", "POST only on the ask step, with a json body")
            headerSet("$f.headers", s["headers"], err, required = false)
            s["take"]?.let { t -> if (obj(t)?.values?.all { path(it) } != true) err("$f.take", "{ name: path }") }
            s["body"]?.let { b ->
                val o = obj(b)
                val fields = obj(o?.get("fields"))
                if (o == null || o.keys != setOf("type", "fields") || str(o["type"]) != "json" || fields == null || fields.size !in 1..20) { err("$f.body", "{ type: 'json', fields }"); return@let }
                val allowed = values.map { "v.$it" } + privates.map { "private.$it" }
                for ((k, v) in fields) {
                    val x = str(v)
                    if (!WORD.matches(k) || x == null || x.isEmpty() || x.length > 120 || ONE_LINE_BAD.containsMatchIn(x)) { err("$f.body.fields.$k", "one line of text"); continue }
                    if (TOKEN.findAll(x).any { it.groupValues[1] !in allowed } || TOKEN.replace(x, "").any { it == '{' || it == '}' }) err("$f.body.fields.$k", "only ${allowed.joinToString(" ") { "{$it}" }}")
                    if (!x.contains('{') && SourceSpec.looksSecret(x)) err("$f.body.fields.$k", "looks like a secret: use privateFields")
                }
            }
            if (name != askStep && s.containsKey("body")) err("$f.body", "only on the ask step")
        }
        for (p in privates) if (steps.none { s -> obj(obj(s["body"])?.get("fields"))?.values?.any { str(it)?.contains("{private.$p}") == true } == true }) err("source.privateFields", "$p is not used by a body field")

        checkDecode(source, sessionNames, err)
        checkFind(source, steps, err)
        checkAsks(source, steps, sessionNames, err)
        checkRows(source, timesName, err)
    }

    private fun headerSet(field: String, v: JsonElement?, err: (String, String) -> Unit, required: Boolean, tokens: Set<String> = setOf("base")) {
        if (v == null) { if (required) err(field, "1 to $HEADERS_MAX { Header: template }"); return }
        val h = obj(v)
        if (h == null || h.size > HEADERS_MAX || (required && h.isEmpty())) { err(field, "up to $HEADERS_MAX { Header: template }"); return }
        for ((k, x) in h) {
            val hf = "$field.$k"
            val t = str(x)
            if (!HEADER_NAME.matches(k) || SourceSpec.BAD_HEADER.matches(k)) { err(hf, "bad or refused header name"); continue }
            if (t == null || t.isEmpty() || t.length > 300 || ONE_LINE_BAD.containsMatchIn(t)) { err(hf, "value must be one line up to 300 characters"); continue }
            if (SourceSpec.SECRET_NAME.containsMatchIn(k) || SourceSpec.looksSecret(t)) { err(hf, "looks like a secret"); continue }
            if (TOKEN.findAll(t).any { it.groupValues[1] !in tokens } || TOKEN.replace(t, "").any { it == '{' || it == '}' }) err(hf, "only ${tokens.joinToString(" ") { "{$it}" }}")
        }
    }

    private fun checkConfigFields(source: JsonObject, err: (String, String) -> Unit) {
        val v = source["configFields"] ?: return
        val o = obj(v)
        if (o == null || o.size !in 1..4) { err("source.configFields", "1 to 4 { field: { key: { rule, fallback } } }"); return }
        for ((field, keys) in o) {
            val ko = obj(keys)
            if (!WORD.matches(field) || ko == null || ko.size !in 1..8) { err("source.configFields.$field", "1 to 8 { key: { rule, fallback } }"); continue }
            for ((k, spec) in ko) {
                val kf = "source.configFields.$field.$k"
                val so = obj(spec)
                val rule = str(so?.get("rule"))
                val fb = str(so?.get("fallback"))
                if (!WORD.matches(k) || so == null || so.keys != setOf("rule", "fallback") || rule == null || rule.length > 120 || !rule.startsWith("^") || !rule.endsWith("$") ||
                    !Grammar.patternValid(rule) || fb == null || fb.length > 64 || !Regex(rule).matches(fb)) err(kf, "{ rule: an anchored pattern, fallback: text the rule accepts }")
            }
        }
    }

    private fun checkSession(source: JsonObject, err: (String, String) -> Unit) {
        val f = "source.session"
        val s = obj(source["session"])!!
        for (k in s.keys) if (k != "request") err("$f.$k", "unknown field")
        val r = obj(s["request"]) ?: run { err("$f.request", "an object"); return }
        for (k in r.keys) if (k !in setOf("url", "read", "headers", "value", "okPath", "okValue", "markerWithoutValue", "badAnswer")) err("$f.request.$k", "not run on the device")
        val url = str(r["url"])
        if (url == null || url.length > 300 || ONE_LINE_BAD.containsMatchIn(url) || !url.startsWith("{base}/") || TOKEN.findAll(url).any { it.groupValues[1] != "base" }) err("$f.request.url", "an address on {base}, no other value")
        if (str(r["read"]) != "json") err("$f.request.read", "'json'")
        headerSet("$f.request.headers", r["headers"], err, required = false)
        val value = obj(r["value"])
        if (value == null || value.size !in 1..2 || value.any { (k, p) -> !WORD.matches(k) || !path(p) }) err("$f.request.value", "{ name: path } (1 or 2)")
        if (r.containsKey("okPath") != r.containsKey("okValue") || (r.containsKey("okPath") && (!path(r["okPath"]) || r["okValue"] !is JsonPrimitive || r["okValue"] is JsonNull)))
            err("$f.request.okPath", "okPath with okValue (a number or text)")
        r["markerWithoutValue"]?.let { m ->
            val o = obj(m)
            if (o == null || o.keys != setOf("pattern", "status") || str(o["pattern"])?.let { it.length <= 200 && Grammar.patternValid(it) } != true || whole(o["status"])?.let { it in 400..599 } != true)
                err("$f.request.markerWithoutValue", "{ pattern, status }")
        }
        if (r.containsKey("badAnswer") && str(r["badAnswer"]) != "noStatus") err("$f.request.badAnswer", "'noStatus'")
    }

    private fun checkDecode(source: JsonObject, sessionNames: Set<String>, err: (String, String) -> Unit) {
        val f = "source.decode"
        val d = obj(source["decode"]) ?: run { err(f, "a body hook that opens every answer"); return }
        for (k in d.keys) if (k !in setOf("hook", "body", "keyPart")) err("$f.$k", "not with a catalogue source on the device")
        val hook = com.chitram.app.engine.hooks.DecodeHooks.of(str(d["hook"]))
        if (hook !is com.chitram.app.engine.hooks.BodyHook) err("$f.hook", "a body hook this app has")
        val b = obj(d["body"])
        if (b == null || b.keys.any { it !in setOf("dataField", "bigIds") } || (b.containsKey("dataField") && !word(b["dataField"])) || (b.containsKey("bigIds") && !isBool(b["bigIds"])))
            err("$f.body", "{ dataField, bigIds }")
        val kp = obj(d["keyPart"])
        if (kp == null || kp.keys.any { it !in setOf("field", "bytes", "value") } || !word(kp["field"]) || whole(kp["bytes"]) != 16L ||
            (kp.containsKey("value") && !word(kp["value"])) || (str(kp["value"]) ?: "session") !in sessionNames)
            err("$f.keyPart", "{ field: a config field, bytes: 16, value: a session value name }")
    }

    private fun checkFind(source: JsonObject, steps: List<JsonObject>, err: (String, String) -> Unit) {
        val find = obj(source["find"])!!
        for (k in find.keys) if (k !in setOf("titleSearch", "seasonAsItem")) err("source.find.$k", "not with a catalogue source on the device")
        val f = "source.find.titleSearch"
        val ts = obj(find["titleSearch"])!!
        for (k in ts.keys) if (k !in setOf("step", "list", "title", "catalogue", "otherNames")) err("$f.$k", "not with a catalogue source on the device")
        if (!path(ts["list"])) err("$f.list", "a dotted path")
        if (!path(ts["title"])) err("$f.title", "a dotted path")
        val c = obj(ts["catalogue"])!!
        for (k in c.keys) if (k !in setOf("keyword", "details", "yearPath", "yearSlack", "unwrap", "idPaths")) err("$f.catalogue.$k", "unknown field")
        if (!word(c["keyword"])) err("$f.catalogue.keyword", "a query name")
        if (c.containsKey("yearPath") && !path(c["yearPath"])) err("$f.catalogue.yearPath", "a dotted path")
        if (c.containsKey("yearSlack") && whole(c["yearSlack"]) !in listOf(0L, 1L)) err("$f.catalogue.yearSlack", "0 or 1")
        if (c.containsKey("unwrap") && !word(c["unwrap"])) err("$f.catalogue.unwrap", "a field name")
        if (!paths(c["idPaths"])) err("$f.catalogue.idPaths", "1 to 4 dotted paths")
        ts["otherNames"]?.let { o -> if (obj(o)?.keys?.all { it == "movieOnly" } != true || obj(o)?.get("movieOnly")?.let(::isBool) == false) err("$f.otherNames", "{ movieOnly }") }
        find["seasonAsItem"]?.let { s ->
            val o = obj(s)
            val e = obj(o?.get("episodes"))
            val ok = o != null && o.keys.all { it in setOf("list", "number", "itemField", "episodes") } && path(o["list"]) && path(o["number"]) && path(o["itemField"]) &&
                e != null && e.keys == setOf("list", "number", "id") && e.values.all { path(it) }
            if (!ok) err("source.find.seasonAsItem", "{ list, number, itemField, episodes: { list, number, id } }")
        }
        if (find["seasonAsItem"] == null) err("source.find.seasonAsItem", "the episodes and the item (films take the first episode)")
        val pp = obj(source["pageProof"])
        if (pp == null || obj(pp["sameTitle"]) == null) err("source.pageProof.sameTitle", "the title match is the proof")
        pp?.let { p ->
            for (k in p.keys) if (k !in setOf("sameTitle", "tieBreak")) err("source.pageProof.$k", "not with a catalogue source on the device")
            obj(p["sameTitle"])?.let { if (it.isNotEmpty()) err("source.pageProof.sameTitle", "{} (the catalogue rule)") }
            p["tieBreak"]?.let { t ->
                val o = obj(t)
                val ok = o != null && o.keys.all { it in setOf("max", "durationPath", "countriesPath", "languagePath", "movieOnly") } && whole(o["max"])?.let { it in 1..8 } == true &&
                    listOf("durationPath", "countriesPath", "languagePath").all { path(o[it]) } && (!o.containsKey("movieOnly") || isBool(o["movieOnly"]))
                if (!ok) err("source.pageProof.tieBreak", "{ max 1 to 8, durationPath, countriesPath, languagePath, movieOnly }")
            }
        }
        obj(source["lengthProof"])?.let { l ->
            for (k in l.keys) if (k != "catalogueLanguage") err("source.lengthProof.$k", "not with a catalogue source on the device")
            l["catalogueLanguage"]?.let { c2 -> if (obj(c2)?.keys?.all { it in setOf("path", "movieOnly") } != true || !path(obj(c2)?.get("path"))) err("source.lengthProof.catalogueLanguage", "{ path, movieOnly }") }
        }
        if (source.containsKey("lengthProof") && obj(source["lengthProof"]) == null) err("source.lengthProof", "an object")
        if (steps.isEmpty()) return
    }

    private fun checkAsks(source: JsonObject, steps: List<JsonObject>, sessionNames: Set<String>, err: (String, String) -> Unit) {
        val f = "source.sources"
        val sv = obj(source["sources"]) ?: run { err(f, "{ askEach }"); return }
        for (k in sv.keys) if (k !in setOf("mode", "noRowsError", "untilDeadline", "partialText", "askEach")) err("$f.$k", "not with a catalogue source on the device")
        if (sv.containsKey("mode") && str(sv["mode"]) != "all") err("$f.mode", "'all'")
        if (sv.containsKey("noRowsError") && str(sv["noRowsError"]) != "countLast") err("$f.noRowsError", "'countLast'")
        if (sv.containsKey("untilDeadline") && !isBool(sv["untilDeadline"])) err("$f.untilDeadline", "true or false")
        sv["partialText"]?.let { p ->
            val o = obj(p)
            if (o == null || o.keys != setOf("itemAllFailed") || str(o["itemAllFailed"])?.let { it.length <= 120 && !ONE_LINE_BAD.containsMatchIn(it) } != true) err("$f.partialText", "{ itemAllFailed: text }")
        }
        val a = obj(sv["askEach"]) ?: run { err("$f.askEach", "{ as, fromStep, listPath, times, fallbackWithout }"); return }
        for (k in a.keys) if (k !in setOf("as", "fromStep", "listPath", "times", "fallbackWithout")) err("$f.askEach.$k", "not with a catalogue source on the device")
        val asName = str(a["as"])
        if (!word(a["as"]) || asName in listOf("item", "episode", "keyword") || asName in sessionNames) err("$f.askEach.as", "a value name")
        val lp = obj(a["listPath"])
        if (lp == null || lp.keys.any { it !in setOf("from", "path", "idPath", "label") } || str(lp["from"]) != "step" || !listPathValid(str(lp["path"])) ||
            selectValues(str(lp["path"])).any { it != "episode" } || !paths(lp["idPath"]) || !paths(lp["label"]))
            err("$f.askEach.listPath", "{ from: 'step', path (one item picked by {v.episode}), idPath, label }")
        val t = obj(a["times"])
        val tl = (t?.get("list") as? JsonArray)?.mapNotNull { str(it) }
        if (t == null || t.keys != setOf("as", "list") || !word(t["as"]) || str(t["as"]) == asName || tl == null || tl.size !in 1..4 || tl.size != (t["list"] as JsonArray).size ||
            tl.any { !Regex("^[0-9]{1,2}$").matches(it) } || tl.toSet().size != tl.size) err("$f.askEach.times", "{ as, list: 1 to 4 numbers as text }")
        a["fallbackWithout"]?.let { fw ->
            val o = obj(fw)
            val askBody = obj(obj(steps.getOrNull(2)?.get("body"))?.get("fields"))
            val field = str(o?.get("field"))
            if (o == null || o.keys != setOf("field", "when", "label") || str(o["when"]) != "noRows" || !word(o["label"]) || field == null ||
                str(askBody?.get(field)) != "{v.$asName}") err("$f.askEach.fallbackWithout", "{ field: the body field holding {v.${asName ?: "<as>"}}, when: 'noRows', label }")
        }
        val lang = obj(obj(source["languages"])?.get("fromItems"))
        val lo = obj(source["languages"])
        if (lo != null) for (k in lo.keys) if (k != "fromItems") err("source.languages.$k", "not with a catalogue source on the device")
        if (lang == null || lang.keys.any { it !in setOf("path", "id", "label", "defaultFlag", "unmarked") } || str(lang["path"]) != str(lp?.get("path")) ||
            lang["id"] != lp?.get("idPath") || lang["label"] != lp?.get("label") || (lang.containsKey("defaultFlag") && !path(lang["defaultFlag"])) || lang["unmarked"] != JsonPrimitive(true))
            err("source.languages.fromItems", "{ path, id, label: as askEach.listPath; defaultFlag; unmarked: true } (a label that is no language leaves the row unmarked)")
    }

    private fun checkRows(source: JsonObject, timesName: String?, err: (String, String) -> Unit) {
        val pick = obj(source["pick"]) ?: run { err("source.pick", "{ item, gated, sameFile }"); return }
        for (k in pick.keys) if (k !in setOf("item", "gated", "sameFile")) err("source.pick.$k", "not with a catalogue source on the device")
        if (pick.containsKey("item") && !word(pick["item"])) err("source.pick.item", "a field name (the answer's wrapper)")
        pick["gated"]?.let { g ->
            val o = obj(g)
            val ok = o != null && o.keys.all { it in setOf("flags", "urlPattern", "urls", "notListedWhenAll", "noUrl") } &&
                (o["flags"] as? JsonArray)?.let { it.size in 1..4 && it.all(::word) } == true &&
                str(o["urlPattern"])?.let { it.length <= 120 && Grammar.patternValid(it) } == true &&
                (o["urls"] as? JsonArray)?.let { u -> u.size in 1..4 && u.all { x -> str(x)?.let { s -> WORD.matches(s) || LIST_URL.matches(s) } == true } } == true &&
                (!o.containsKey("notListedWhenAll") || isBool(o["notListedWhenAll"])) && (!o.containsKey("noUrl") || str(o["noUrl"]) == "empty")
            if (!ok) err("source.pick.gated", "{ flags, urlPattern, urls, notListedWhenAll, noUrl: 'empty' }")
        }
        pick["sameFile"]?.let { s ->
            val o = obj(s)
            val sp = str(o?.get("suffixPattern"))
            val ok = o != null && o.keys.all { it in setOf("key", "suffixPattern", "join") } && str(o["key"]) == "pathNoQuery" && str(o["join"]) == "languages" &&
                (sp == null || (sp.length <= 80 && Grammar.patternValid(sp) && sp.contains("(")))
            if (!ok) err("source.pick.sameFile", "{ key: 'pathNoQuery', suffixPattern (one group), join: 'languages' }")
        }
        if (pick["sameFile"] == null) err("source.pick.sameFile", "one row per file, naming its languages")
        val fields = obj(source["fields"]) ?: run { err("source.fields", "{ url, files, rowText, subtitles }"); return }
        for (k in fields.keys) if (k !in setOf("url", "files", "rowText", "subtitles")) err("source.fields.$k", "not with a catalogue source on the device")
        if (!(path(fields["url"]) || paths(fields["url"]))) err("source.fields.url", "a dotted path or 1 to 4")
        val files = obj(fields["files"])
        if (files == null) err("source.fields.files", "an object")
        else {
            val ff = "source.fields.files"
            for (k in files.keys) if (k !in setOf("path", "url", "else", "rank", "description", "size", "qualityFrom", "qualityDefault", "audioEntry")) err("$ff.$k", "not run on the device")
            for (k in listOf("path", "url")) if (!path(files[k])) err("$ff.$k", "a dotted path")
            for (k in listOf("else", "rank", "description", "size")) if (files.containsKey(k) && !path(files[k])) err("$ff.$k", "a dotted path")
            files["qualityFrom"]?.let { q -> if ((q as? JsonArray)?.let { a -> a.size in 1..READERS.size && a.all { str(it) in READERS } } != true) err("$ff.qualityFrom", "a list of ${READERS.joinToString(", ")}") }
            files["qualityDefault"]?.let { d ->
                val ok = str(d)?.let { it.length <= 12 } == true || (obj(d)?.keys == setOf("value") && str(obj(d)?.get("value")) == timesName)
                if (!ok) err("$ff.qualityDefault", "a label, or { value: the askEach.times value }")
            }
            if (files.containsKey("audioEntry") && files["audioEntry"] != JsonPrimitive(false)) err("$ff.audioEntry", "false (file rows list no audio entry)")
        }
        fields["rowText"]?.let { r ->
            val o = obj(r)
            if (o == null || o.keys.any { it !in setOf("name", "provider", "title") } || o.values.any { v -> str(v)?.let { it.length <= 120 } != true }) err("source.fields.rowText", "{ name, provider, title } text")
            else if (o.containsKey("provider") && TOKEN.findAll(str(o["provider"])!!).any { it.groupValues[1] != "label" }) err("source.fields.rowText.provider", "text; only {label}")
        }
        fields["subtitles"]?.let { s ->
            val o = obj(s)
            val ok = o != null && o.keys.all { it in setOf("path", "url", "lang", "langDefault", "id", "idPrefix", "urlString", "spaces", "noneLeavesOut") } && path(o["path"]) &&
                paths(o["url"]) && (!o.containsKey("lang") || paths(o["lang"])) && (!o.containsKey("id") || paths(o["id"])) &&
                (!o.containsKey("langDefault") || str(o["langDefault"])?.let { it.length <= 20 } == true) && (!o.containsKey("idPrefix") || word(o["idPrefix"])) &&
                listOf("urlString", "spaces", "noneLeavesOut").all { !o.containsKey(it) || isBool(o[it]) }
            if (!ok) err("source.fields.subtitles", "{ path, url, lang, langDefault, id, idPrefix, urlString, spaces, noneLeavesOut }")
        }
        obj(source["finish"])?.let { fin ->
            for (k in fin.keys) if (k != "fileLanguages") err("source.finish.$k", "not with a catalogue source on the device")
            fin["fileLanguages"]?.let { fl -> if (obj(fl)?.keys?.all { it in setOf("probe", "when", "defaultTagRule") } != true) err("source.finish.fileLanguages", "{ probe, when, defaultTagRule }") }
        }
        source["playbackHeaders"]?.let { if (obj(it)?.isEmpty() != true) err("source.playbackHeaders", "{} (playback.headers holds them)") }
        val pb = obj(source["playback"])
        if (pb == null) err("source.playback", "{ headers }")
        else {
            for (k in pb.keys) if (k != "headers" && k != "keepAliveConnection") err("source.playback.$k", "unknown field")
            if (pb.containsKey("keepAliveConnection") && !isBool(pb["keepAliveConnection"])) err("source.playback.keepAliveConnection", "true or false")
            headerSet("source.playback.headers", pb["headers"], err, required = true, tokens = setOf("base"))
        }
    }
}
