package com.chitram.app.engine

import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * Engine 3 capability blocks on the device (engine3 SPEC section 2): validation of the
 * blocks, the device view of a source (`on`), the state kept between titles, and the
 * sources runner. Twin of Node providers/types/jsonSource3.js. Every block is off unless the
 * record writes it; off = engine 2 behaviour.
 */
object Capabilities {
    /**
     * Blocks built this round (SPEC 2). `pick` is an engine 2 key that gains `answerOk`.
     * Fault 8: no hand-kept "not built" lists. A key or block that is not built is an unknown field.
     */
    val BUILT = setOf("gate", "ids", "hosts", "find", "decode", "pageProof", "sources", "lengthProof", "heal", "media", "languages", "late",
        // Wave 2 W6, W7, W8 (MasterKeys).
        "verify", "finish")
    /** The one unbuilt key whose "not built yet" text a saved case checks (records3 e3-unknown-block-key). */
    private val SAVED_NOT_BUILT = mapOf("find" to setOf("mode"))
    private val KEYS: Map<String, Set<String>> = mapOf(
        "gate" to setOf("coolDown", "throttle", "episodeRequired", "on"),
        "ids" to setOf("imdb", "absoluteEpisode", "on"),
        "hosts" to setOf("followMove", "relays", "badHostMs", "timeoutMarksBad", "walk", "on"),
        // Wave 3: catalogueLink and listedMarker are known keys. They come only with the server-only `delegate` block,
        // which stays unknown here, so the app refuses such a record (it cannot run a page's listed services).
        "find" to setOf("retry", "titleSearch", "catalogueLink", "cacheMs", "on"),
        "decode" to setOf("hook", "into", "secrets", "maxIterations", "body", "on", "field"),
        "pageProof" to setOf("idOnPage", "episodeOnPage", "sameTitle", "idInAddress", "mismatch", "otherEpisodeInPath", "listedMarker", "idCrossCheck", "seasonName", "on"),
        "sources" to setOf("mode", "afterMs", "askEach", "firstErrorStops", "failedError", "on", "partialOn"),
        "lengthProof" to setOf("pageRuntime", "perSource", "rule", "onDevice", "waitInBudget", "seriesRuntime", "wrongFilm", "on", "fromAnswerOnly"),
        "heal" to setOf("redirectMove", "fields", "on"),
        "media" to setOf("readHeaders", "noRead", "on", "retry", "mediaPlaylistRow", "timeoutMs"),
        // Wave 2 W6, W7, W8: values checked by MasterKeys.check.
        "verify" to setOf("firstSegment", "on"),
        "finish" to setOf("fileLanguages", "subtitles", "on"),
        // Wave 2 W4, W14, W15, W22.
        "languages" to setOf("stated", "trackName", "statedText", "aliases", "oneClaimWins", "on"),
        // Wave 3 (Node jsonSourceSearchCheck): validator keys only; the app does not run them (server-only records).
        "late" to setOf("lastGood", "on"),
    )
    /** Engine 3 keys inside `pick` (the engine 2 keys stay item, titleId, episodes). */
    val PICK_KEYS_V3 = setOf("answerOk", "dropWhen", "notHereWhen", "answerHasOne")
    /** Decode block hooks this app has (SPEC 2.8): the registry in engine/hooks. */
    val DECODE_HOOKS: Set<String> get() = com.chitram.app.engine.hooks.DecodeHooks.ALL.keys

    private val SIDES = setOf("server", "device", "both")
    private val VALUE_NAME = Regex("^[a-z][a-zA-Z0-9]{0,19}$")
    private val SCRIPT_NAME = Regex("^[A-Za-z_][A-Za-z0-9_]{0,39}$")
    private val ASK_WORD = Regex("^[A-Za-z0-9_.-]{1,40}$")
    private val FALLBACK_OK = Regex("^[A-Za-z0-9._-]{1,40}$")
    private val FIELD_NAME = Regex("^[A-Za-z0-9_$-]{1,40}$")
    private val FORBIDDEN = setOf("__proto__", "prototype", "constructor")
    private val TOKEN = Regex("\\{([^{}]*)\\}")

    // ---- small JSON helpers ----------------------------------------------------------------

    private fun str(v: JsonElement?): String? = (v as? JsonPrimitive)?.takeIf { it.isString }?.content
    private fun isBool(v: JsonElement?) = v is JsonPrimitive && !v.isString && (v.content == "true" || v.content == "false")
    private fun isTrue(v: JsonElement?) = isBool(v) && (v as JsonPrimitive).content == "true"
    private fun whole(v: JsonElement?): Long? {
        if (v !is JsonPrimitive || v.isString || v is JsonNull || isBool(v)) return null
        val d = v.content.toBigDecimalOrNull() ?: return null
        return try { d.toBigIntegerExact().let { if (it.bitLength() > 62) Long.MAX_VALUE else it.toLong() } } catch (_: ArithmeticException) { null }
    }
    private fun pathOk(v: JsonElement?): Boolean = str(v)?.let { it !in FORBIDDEN && Grammar.pathValid(it) } == true
    private fun obj(v: JsonElement?) = v as? JsonObject

    /** Steps of `requests` (engine 2 list). */
    private fun steps(source: JsonObject): List<JsonObject> = (source["requests"] as? JsonArray)?.mapNotNull { it as? JsonObject }.orEmpty()

    /** `sources.askEach` (as, fromStep) when written, for the template check: `{v.<as>}` exists from fromStep on. */
    fun askEachOf(source: JsonObject): Pair<String, String>? {
        val a = obj(obj(source["sources"])?.get("askEach")) ?: return null
        val n = str(a["as"]) ?: return null
        val from = str(a["fromStep"]) ?: return null
        return n to from
    }

    /** SPEC 2.10: `pageProof.idOnPage` is proof `id` for the spec 6 rules, like pick.titleId. */
    fun idOnPageProves(source: JsonObject): Boolean = obj(obj(source["pageProof"])?.get("idOnPage")) != null

    /** Wave 1 K1: `pageProof.idInAddress` is proof for the spec 6 rules, the same way as idOnPage. */
    fun idInAddressProves(source: JsonObject): Boolean = obj(obj(source["pageProof"])?.get("idInAddress")) != null ||
        // Wave 3 (Node addressProves): pageProof.idCrossCheck with a closest title search proves the title by id too.
        SearchSteps.idProves(source)

    /** Wave 1 K2: the record's `lengthProof.rule` on this side (a block whose `on` is "server" is not here), or null. */
    fun lengthRuleOf(source: JsonObject): String? {
        val lp = obj(source["lengthProof"]) ?: return null
        if (str(lp["on"]) == "server") return null
        return str(lp["rule"])?.takeIf { it in LENGTH_RULES }
    }
    private val LENGTH_RULES = setOf("oneLevel", "twoLevel")

    /**
     * Wave 1 K14: false when the record says `lengthProof.onDevice: false`. The app then never runs
     * the length check for it (no length read, no row dropped or marked for its length); the server
     * still checks. Absent or true: the check runs as before.
     */
    fun lengthOnDevice(source: JsonObject): Boolean = obj(source["lengthProof"])?.get("onDevice") != JsonPrimitive(false)

    /**
     * True when the record names `originalAudio` values: its "Original" rows carry no language
     * until the file's own tags are read (Node: probeCold, lib/media/languagesLater.js). The app
     * reads them after the first frame (FileTags.wants). A label is never turned into a language.
     */
    fun readsFileTags(source: JsonObject): Boolean = (source["originalAudio"] as? kotlinx.serialization.json.JsonArray)?.isNotEmpty() == true

    // ---- validation (SPEC 2, 4) --------------------------------------------------------------

    /**
     * Checks every engine 3 block in [source] (engine >= 3). [err] is SourceSpec's checker. The
     * engine 2 keys are checked by SourceSpec; this adds the blocks, `pick.answerOk` and the
     * cross-block rules. A block whose `on` excludes the device is still checked.
     */
    fun check(source: JsonObject, err: (String, String) -> Unit) {
        val findHook = obj(source["hooks"])?.containsKey("find") == true
        val master = str(source["output"]) == "master"
        val stepList = steps(source)
        val stepNames = stepList.map { str(it["name"]) }
        // Wave 3 search keys (Node jsonSourceSearchCheck.checkKeys).
        SearchSteps.check(source, err)
        for (k in BUILT) {
            val v = source[k] ?: continue
            val f = "source.$k"
            if (v !is JsonObject) { err(f, "an object"); continue }
            for (key in v.keys) {
                when {
                    key in KEYS.getValue(k) || key in StepParts.blockKeys(k) -> {}
                    key in SAVED_NOT_BUILT[k].orEmpty() -> err("$f.$key", "not built yet")
                    else -> err("$f.$key", "unknown field")
                }
            }
            if (v.containsKey("on") && str(v["on"]) !in SIDES) err("$f.on", "one of 'server', 'device', 'both'")
        }
        // One side per record: every block that writes `on` writes the same value.
        // A block with no `on` follows the record's side.
        var first: String? = null
        for (k in BUILT) {
            val on = str(obj(source[k])?.get("on"))?.takeIf { it in SIDES } ?: continue
            if (first == null) first = on
            else if (on != first) err("source.$k.on", "one side per record: every block that sets on must set the same value (first: $first)")
        }
        obj(source["gate"])?.let { checkGate(it, err) }
        obj(source["ids"])?.let { checkIds(it, source, err) }
        obj(source["hosts"])?.let { checkHosts(it, master, findHook, err) }
        obj(source["find"])?.let { checkFind(it, source, stepList, stepNames, findHook, err) }
        obj(source["decode"])?.let { checkDecode(it, source, err) }
        obj(source["pageProof"])?.let { checkPageProof(it, source, err) }
        obj(source["sources"])?.let { checkSources(it, source, stepList, stepNames, master, findHook, err) }
        obj(source["lengthProof"])?.let { checkLength(it, err) }
        obj(source["heal"])?.let { checkHeal(it, source, err) }
        obj(source["media"])?.let { checkMedia(it, master, err) }
        obj(source["languages"])?.let { checkLanguages(it, err) }
        obj(source["pick"])?.let { p ->
            if (p.containsKey("answerOk") && !pathOk(p["answerOk"])) err("source.pick.answerOk", "a dotted path")
            if (p.containsKey("dropWhen")) checkDropWhen(p["dropWhen"], source, err)
            if (p.containsKey("notHereWhen")) checkNotHere(p["notHereWhen"], err)
            if (p.containsKey("answerHasOne")) {
                val l = p["answerHasOne"] as? JsonArray
                if (l == null || l.size !in 1..4 || l.any { !pathOk(it) }) err("source.pick.answerHasOne", "1 to 4 dotted paths")
            }
        }
        val hooks = obj(source["hooks"])
        // SPEC 10 R1: a pick hook replaces the default pick, so the keys it would skip are refused.
        if (hooks?.containsKey("pick") == true) {
            for ((b, k) in listOf("pick" to "answerOk", "pick" to "notHereWhen", "pick" to "answerHasOne", "pageProof" to "idOnPage", "pageProof" to "episodeOnPage", "pageProof" to "idInAddress", "fields" to "thumbs", "lengthProof" to "pageRuntime"))
                if (obj(source[b])?.containsKey(k) == true) err("source.$b.$k", "not with hooks.pick")
        }
        // Step parts (Node steps/*): their own keys and rules.
        StepParts.check(source, err)
        // SPEC 10 R2: an extract hook and a script extract never both read one step.
        if (hooks?.containsKey("extract") == true) stepList.forEachIndexed { i, st ->
            if (str(obj(st["extract"])?.get("from")) == "script") err("source.requests.$i.extract", "not with hooks.extract")
        }
    }

    /** The side a block runs on (SPEC 0.6): its `on`, default "both". */
    private fun sideOf(source: JsonObject, block: String): String = str(obj(source[block])?.get("on")) ?: "both"

    private fun checkGate(g: JsonObject, err: (String, String) -> Unit) {
        // Wave 2 W17.
        if (g.containsKey("episodeRequired") && (g["episodeRequired"] as? JsonObject)?.isEmpty() != true) err("source.gate.episodeRequired", "an empty object")
        if (g.containsKey("coolDown")) checkCoolDown(g["coolDown"], err)
        // Review 2 F2: a throttled answer is a plain error (no status, no wait, no provider scope).
        if (g.containsKey("throttle")) {
            if (g["throttle"] != JsonPrimitive("plainError")) err("source.gate.throttle", "'plainError' or absent")
            else if (g.containsKey("coolDown")) err("source.gate.throttle", "not with gate.coolDown")
        }
    }

    private fun checkCoolDown(v: JsonElement?, err: (String, String) -> Unit) {
        val c = v as? JsonObject
        if (c == null) { err("source.gate.coolDown", "an object { maxSec }"); return }
        for (key in c.keys) if (key !in COOL_KEYS) err("source.gate.coolDown.$key", "unknown field")
        if (c.containsKey("maxSec") && whole(c["maxSec"])?.let { it in 1..86400 } != true) err("source.gate.coolDown.maxSec", "whole seconds 1 to 86400")
        // Wave 1 K15 (review fault 2): the wait with no Retry-After, and the daily plan limit to 00:00 UTC.
        if (c.containsKey("defaultSec") && whole(c["defaultSec"])?.let { it in 1..86400 } != true) err("source.gate.coolDown.defaultSec", "whole seconds 1 to 86400")
        if (c.containsKey("dailyLimit") && c["dailyLimit"] != JsonPrimitive(true)) err("source.gate.coolDown.dailyLimit", "true or absent")
        // Wave 1 follow-up K15: the wait for a quota answer (a non-2xx body that names a quota).
        if (c.containsKey("quotaSec") && whole(c["quotaSec"])?.let { it in 1..86400 } != true) err("source.gate.coolDown.quotaSec", "whole seconds 1 to 86400")
        // Review 2 F1: a non-2xx answer whose body says quota or rate limit is a throttle answer too.
        if (c.containsKey("fromBody") && c["fromBody"] != JsonPrimitive(true)) err("source.gate.coolDown.fromBody", "true or absent")
    }

    private fun checkIds(ids: JsonObject, source: JsonObject, err: (String, String) -> Unit) {
        if (!ids.containsKey("imdb")) return
        val f = "source.ids.imdb"
        val m = ids["imdb"] as? JsonObject
        val shape = "one of { required: true } or { optional: true, fallback }"
        if (m == null) { err(f, shape); return }
        for (key in m.keys) if (key !in setOf("required", "optional", "fallback", "waitMs")) err("$f.$key", "unknown field")
        val req = m.containsKey("required")
        val opt = m.containsKey("optional")
        if (req == opt || (req && !isTrue(m["required"])) || (opt && !isTrue(m["optional"])) || (req && m.containsKey("fallback"))) err(f, shape)
        if (opt && isTrue(m["optional"])) {
            if (!m.containsKey("fallback")) err("$f.fallback", "required with optional")
            else {
                val t = str(m["fallback"])
                val names = t?.let { TOKEN.findAll(it).map { x -> x.groupValues[1] }.toList() }
                val sample = t?.let { TOKEN.replace(it, "1") }
                if (t == null || t.isEmpty() || t.length > 100 || names!!.any { it !in setOf("tmdb", "season", "episode") } ||
                    sample!!.contains('{') || sample.contains('}') || !FALLBACK_OK.matches(sample)) err("$f.fallback", "only {tmdb} {season} {episode}")
            }
            if (str(obj(source["accepts"])?.get("id")) == "imdb") err("$f.optional", "not with accepts.id imdb: the title id must exist")
        }
        if (m.containsKey("waitMs") && whole(m["waitMs"])?.let { it in 1..4000 } != true) err("$f.waitMs", "whole milliseconds 1 to 4000")
    }

    private fun checkHosts(h: JsonObject, master: Boolean, findHook: Boolean, err: (String, String) -> Unit) {
        if (h.containsKey("followMove")) {
            val fm = h["followMove"] as? JsonObject
            if (fm == null) err("source.hosts.followMove", "an empty object")
            else if (fm.isNotEmpty()) err("source.hosts.followMove", "an empty object")
            if (findHook) err("source.hosts.followMove", "not with hooks.find")
        }
        if (h.containsKey("relays")) {
            val r = h["relays"] as? JsonObject
            val fromShape = r != null && r.containsKey("from") && !r.containsKey("list") && r.keys.all { it in setOf("from", "max") }
            val listShape = r != null && r.containsKey("list") && r.keys.all { it in RELAY_LIST_KEYS }
            if (!fromShape && !listShape) err("source.hosts.relays", "{ from, max } or { list }")
            if (fromShape) {
                if (!pathOk(r!!["from"])) err("source.hosts.relays.from", "a dotted path of field names, like data.items")
                if (r.containsKey("max") && whole(r["max"])?.let { it in 1..4 } != true) err("source.hosts.relays.max", "1 to 4")
            }
            if (listShape) {
                val l = r!!["list"] as? JsonArray
                val ok = l != null && l.size in 1..4 && l.all { v -> str(v)?.let { s -> RelayHosts.publicOrigin(s) == s } == true }
                if (!ok) err("source.hosts.relays.list", "1 to 4 https origins with no path")
            }
            // Wave 2 W26 (Node jsonSourceKeysCheck): each flag true, and only with list.
            if (r != null) for (k in listOf("perHostHeaders", "onlyListedOrigins")) {
                if (!r.containsKey(k)) continue
                if (r[k] != JsonPrimitive(true)) err("source.hosts.relays.$k", "true or absent")
                if (r["list"] !is JsonArray) err("source.hosts.relays.$k", "only with list")
            }
            if (!master) err("source.hosts.relays", "only with output master")
        }
        // Wave 2 W12.
        if (h.containsKey("walk")) {
            val w = h["walk"] as? JsonObject
            if (w == null || w.keys.any { it != "list" && it !in StepParts.WALK_KEYS }) err("source.hosts.walk", "an object { list }")
            else {
                val l = w["list"] as? JsonArray
                val ok = l != null && l.size in 1..4 && l.all { v -> str(v)?.let { s -> RelayHosts.publicOrigin(s) == s } == true }
                if (!ok) err("source.hosts.walk.list", "1 to 4 https origins")
            }
            if (h.containsKey("followMove")) err("source.hosts.walk", "not with hosts.followMove")
        }
        if (h.containsKey("badHostMs")) {
            if (!h.containsKey("relays")) err("source.hosts.badHostMs", "only with hosts.relays")
            else if (whole(h["badHostMs"])?.let { it in 0..86_400_000 } != true) err("source.hosts.badHostMs", "whole milliseconds 0 to 86400000")
        }
        // Wave 1 gate 2 K25: the step time limit marks a master host bad (only with relays).
        if (h.containsKey("timeoutMarksBad")) {
            if (h["timeoutMarksBad"] != JsonPrimitive(true)) err("source.hosts.timeoutMarksBad", "true or absent")
            else if (!h.containsKey("relays")) err("source.hosts.timeoutMarksBad", "only with hosts.relays")
        }
    }

    private fun urlTemplates(step: JsonObject): List<String> = when (val u = step["url"]) {
        is JsonObject -> u.values.mapNotNull { str(it) }
        else -> listOfNotNull(str(u))
    }

    private fun checkFind(fd: JsonObject, source: JsonObject, stepList: List<JsonObject>, names: List<String?>, findHook: Boolean, err: (String, String) -> Unit) {
        if (fd.containsKey("retry")) {
            val f = "source.find.retry"
            val r = fd["retry"] as? JsonObject
            if (r == null) err(f, "an object { on, times, delayMs }")
            else {
                for (key in r.keys) if (key !in setOf("on", "times", "delayMs", "per", "growth")) err("$f.$key", "unknown field")
                // Wave 3: a list in on ('reset', 'network', '5xx', 'empty') is a server key (Node jsonSourceSearchCheck).
                if (str(r["on"]) != "reset" && r["on"] !is JsonArray) err("$f.on", "only 'reset'")
                if (whole(r["times"])?.let { it in 1..3 } != true) err("$f.times", "1 to 3")
                if (r.containsKey("delayMs") && whole(r["delayMs"])?.let { it in 0..1000 } != true) err("$f.delayMs", "whole milliseconds 0 to 1000")
                // Wave 1 gate 2 K24: 'hop' retries only the redirect hop that reset; only hosts.followMove reads hop by hop.
                if (r.containsKey("per")) {
                    val per = r["per"]
                    if (per != JsonPrimitive("request") && per != JsonPrimitive("hop")) err("$f.per", "'request', 'hop' or absent")
                    else if (per == JsonPrimitive("hop") && obj(source["hosts"])?.containsKey("followMove") != true) err("$f.per", "'hop' only with hosts.followMove")
                }
            }
            if (findHook) err(f, "not with hooks.find")
        }
        if (fd.containsKey("titleSearch")) {
            val f = "source.find.titleSearch"
            val t = fd["titleSearch"] as? JsonObject
            if (t == null) { err(f, "an object { step, list, title, year, spellings }"); return }
            for (key in t.keys) when (key) {
                "step", "list", "title", "year", "spellings", "match", "seasonWord" -> {}
                else -> err("$f.$key", "unknown field")
            }
            val step = str(t["step"])
            val i = names.indexOf(step)
            if (step == null || i < 0) err("$f.step", "names a step in requests")
            else {
                if (stepList[i].containsKey("choose")) err("$f.step", "that step has choose: titleSearch picks the item")
                val urls = urlTemplates(stepList[i])
                if (urls.isEmpty() || urls.any { !it.contains("{title}") }) err("$f.step", "its url needs {title}")
            }
            for (p in listOf("list", "title")) if (!t.containsKey(p)) err("$f.$p", "required") else if (!pathOk(t[p])) err("$f.$p", "a dotted path of field names, like data.items")
            if (t.containsKey("year") && !pathOk(t["year"])) err("$f.year", "a dotted path of field names, like data.items")
            if (t.containsKey("spellings")) {
                val sp = t["spellings"] as? JsonObject
                if (sp == null) err("$f.spellings", "an object { withYear }")
                else {
                    for (key in sp.keys) if (key != "withYear") err("$f.spellings.$key", "unknown field")
                    if (sp.containsKey("withYear") && !isBool(sp["withYear"])) err("$f.spellings.withYear", "true or false")
                }
            }
            // SPEC 10 R3: the search and its title proof run on the same side.
            if (obj(obj(source["pageProof"])?.get("sameTitle")) == null || sideOf(source, "pageProof") != sideOf(source, "find"))
                err(f, "needs pageProof.sameTitle on the same side")
            if (findHook) err(f, "not with hooks.find")
        }
    }

    private const val SECRETS_MAX = 8

    private fun checkDecode(d: JsonObject, source: JsonObject, err: (String, String) -> Unit) {
        val f = "source.decode"
        if (str(d["hook"])?.let { it in DECODE_HOOKS } != true) err("$f.hook", "unknown hook; registered: ${DECODE_HOOKS.joinToString(", ").ifEmpty { "none" }}")
        else {
            // The block says what the hook reads: decode.body a body hook, else the root (Node jsonSourceHooks blockTakes).
            val takes = com.chitram.app.engine.hooks.DecodeHooks.of(str(d["hook"]))!!.takes
            val body = d.containsKey("body")
            if (body && takes != "body") err("$f.body", "this hook does not read a body")
            if (!body && takes == "body") err("$f.hook", "this hook reads a body: set decode.body")
            if (takes == "value" && !d.containsKey("field")) err("$f.hook", "this hook reads one link value")
            if (takes == "body" && d["body"] != JsonPrimitive(true) && d["body"] !is JsonObject) err("$f.body", "true")
        }
        if (d.containsKey("into") && str(d["into"])?.let { FIELD_NAME.matches(it) && it !in FORBIDDEN } != true) err("$f.into", "one field name")
        if (d.containsKey("secrets")) {
            val named = obj(source["secrets"])?.keys.orEmpty()
            val l = d["secrets"] as? JsonArray
            // Wave 1: the heal list cap (Node jsonSource3Check.js SECRETS_MAX, lib/selfheal/config.js MAX_SEAL_SECRETS).
            if (l == null || l.size > SECRETS_MAX) err("$f.secrets", "0 to $SECRETS_MAX names from source.secrets")
            else l.forEachIndexed { i, v -> if (str(v)?.let { it in named } != true) err("$f.secrets.$i", "not named in source.secrets") }
        }
        if (d.containsKey("maxIterations") && whole(d["maxIterations"])?.let { it in 1..1_000_000 } != true) err("$f.maxIterations", "1 to 1000000")
    }

    private fun checkPageProof(pp: JsonObject, source: JsonObject, err: (String, String) -> Unit) {
        val f = "source.pageProof"
        // Wave 1 follow-up K19: a page for another title is an error, not "not listed".
        if (pp.containsKey("mismatch")) {
            if (pp["mismatch"] != JsonPrimitive("error")) err("$f.mismatch", "'error' or absent")
            else if (!pp.containsKey("idOnPage") && !pp.containsKey("episodeOnPage")) err("$f.mismatch", "needs pageProof.idOnPage or pageProof.episodeOnPage")
        }
        // Review 2: with mismatch 'error', a page for another real episode whose final path ends in
        // that episode's two numbers is not listed (the site sent a missing episode elsewhere).
        if (pp.containsKey("otherEpisodeInPath")) {
            if (pp["otherEpisodeInPath"] != JsonPrimitive("notListed")) err("$f.otherEpisodeInPath", "'notListed' or absent")
            else if (pp["mismatch"] != JsonPrimitive("error") || !pp.containsKey("episodeOnPage")) err("$f.otherEpisodeInPath", "needs pageProof.mismatch 'error' and pageProof.episodeOnPage")
        }
        if (pp.containsKey("idOnPage")) {
            val o = pp["idOnPage"] as? JsonObject
            if (o == null) err("$f.idOnPage", "an object { path, required, whenPresent }")
            else {
                for (key in o.keys) if (key !in setOf("path", "required", "whenPresent")) err("$f.idOnPage.$key", "unknown field")
                if (!o.containsKey("path")) err("$f.idOnPage.path", "required") else if (!pathOk(o["path"])) err("$f.idOnPage.path", "a dotted path of field names, like data.items")
                if (o.containsKey("required") && !isBool(o["required"])) err("$f.idOnPage.required", "true or false")
                if (o.containsKey("whenPresent")) {
                    val l = o["whenPresent"] as? JsonArray
                    if (l == null || l.size !in 1..3 || l.any { !pathOk(it) }) err("$f.idOnPage.whenPresent", "1 to 3 dotted paths")
                }
            }
            if (obj(source["pick"])?.containsKey("titleId") == true) err("$f.idOnPage", "not with pick.titleId: one place for the id")
        }
        if (pp.containsKey("episodeOnPage")) {
            val o = pp["episodeOnPage"] as? JsonObject
            if (o == null) err("$f.episodeOnPage", "an object { season, episode, kind, filmKind }")
            else {
                for (key in o.keys) if (key !in setOf("season", "episode", "kind", "filmKind")) err("$f.episodeOnPage.$key", "unknown field")
                for (p in listOf("season", "episode")) if (!o.containsKey(p)) err("$f.episodeOnPage.$p", "required") else if (!pathOk(o[p])) err("$f.episodeOnPage.$p", "a dotted path of field names, like data.items")
                if (o.containsKey("kind")) {
                    if (!pathOk(o["kind"])) err("$f.episodeOnPage.kind", "a dotted path of field names, like data.items")
                    if (!o.containsKey("filmKind")) err("$f.episodeOnPage.filmKind", "required with kind")
                }
                if (o.containsKey("filmKind")) {
                    val t = str(o["filmKind"])
                    if (!o.containsKey("kind")) err("$f.episodeOnPage.filmKind", "only with kind")
                    else if (t == null || t.length !in 1..20) err("$f.episodeOnPage.filmKind", "text of 1 to 20 characters")
                }
            }
        }
        if (pp.containsKey("idInAddress")) {
            val o = pp["idInAddress"] as? JsonObject
            if (o == null || o.isNotEmpty()) err("$f.idInAddress", "an empty object")
            // The id the request was made with must sit in the last step's address for every accepted type.
            val accepts = obj(source["accepts"])
            val idName = if (str(accepts?.get("id")) == "imdb") "imdb" else "tmdb"
            val last: JsonElement? = steps(source).lastOrNull()?.get("url") ?: source["requestUrls"]
            for (t in listOf("movie", "tv")) {
                if (!isTrue(accepts?.get(t))) continue
                val tpl = str(if (last is JsonObject) last[t] else last)
                if (tpl == null || !tpl.contains("{$idName}")) err("$f.idInAddress", "the last step's $t address needs {$idName}")
            }
        }
        if (pp.containsKey("sameTitle")) {
            val o = pp["sameTitle"] as? JsonObject
            if (o == null) err("$f.sameTitle", "an object { yearSlack }")
            else {
                for (key in o.keys) when (key) {
                    "yearSlack" -> if (whole(o["yearSlack"])?.let { it == 0L || it == 1L } != true) err("$f.sameTitle.yearSlack", "0 or 1")
                    else -> err("$f.sameTitle.$key", "unknown field")
                }
            }
            if (obj(obj(source["find"])?.get("titleSearch")) == null || sideOf(source, "pageProof") != sideOf(source, "find"))
                err("$f.sameTitle", "needs find.titleSearch on the same side")
        }
    }

    private fun checkSources(sv: JsonObject, source: JsonObject, stepList: List<JsonObject>, names: List<String?>, master: Boolean, findHook: Boolean, err: (String, String) -> Unit) {
        val f = "source.sources"
        val mode = str(sv["mode"])
        val ask = sv["askEach"]
        when (mode) {
            "all", "inTurn", "hedge" -> {}
            // A saved case checks this text (records3 sources-race-not-built).
            "race", "phased" -> err("$f.mode", "not built yet")
            else -> err("$f.mode", "one of 'all', 'inTurn', 'hedge'")
        }
        if (mode == "hedge" && ask == null) err("$f.mode", "hedge needs sources.askEach")
        if (!master && ask == null) err("$f.mode", "only with output master or sources.askEach")
        if (sv.containsKey("afterMs")) {
            if (mode != "hedge") err("$f.afterMs", "only with mode hedge")
            else if (whole(sv["afterMs"])?.let { it in 100..60_000 } != true) err("$f.afterMs", "whole milliseconds 100 to 60000")
        } else if (mode == "hedge") err("$f.afterMs", "whole milliseconds 100 to 60000")
        // Wave 1 K12.
        if (sv.containsKey("firstErrorStops")) {
            if (sv["firstErrorStops"] != JsonPrimitive(true)) err("$f.firstErrorStops", "true or absent")
            else if (mode != "inTurn" && mode != "hedge") err("$f.firstErrorStops", "only with mode inTurn or hedge")
        }
        // Wave 1 gate 2 K26.
        if (sv.containsKey("failedError")) {
            if (sv["failedError"] != JsonPrimitive("generic")) err("$f.failedError", "'generic' or absent")
            else if (ask != null) err("$f.failedError", "not with sources.askEach")
        }
        if (ask != null) {
            val a = ask as? JsonObject
            if (a == null) err("$f.askEach", "an object { as, list, fromStep }")
            else {
                for (key in a.keys) when (key) {
                    "as", "list", "fromStep", "playbackHeaders" -> {}
                    in StepParts.ASK_EACH_KEYS -> {}
                    else -> err("$f.askEach.$key", "unknown field")
                }
                val taken = stepList.flatMap { obj(it["take"])?.keys.orEmpty() }
                val n = str(a["as"])
                if (n == null || !VALUE_NAME.matches(n) || n in taken) err("$f.askEach.as", "a value name not taken by a step")
                val l = a["list"] as? JsonArray
                val words = l?.map { str(it) }
                if (l == null || l.size !in 1..16 || words!!.any { it == null || !ASK_WORD.matches(it) } || words.toSet().size != words.size)
                    err("$f.askEach.list", "1 to 16 distinct short words")
                val from = str(a["fromStep"])
                val i = names.indexOf(from)
                val ts = names.indexOf(str(obj(obj(source["find"])?.get("titleSearch"))?.get("step")))
                if (from == null || i < 0 || (ts >= 0 && i <= ts)) err("$f.askEach.fromStep", "names a step in requests after the titleSearch step")
                // Wave 1 K6: the header values are checked by SourceSpec (as source.playbackHeaders).
                if (a.containsKey("playbackHeaders")) {
                    val ph = a["playbackHeaders"] as? JsonObject
                    if (ph == null) err("$f.askEach.playbackHeaders", "an object keyed by list words")
                    else for (w in ph.keys) if (words == null || w !in words) err("$f.askEach.playbackHeaders.$w", "not in sources.askEach.list")
                }
            }
        }
        if (findHook) err(f, "not with hooks.find")
    }

    private fun checkLength(lp: JsonObject, err: (String, String) -> Unit) {
        if (lp.containsKey("pageRuntime")) {
            val l = lp["pageRuntime"] as? JsonArray
            if (l == null || l.size !in 1..2 || l.any { !pathOk(it) }) err("source.lengthProof.pageRuntime", "1 to 2 dotted paths")
        }
        if (lp.containsKey("perSource") && !isBool(lp["perSource"])) err("source.lengthProof.perSource", "true or false")
        if (lp.containsKey("rule") && str(lp["rule"]) !in LENGTH_RULES) err("source.lengthProof.rule", "one of 'oneLevel', 'twoLevel'")
        if (lp.containsKey("onDevice") && !isBool(lp["onDevice"])) err("source.lengthProof.onDevice", "true or false")
        // Wave 1 follow-up K17: the length proof is waited for inside the title budget.
        if (lp.containsKey("waitInBudget") && !isBool(lp["waitInBudget"])) err("source.lengthProof.waitInBudget", "true or false")
        // Wave 1 follow-up K18: a series is checked against the page runtime.
        if (lp.containsKey("seriesRuntime") && str(lp["seriesRuntime"]) != "page") err("source.lengthProof.seriesRuntime", "'page' or absent")
        else if (lp.containsKey("seriesRuntime") && !lp.containsKey("pageRuntime")) err("source.lengthProof.seriesRuntime", "needs lengthProof.pageRuntime")
        // Review 2 F4: a wrong film by length answers "not listed".
        if (lp.containsKey("wrongFilm") && lp["wrongFilm"] != JsonPrimitive("notListed")) err("source.lengthProof.wrongFilm", "'notListed' or absent")
    }

    private val DROP_KEYS = setOf("match", "in", "when", "then", "reason", "onlyFor")
    private val DROP_IN = setOf("link", "path", "query")
    private val DROP_WHEN = setOf("matches", "notMatches")
    private val DROP_THEN = setOf("skip", "drop")
    /** lib/selfheal/dropAccount.js reasons a record may name. */
    val DROP_REASONS = listOf("shape", "policy", "unsupported-kind", "parse", "hevc", "no-variants")

    /** Wave 1 K5: `pick.dropWhen`, 1 to 8 { match, in, when, then, reason, onlyFor }. */
    private fun checkDropWhen(v: JsonElement?, source: JsonObject, err: (String, String) -> Unit) {
        val f = "source.pick.dropWhen"
        val l = v as? JsonArray
        if (l == null || l.size !in 1..8) { err(f, "1 to 8 entries"); return }
        val words = (obj(obj(obj(source["sources"])?.get("askEach")))?.get("list") as? JsonArray)?.mapNotNull { str(it) }
        l.forEachIndexed { i, x ->
            val ef = "$f.$i"
            val e = x as? JsonObject
            if (e == null) { err(ef, "an object { match, in, when, then, reason, onlyFor }"); return@forEachIndexed }
            for (key in e.keys) if (key !in DROP_KEYS) err("$ef.$key", "unknown field")
            val m = str(e["match"])
            if (m == null || !Grammar.patternValid(m)) err("$ef.match", "outside the shared pattern grammar")
            if (str(e["in"]) !in DROP_IN) err("$ef.in", "one of 'link', 'path', 'query'")
            if (e.containsKey("when") && str(e["when"]) !in DROP_WHEN) err("$ef.when", "one of 'matches', 'notMatches'")
            val then = str(e["then"])
            if (then !in DROP_THEN) err("$ef.then", "one of 'skip', 'drop'")
            if (then == "drop" && !e.containsKey("reason")) err("$ef.reason", "required with drop")
            else if (e.containsKey("reason") && then != "drop") err("$ef.reason", "only with drop")
            else if (e.containsKey("reason") && str(e["reason"]) !in DROP_REASONS) err("$ef.reason", "one of ${DROP_REASONS.joinToString(", ") { "'$it'" }}")
            if (e.containsKey("onlyFor")) {
                val o = e["onlyFor"] as? JsonArray
                if (o == null || o.isEmpty() || words == null || o.any { w -> str(w)?.let { it in words } != true }) err("$ef.onlyFor", "words from sources.askEach.list")
            }
        }
    }

    private fun checkHeal(h: JsonObject, source: JsonObject, err: (String, String) -> Unit) {
        if (!h.containsKey("redirectMove")) return
        val r = h["redirectMove"] as? JsonObject
        if (r == null || r.isNotEmpty()) err("source.heal.redirectMove", "an empty object")
        if (obj(obj(source["hosts"])?.get("followMove")) == null) err("source.heal.redirectMove", "needs hosts.followMove")
        // SPEC 10 R3: the move is stored on the server, so followMove must run there too.
        else if (sideOf(source, "hosts") == "device") err("source.heal.redirectMove", "needs hosts.followMove on a side that includes the server")
    }

    private val RELAY_LIST_KEYS = setOf("list", "perHostHeaders", "onlyListedOrigins")
    private val STATED = setOf("any", "hint", "oneRendition")
    private val TRACK_NAME = setOf("none", "languageOnly", "raw")
    private val STATED_TEXT_KEYS = setOf("after", "dropParenthesis", "none", "noSubtitleWords", "keepUnknown")
    private val ALIAS_WORD = Regex("^[a-z][a-z -]{0,29}$")

    /** Wave 2 W4, W14, W15, W22: the source `languages` block. */
    private fun checkLanguages(l: JsonObject, err: (String, String) -> Unit) {
        val f = "source.languages"
        if (l.containsKey("stated") && str(l["stated"]) !in STATED) err("$f.stated", "one of 'any', 'hint', 'oneRendition'")
        if (l.containsKey("trackName") && str(l["trackName"]) !in TRACK_NAME) err("$f.trackName", "one of 'none', 'languageOnly', 'raw'")
        if (l.containsKey("statedText")) {
            val t = l["statedText"] as? JsonObject
            if (t == null) err("$f.statedText", "an object { after, dropParenthesis, none, noSubtitleWords, keepUnknown }")
            else {
                for (key in t.keys) if (key !in STATED_TEXT_KEYS) err("$f.statedText.$key", "unknown field")
                if (t.containsKey("after") && str(t["after"])?.length != 1) err("$f.statedText.after", "one character")
                if (t.containsKey("none")) {
                    val n = t["none"] as? JsonArray
                    if (n == null || n.size !in 1..8 || n.any { w -> str(w)?.let { it.isNotBlank() && it.length <= 30 } != true }) err("$f.statedText.none", "1 to 8 words")
                }
                for (k in listOf("dropParenthesis", "noSubtitleWords", "keepUnknown")) if (t.containsKey(k) && !isBool(t[k])) err("$f.statedText.$k", "true or false")
            }
        }
        if (l.containsKey("aliases")) {
            val a = l["aliases"] as? JsonObject
            val ok = a != null && a.size in 1..16 && a.all { (k, v) -> ALIAS_WORD.matches(k) && Grammar.knownLanguage(str(v)) != null }
            if (!ok) err("$f.aliases", "1 to 16 { word: known language }")
        }
        if (l.containsKey("oneClaimWins")) {
            val o = l["oneClaimWins"] as? JsonObject
            if (o == null) err("$f.oneClaimWins", "an object { language }")
            else {
                for (key in o.keys) if (key != "language") err("$f.oneClaimWins.$key", "unknown field")
                if (Grammar.knownLanguage(str(o["language"])) == null) err("$f.oneClaimWins.language", "a known language name or code, like Telugu or te")
            }
        }
    }

    /** Wave 2 W13: `pick.notHereWhen` { path, is: "null", unlessAny }. */
    private fun checkNotHere(v: JsonElement?, err: (String, String) -> Unit) {
        val f = "source.pick.notHereWhen"
        val o = v as? JsonObject
        if (o == null) { err(f, "an object { path, is, unlessAny }"); return }
        for (key in o.keys) if (key !in setOf("path", "is", "unlessAny")) err("$f.$key", "unknown field")
        if (!o.containsKey("path")) err("$f.path", "required") else if (!pathOk(o["path"])) err("$f.path", "a dotted path of field names, like data.items")
        if (str(o["is"]) != "null") err("$f.is", "only 'null'")
        if (o.containsKey("unlessAny")) {
            val l = o["unlessAny"] as? JsonArray
            if (l == null || l.size !in 1..4 || l.any { !pathOk(it) }) err("$f.unlessAny", "1 to 4 dotted paths")
        }
    }

    private val HEADER_NAME = Regex("^[A-Za-z0-9-]{1,40}$")
    private val ONE_LINE_BAD = Regex("[\\r\\n\\u2028\\u2029\\u0000-\\u001f\\u007f]")
    /** Placeholders a read header may use: those that need no lookup. */
    private val READ_TOKENS = setOf("base", "tmdb", "season", "episode")

    /**
     * Lead decision L7: `media.readHeaders` = 1..4 { Header: template } sent on master, variant
     * and length reads. Never a secret (those reads go to hosts the record does not list), never a
     * row header. Texts as Node jsonSource3Check readHeadersCheck.
     */
    private fun checkMedia(m: JsonObject, master: Boolean, err: (String, String) -> Unit) {
        if (!m.containsKey("readHeaders")) return
        val f = "source.media.readHeaders"
        val h = m["readHeaders"] as? JsonObject
        if (h == null || h.size !in 1..4) err(f, "1 to 4 { Header: template }")
        else for ((k, x) in h) {
            val hf = "$f.$k"
            if (!HEADER_NAME.matches(k)) { err(hf, "bad header name"); continue }
            if (SourceSpec.BAD_HEADER.matches(k)) { err(hf, "this header is set by the engine or refused (Cookie, Authorization, Host, Content-Length, Content-Type, Transfer-Encoding, Connection, Range)"); continue }
            val v = str(x)
            if (v == null || v.isEmpty() || v.length > 300 || ONE_LINE_BAD.containsMatchIn(v)) { err(hf, "value must be one line up to 300 characters"); continue }
            if (v.contains("{secret.")) { err(hf, "never {secret.*}: master reads go to hosts the record does not list"); continue }
            if (SourceSpec.SECRET_NAME.containsMatchIn(k) || SourceSpec.looksSecret(v)) { err(hf, "looks like a secret: master reads never carry one"); continue }
            val names = TOKEN.findAll(v).map { it.groupValues[1] }.toList()
            val rest = TOKEN.replace(v, "")
            if (names.any { it !in READ_TOKENS } || rest.contains('{') || rest.contains('}')) err(hf, "only {base} {tmdb} {season} {episode}")
        }
        if (!master) err(f, "only with output master")
    }

    /** SPEC 2.12: `fields.thumbs` (engine 3, master list only). */
    fun checkThumbs(v: JsonElement?, master: Boolean, hasList: Boolean, err: (String, String) -> Unit) {
        val f = "source.fields.thumbs"
        if (!master || !hasList) { err(f, "only with output master and fields.list"); return }
        val o = v as? JsonObject
        if (o == null) { err(f, "an object { vtt, sprite }"); return }
        for (key in o.keys) if (key !in setOf("vtt", "sprite")) err("$f.$key", "unknown field")
        if (!o.containsKey("vtt")) err("$f.vtt", "required") else if (!pathOk(o["vtt"])) err("$f.vtt", "a dotted path of field names, like data.items")
        if (o.containsKey("sprite") && !pathOk(o["sprite"])) err("$f.sprite", "a dotted path of field names, like data.items")
    }

    /** SPEC 2.7: `extract: { from: "script", names }` on a request step. */
    fun checkScript(field: String, v: JsonObject, err: (String, String) -> Unit) {
        for (key in v.keys) if (key !in setOf("from", "names", "assign")) err("$field.$key", "unknown field")
        // Wave 2 W11.
        if (v.containsKey("assign") && str(v["assign"]) !in setOf("window", "any")) err("$field.assign", "one of 'window', 'any'")
        val n = v["names"] as? JsonObject
        if (n == null || n.size !in 1..3 || n.keys.any { !VALUE_NAME.matches(it) }) { err("$field.names", "1 to 3 { valueName: NAME }"); return }
        for ((k, x) in n) if (str(x)?.let { SCRIPT_NAME.matches(it) } != true) err("$field.names.$k", "a NAME of letters, digits and _")
    }

    // ---- settings of one checked source (engine 3 run) ----------------------------------------

    class Imdb(val required: Boolean, val fallback: String?, val waitMs: Long?)
    private val COOL_KEYS = setOf("maxSec", "defaultSec", "dailyLimit", "quotaSec", "fromBody")

    /** [perHop]: wave 1 gate 2 K24 find.retry.per 'hop'. */
    class Retry(val times: Int, val delayMs: Long, val perHop: Boolean = false)
    /** [timeoutMarksBad]: wave 1 gate 2 K25 hosts.timeoutMarksBad. */
    class Relays(val from: String?, val max: Int, val list: List<String>?, val badHostMs: Long, val timeoutMarksBad: Boolean = false)
    class TitleSearch(val step: String, val list: String, val title: String, val year: String?, val spellings: Boolean, val withYear: Boolean, val yearSlack: Int)
    class IdOnPage(val path: String, val required: Boolean, val whenPresent: List<String>)
    class EpisodeOnPage(val season: String, val episode: String, val kind: String?, val filmKind: String?)
    class AskEach(val name: String, val list: List<String>, val fromStep: String,
                  /** Wave 1 K6: list word -> header templates that replace source.playbackHeaders for that source. */
                  val playbackHeaders: Map<String, JsonObject> = emptyMap())
    /** Wave 1 K5: one pick.dropWhen entry. [pattern] uses the shared grammar (flag i). */
    class DropRule(val pattern: String, val part: String, val notMatches: Boolean, val drop: Boolean, val reason: String?, val onlyFor: Set<String>?)
    class Thumbs(val vtt: String, val sprite: String?)
    /** Wave 2 W13. */
    class NotHere(val path: String, val unlessAny: List<String>)
    /** Wave 2 W15. */
    class StatedText(val after: String?, val dropParenthesis: Boolean, val none: Set<String>, val noSubtitleWords: Boolean, val keepUnknown: Boolean)

    /** The built settings a (valid, device-view) engine 3 source writes; null / false = off. */
    class Settings(src: JsonObject) {
        private fun o(v: JsonElement?) = v as? JsonObject
        private fun n(v: JsonElement?) = whole(v)
        private val gate = o(src["gate"])
        private val ids = o(src["ids"])
        private val hosts = o(src["hosts"])
        private val find = o(src["find"])
        private val pageProof = o(src["pageProof"])
        private val sourcesBlock = o(src["sources"])
        private val lengthProof = o(src["lengthProof"])
        private val media = o(src["media"])
        private val languages = o(src["languages"])
        /** Wave 2 master keys (MasterKeys). */
        val keys2 = MasterKeys.Opts(src)

        val coolDownMaxSec: Long? = o(gate?.get("coolDown"))?.let { n(it["maxSec"]) ?: COOL_DEFAULT_SEC }
        /** Wave 1 K15: seconds a throttle with no Retry-After waits (gate.coolDown.defaultSec, else 60). */
        val coolDownDefaultSec: Long = n(o(gate?.get("coolDown"))?.get("defaultSec")) ?: COOL_WAIT_SEC
        /** Wave 1 K15: a daily plan limit answer waits to the next 00:00 UTC. */
        val coolDownDailyLimit: Boolean = o(gate?.get("coolDown"))?.get("dailyLimit") == JsonPrimitive(true)
        /** Wave 1 follow-up K15: gate.coolDown.quotaSec, the wait for a quota answer, or null. */
        val coolDownQuotaSec: Long? = n(o(gate?.get("coolDown"))?.get("quotaSec"))
        /** Wave 1 follow-up K17: the length proof is waited for inside the title budget. */
        val waitInBudget: Boolean = isTrue(lengthProof?.get("waitInBudget"))
        /** Wave 1 follow-up K18: a series is checked against the page runtime. */
        val seriesRuntimePage: Boolean = str(lengthProof?.get("seriesRuntime")) == "page"
        /** Wave 1 follow-up K19: a page for another title is an error, not "not listed". */
        val mismatchError: Boolean = str(pageProof?.get("mismatch")) == "error"
        /** Review 2: pageProof.otherEpisodeInPath 'notListed' (needs mismatch 'error'). */
        val otherEpisodeInPath: Boolean = str(pageProof?.get("otherEpisodeInPath")) == "notListed"
        /** Review 2 F1: gate.coolDown.fromBody, a non-2xx quota or rate-limit body is a throttle answer. */
        val coolDownFromBody: Boolean = o(gate?.get("coolDown"))?.get("fromBody") == JsonPrimitive(true)
        /** Review 2 F2: gate.throttle 'plainError', a throttled answer is a plain error, nothing parked. */
        val plainThrottle: Boolean = str(gate?.get("throttle")) == "plainError"
        /** Review 2 F4: lengthProof.wrongFilm 'notListed', a wrong film by length is not listed. */
        val wrongFilmNotListed: Boolean = str(lengthProof?.get("wrongFilm")) == "notListed"
        val imdb: Imdb? = o(ids?.get("imdb"))?.let { Imdb(isTrue(it["required"]), str(it["fallback"]), n(it["waitMs"])) }
        val retry: Retry? = o(find?.get("retry"))?.let { Retry(n(it["times"])?.toInt() ?: 0, n(it["delayMs"]) ?: 100L, str(it["per"]) == "hop") }
        val followMove: Boolean = o(hosts?.get("followMove")) != null
        val relays: Relays? = o(hosts?.get("relays"))?.let { r ->
            Relays(str(r["from"]), n(r["max"])?.toInt() ?: 3, (r["list"] as? JsonArray)?.mapNotNull { str(it) },
                n(hosts?.get("badHostMs")) ?: RelayHosts.DEFAULT_BAD_MS, hosts?.get("timeoutMarksBad") == JsonPrimitive(true))
        }
        val titleSearch: TitleSearch? = o(find?.get("titleSearch"))?.let { t ->
            val sp = o(t["spellings"])
            TitleSearch(str(t["step"]).orEmpty(), str(t["list"]).orEmpty(), str(t["title"]).orEmpty(), str(t["year"]), sp != null,
                sp?.let { isTrue(it["withYear"]) } == true, n(o(pageProof?.get("sameTitle"))?.get("yearSlack"))?.toInt() ?: 0)
        }
        val answerOk: String? = str(o(src["pick"])?.get("answerOk"))
        val idOnPage: IdOnPage? = o(pageProof?.get("idOnPage"))?.let { i ->
            IdOnPage(str(i["path"]).orEmpty(), isTrue(i["required"]), (i["whenPresent"] as? JsonArray)?.mapNotNull { str(it) }.orEmpty())
        }
        val episodeOnPage: EpisodeOnPage? = o(pageProof?.get("episodeOnPage"))?.let { e ->
            EpisodeOnPage(str(e["season"]).orEmpty(), str(e["episode"]).orEmpty(), str(e["kind"]), str(e["filmKind"]))
        }
        /** sources.mode, or null when the block is absent (engine 2: masters read at once, a failed one dropped). */
        val mode: String? = sourcesBlock?.let { str(it["mode"]) }
        val afterMs: Long = n(sourcesBlock?.get("afterMs")) ?: 0L
        /** Wave 1 K12: an error from source 0 ends the list (no other source asked). */
        val firstErrorStops: Boolean = sourcesBlock?.get("firstErrorStops") == JsonPrimitive(true)
        /** Wave 1 gate 2 K26: sources.failedError 'generic', no row and every master failed gives one plain error. */
        val failedGeneric: Boolean = str(sourcesBlock?.get("failedError")) == "generic"
        val askEach: AskEach? = o(sourcesBlock?.get("askEach"))?.let { a ->
            AskEach(str(a["as"]).orEmpty(), (a["list"] as? JsonArray)?.mapNotNull { str(it) }.orEmpty(), str(a["fromStep"]).orEmpty(),
                o(a["playbackHeaders"])?.mapNotNull { (w, h) -> (h as? JsonObject)?.let { w to it } }?.toMap().orEmpty())
        }
        /** Wave 1 K1: the id in the last step's final address proves the title when nothing else does. */
        val idInAddress: Boolean = o(pageProof?.get("idInAddress")) != null
        /** Wave 1 K5: pick.dropWhen entries, in record order. */
        val dropWhen: List<DropRule> = (o(src["pick"])?.get("dropWhen") as? JsonArray).orEmpty().mapNotNull { x ->
            val e = o(x) ?: return@mapNotNull null
            DropRule(str(e["match"]).orEmpty(), str(e["in"]) ?: "link", str(e["when"]) == "notMatches", str(e["then"]) == "drop", str(e["reason"]),
                (e["onlyFor"] as? JsonArray)?.mapNotNull { str(it) }?.toSet())
        }
        /** Wave 1 K3: a request step reads its answer as text (from `text`, or { movie, tv }). */
        private val textExtract: Boolean = (src["requests"] as? JsonArray).orEmpty().any { step ->
            val from = o(o(step)?.get("extract"))?.get("from")
            from is JsonObject || str(from) == "text"
        }
        /** Wave 1 K4: a fields path holds {season} or {episode}. */
        private val fieldTokens: Boolean = o(src["fields"])?.entries.orEmpty().any { (k, v) ->
            k != "thumbs" && (if (v is JsonObject) v.values.toList() else listOf(v)).any { p -> str(p)?.let { it.contains("{season}") || it.contains("{episode}") } == true }
        }
        val thumbs: Thumbs? = o(o(src["fields"])?.get("thumbs"))?.let { t -> str(t["vtt"])?.let { Thumbs(it, str(t["sprite"])) } }
        val pageRuntime: List<String> = (lengthProof?.get("pageRuntime") as? JsonArray)?.mapNotNull { str(it) }.orEmpty()
        val perSource: Boolean = isTrue(lengthProof?.get("perSource"))
        /** L7 media.readHeaders (templates, filled per title), or null when off. */
        val readHeaders: JsonObject? = o(media?.get("readHeaders"))
        /** Wave 2 W17: a tv title without season or episode is not listed, no request. */
        val episodeRequired: Boolean = o(gate?.get("episodeRequired")) != null
        /** Wave 2 W12: hosts asked in turn after source.base (null = off). */
        val walk: List<String>? = (o(hosts?.get("walk"))?.get("list") as? JsonArray)?.mapNotNull { str(it) }
        /** Wave 2 W26. */
        val perHostHeaders: Boolean = isTrue(o(hosts?.get("relays"))?.get("perHostHeaders"))
        val onlyListedOrigins: Boolean = isTrue(o(hosts?.get("relays"))?.get("onlyListedOrigins"))
        /** Wave 2 W13. */
        val notHere: NotHere? = o(o(src["pick"])?.get("notHereWhen"))?.let { n ->
            NotHere(str(n["path"]).orEmpty(), (n["unlessAny"] as? JsonArray)?.mapNotNull { str(it) }.orEmpty())
        }
        val answerHasOne: List<String> = (o(src["pick"])?.get("answerHasOne") as? JsonArray)?.mapNotNull { str(it) }.orEmpty()
        /** Wave 2 W4: "any" (absent), "hint" or "oneRendition". */
        val stated: String = str(languages?.get("stated")) ?: "any"
        /** Wave 2 W22: "none" (absent), "languageOnly" or "raw". */
        val trackName: String = str(languages?.get("trackName")) ?: "none"
        val statedText: StatedText? = o(languages?.get("statedText"))?.let { t ->
            StatedText(str(t["after"]), isTrue(t["dropParenthesis"]), (t["none"] as? JsonArray)?.mapNotNull { str(it)?.trim()?.lowercase() }.orEmpty().toSet(),
                isTrue(t["noSubtitleWords"]), isTrue(t["keepUnknown"]))
        }
        /** Wave 2 W15: lower-case word -> known language. */
        val aliases: Map<String, String> = o(languages?.get("aliases"))?.mapNotNull { (k, v) -> Grammar.knownLanguage(str(v))?.let { k.lowercase() to it } }?.toMap().orEmpty()
        /** Wave 2 W14: the language only the last link that states it keeps. */
        val oneClaimWins: String? = Grammar.knownLanguage(str(o(languages?.get("oneClaimWins"))?.get("language")))
        /** Wave 2 W16, W24, W25, W27: field and subtitle keys of this wave. */
        private val wave2Fields: Boolean = o(src["fields"])?.let { f -> f.containsKey("codec") && str(src["output"]) == "master" || f.containsKey("alsoLink") || f["url"] is JsonArray } == true ||
            o(src["subtitles"])?.let { s -> listOf("filesOnly", "bareLabel", "fromMaster", "rootList").any { s.containsKey(it) } } == true
        /** Wave 2: the master row takes the wave 2 transform (languages block or wave 2 field keys); else today's row. */
        val wave2Rows: Boolean get() = languages != null || wave2Fields
        private val sameTitle: Boolean = o(pageProof?.get("sameTitle")) != null
        private val decode: Boolean = o(src["decode"]) != null
        private val redirectMove: Boolean = o(o(src["heal"])?.get("redirectMove")) != null
        /** Wave 1 K16: a request step whose unreadable JSON answer is "not listed" (extract.unreadable). */
        private val unreadable: Boolean = (src["requests"] as? JsonArray).orEmpty()
            .any { step -> str(o(o(step)?.get("extract"))?.get("unreadable")) == "notListed" }
        private val scripts: Boolean = (src["requests"] as? JsonArray).orEmpty()
            .any { step -> o(o(step)?.get("extract"))?.let { str(it["from"]) == "script" && o(it["names"]) != null } == true }

        /**
         * True when at least one built setting is on (`on` alone does not count), as Node
         * jsonSource3Check.anyBuilt. Lead decision L4: none = the engine 2 path unchanged,
         * no serverLabel or providerGroup.
         */
        val anyOn: Boolean = coolDownMaxSec != null || imdb != null || retry != null || followMove || relays != null ||
            titleSearch != null || answerOk != null || idOnPage != null || episodeOnPage != null || sameTitle ||
            sourcesBlock != null || thumbs != null || pageRuntime.isNotEmpty() || perSource || decode || redirectMove || scripts ||
            readHeaders != null || idInAddress || dropWhen.isNotEmpty() || textExtract || fieldTokens || unreadable || waitInBudget || seriesRuntimePage ||
            plainThrottle || wrongFilmNotListed || otherEpisodeInPath ||
            episodeRequired || walk != null || notHere != null || answerHasOne.isNotEmpty() || languages != null || wave2Fields || keys2.anyOn ||
            SearchSteps.settingsOf(src) != null
    }

    // ---- the device view (SPEC 0.6) ----------------------------------------------------------

    /** The source as the device runs it: a block whose `on` is "server" is absent. `pick` has no `on` (lead decision L1). */
    fun deviceView(source: JsonObject): JsonObject {
        var changed = false
        val out = LinkedHashMap<String, JsonElement>(source)
        for (k in BUILT) {
            val b = source[k] as? JsonObject ?: continue
            if (str(b["on"]) == "server") { out.remove(k); changed = true }
        }
        return if (changed) JsonObject(out) else source
    }

    // ---- state between titles (SPEC 0.9) -----------------------------------------------------

    /** One record's state on one engine: cool-down, bad hosts, last good host, proven move. Cleared when the source changes. */
    class State(val sourceText: String) : RelayHosts.Book() {
        /** origin -> until (ms epoch); at most [COOL_MAX], oldest dropped first. */
        val coolDown = LinkedHashMap<String, Long>()
        /** A proven move of the base (hosts.followMove): later titles start here. */
        @Volatile var moved: String? = null
        /**
         * hosts.walk on the device: the listed host that last gave the page, when it is not the record's
         * base. Later titles walk from it first; a win on the base clears it (memory only, as moved).
         */
        @Volatile var walked: String? = null
    }

    const val COOL_MAX = 32
    const val COOL_DEFAULT_SEC = 86_400L
    /** Wave 1 K15: the throttle wait with no Retry-After and no gate.coolDown.defaultSec. */
    const val COOL_WAIT_SEC = 60L

    /** SPEC 2.1: until for each origin = now + min(retryAfterSec, maxSec) s, or the later end already set (R8). */
    fun coolDownSet(state: State, origins: Collection<String>, retryAfterSec: Long, maxSec: Long, now: Long) = synchronized(state) {
        val until = now + minOf(retryAfterSec, maxSec) * 1000
        for (o in origins.distinct()) {
            // SPEC 10 R8: a repeat mark keeps the later end; it never shortens a running block.
            val had = state.coolDown.remove(o)
            if (state.coolDown.size >= COOL_MAX) state.coolDown.remove(state.coolDown.keys.first())
            state.coolDown[o] = maxOf(until, had ?: Long.MIN_VALUE)
        }
    }

    /** Seconds left on [origin]'s cool-down (ceil), or null when none is running. */
    fun coolDownLeft(state: State, origin: String, now: Long): Long? = synchronized(state) {
        val until = state.coolDown[origin] ?: return null
        if (now >= until) null else (until - now + 999) / 1000
    }

    // ---- sources (SPEC 2.11) -----------------------------------------------------------------

    /**
     * Runs [n] sources by [mode] and gives each one's result in source order (null = never
     * started, or cancelled once another won). all: every source at once. inTurn: one after
     * another; a provider throttle stops the rest. hedge: source 1 alone; the rest start
     * together when source 1 ends without rows or [afterMs] after it started; the first source
     * in list order with rows wins and the rest are cancelled. [wait] is the hedge timer
     * (tests pass a fake clock). [io] is the pool requests run on (Http.fetch uses Dispatchers.IO).
     * [firstErrorStops] (wave 1 K12, Node jsonSource3.js runSources): an error from source 0 stops
     * the list too. A not-listed answer and dropped links are not errors here. K12b (review fault 7):
     * source 0's wrong film stops it too, and so does its own timeout (a step time limit), unless the
     * title itself was cancelled (budget end or owner cancel: this coroutine is no longer active).
     */
    suspend fun runSources(mode: String, n: Int, afterMs: Long, one: suspend (Int) -> EngineResult,
                           wait: suspend (Long) -> Unit = { delay(it) },
                           io: kotlinx.coroutines.CoroutineDispatcher = kotlinx.coroutines.Dispatchers.IO,
                           firstErrorStops: Boolean = false): List<EngineResult?> {
        val out = arrayOfNulls<EngineResult>(n)
        fun ownStop(r: EngineResult.Failed) = r.cause is java.io.InterruptedIOException || r.cause is kotlinx.coroutines.CancellationException
        // A source wins with rows; a source whose links were all dropped does not (Node hasRows, wave 1 K11).
        fun won(r: EngineResult) = r is EngineResult.Rows && !r.droppedOnly
        suspend fun stops(r: EngineResult, i: Int): Boolean = when {
            r is EngineResult.Failed && r.throttled -> true
            !firstErrorStops || i != 0 -> false
            r is EngineResult.WrongFilm || (r is EngineResult.NotListed && r.wrongFilm) -> true
            r is EngineResult.Failed -> !ownStop(r) || kotlinx.coroutines.currentCoroutineContext()[kotlinx.coroutines.Job]?.isActive != false
            else -> false
        }
        when (mode) {
            "inTurn" -> for (i in 0 until n) {
                val r = one(i)
                out[i] = r
                if (stops(r, i)) break
            }
            "hedge" -> coroutineScope {
                val first = async { one(0) }
                val timer = kotlinx.coroutines.CompletableDeferred<Unit>()
                val clock = launch { wait(afterMs); timer.complete(Unit) }
                // Source 1 ends, or the timer fires, whichever is first.
                kotlinx.coroutines.selects.select<Unit> {
                    first.onAwait { }
                    timer.onAwait { }
                }
                clock.cancel()
                if (first.isCompleted) {
                    val r0 = first.await()
                    out[0] = r0
                    if (won(r0) || stops(r0, 0)) return@coroutineScope
                }
                // SPEC 2.11 + 10 R9: each source that starts sends its first request before a winner
                // can be taken. Started undispatched on [io] (the request pool), a source runs
                // to its first request here, and that request's withContext(io) runs in place:
                // a later cancel cannot catch it still queued.
                val rest: List<Deferred<EngineResult>> = (1 until n).map { i ->
                    async(io, start = kotlinx.coroutines.CoroutineStart.UNDISPATCHED) { one(i) }
                }
                if (out[0] == null) {
                    val r0 = first.await()
                    out[0] = r0
                    // A provider throttle stops the run: sources the timer started are cancelled too.
                    if (won(r0) || stops(r0, 0)) { rest.forEach { it.cancel() }; return@coroutineScope }
                }
                for ((j, d) in rest.withIndex()) {
                    val r = d.await()
                    out[j + 1] = r
                    if (won(r) || stops(r, j + 1)) { rest.drop(j + 1).forEach { it.cancel() }; break }
                }
            }
            else -> coroutineScope {
                (0 until n).map { i -> async { one(i) } }.forEachIndexed { i, d -> out[i] = d.await() }
            }
        }
        return out.toList()
    }

    /** What the joined sources give (SPEC 2.11 "Always"). [partial]: one source failed while another gave rows. */
    class Joined(val result: EngineResult, val partial: Boolean)

    /**
     * Rows joined in source order (a later row with the same url dropped). No rows: every
     * source not listed = not listed; any wrong film and no error = wrong film; else the first
     * error in source order.
     */
    fun join(results: List<EngineResult?>): Joined {
        val rows = ArrayList<com.chitram.app.resolve.Resolved>()
        val seen = HashSet<String>()
        var proof: String? = null
        var group: String? = null
        val labels = ArrayList<String>()
        for (r in results) if (r is EngineResult.Rows) {
            if (proof == null) proof = r.proof
            if (group == null) group = r.providerGroup
            r.rows.forEachIndexed { i, row ->
                if (seen.add(row.url)) { rows += row; r.serverLabels.getOrNull(i)?.let { labels += it } }
            }
        }
        val failed = results.filterIsInstance<EngineResult.Failed>()
        if (rows.isNotEmpty()) {
            return Joined(EngineResult.Rows(rows, proof, if (labels.size == rows.size) labels else emptyList(), group), failed.isNotEmpty())
        }
        val ran = results.filterNotNull()
        if (failed.isNotEmpty()) return Joined(failed.first(), false)
        // Wave 1 K11: every source not listed or dropped (empty rows), one at least dropped: no rows, no error.
        fun dropped(r: EngineResult) = r is EngineResult.Rows && r.droppedOnly
        // Review 2 F4: a wrong film marked not listed (lengthProof.wrongFilm) is still a wrong film here.
        fun miss(r: EngineResult) = r is EngineResult.WrongFilm || (r is EngineResult.NotListed && r.wrongFilm)
        if (ran.any(::dropped) && ran.all { dropped(it) || (it is EngineResult.NotListed && !miss(it)) }) return Joined(EngineResult.Rows(emptyList(), droppedOnly = true), false)
        ran.firstOrNull(::miss)?.let { return Joined(it, false) }
        return Joined(ran.filterIsInstance<EngineResult.NotListed>().firstOrNull { it.why != null } ?: EngineResult.NotListed(), false)
    }
}
