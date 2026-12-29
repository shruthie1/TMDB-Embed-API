package com.chitram.app.engine

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** The json-source engine version this app runs (Node: json-source.js ENGINE_VERSION). */
const val ENGINE_VERSION = 3

/** Time limits for one run: engine defaults, then source.budgetMs/stepTimeoutMs, then record limits. */
data class EngineLimits(val budgetMs: Long = 12_000, val stepTimeoutMs: Long = 10_000)

/** A served json-source record this app can run. */
data class EngineRecord(
    val id: String,
    val label: String,
    val resolveOn: String,
    /** Host entries (objects with `host`) from the record's hostRoutes. */
    val hostRoutes: List<JsonObject>,
    /** False only when the record says checks.runtime: false. */
    val checksRuntime: Boolean,
    val limits: EngineLimits,
    val source: JsonObject,
    /** Record `group` (engine 3 row providerGroup), when written. */
    val group: String? = null,
    /** Record `config` (served config fields: hosts.pairs.fromConfig reads it), when written. */
    val config: JsonObject? = null,
)

sealed class Checked {
    data class Ok(val record: EngineRecord) : Checked()
    /** The record needs a newer engine than this app has: skipped alone. */
    data class Newer(val id: String, val needs: Int) : Checked()
    data class Invalid(val id: String, val errors: List<String>) : Checked()
}

/**
 * Checks a served record with the rules of json-source.js checkSource /
 * assertRunnable (engine 1) and jsonSource2.js checkSourceV2 / checkRecordV2
 * (engine 2, docs/provider-engine-spec.md sections 1, 2, 3.3, 6). Every unknown key is
 * an error at its path. The app's own refusals on top: patterns must pass the strict
 * grammar (Kotlin regex has no time limit), `secrets` and `{secret.*}` are server only,
 * and a hook name the app does not implement makes the record invalid.
 */
object SourceSpec {
    /** The longest budget a record's limits may set (a 25 s compiled budget of app 1.2.112 fits). */
    const val BUDGET_MAX_MS = 30_000L
    /**
     * Every source key and the engine version that brought it. A key from a newer
     * engine than the record's is an error (`needs engine N`); a key not listed is unknown.
     */
    val SOURCE_KEYS: Map<String, Int> = linkedMapOf(
        "engine" to 1, "accepts" to 1, "base" to 1, "requestUrls" to 1, "requestHeaders" to 1, "extract" to 1,
        "pick" to 1, "output" to 1, "fields" to 1, "fileKind" to 1, "subtitles" to 1, "originalAudio" to 1,
        "playbackHeaders" to 1, "statuses" to 1, "expiry" to 1, "hooks" to 1, "budgetMs" to 1, "stepTimeoutMs" to 1,
        "requests" to 2, "secrets" to 2,
        // Private config fields ({private.<name>}): the app reads each value from a compiled constant (EngineSecrets).
        "privateFields" to 3,
    )
    /** Keys a later engine dropped: key -> last engine that has it. */
    val SOURCE_KEYS_UNTIL: Map<String, Int> = mapOf("budgetMs" to 1, "stepTimeoutMs" to 1)
    /** `fields` keys per output, with the engine that brought each. */
    val FIELD_KEYS: Map<String, Map<String, Int>> = mapOf(
        "files" to linkedMapOf("list" to 1, "url" to 1, "quality" to 1, "language" to 1, "codec" to 1, "kind" to 1, "mode" to 1,
            "each" to 2, "parent" to 2, "languageValue" to 2, "urlBase" to 2),
        "master" to linkedMapOf("url" to 1, "list" to 2, "language" to 2, "label" to 2, "urlBase" to 2, "languageValue" to 2,
            // Wave 2 W16, W24, W25.
            "codec" to 3, "kind" to 3, "alsoLink" to 3,
            // Wave 2 W1, W20, W23 (MasterKeys).
            "entries" to 3, "qualityRule" to 3, "mastersMax" to 3),
    )
    /** `subtitles` keys with the engine that brought each. */
    val SUBTITLE_KEYS: Map<String, Int> = linkedMapOf("list" to 1, "url" to 1, "language" to 1, "languageHint" to 1, "label" to 1,
        "idPrefix" to 1, "request" to 2, "urlBase" to 2,
        // Wave 2 W9, W27.
        "rootList" to 3, "filesOnly" to 3, "bareLabel" to 3, "fromMaster" to 3)
    /** Wave 2 subtitle flags: true or absent. */
    private val SUBTITLE_FLAGS = listOf("rootList", "filesOnly", "bareLabel", "fromMaster")
    private val ALSO_LINK_KEYS = listOf("url", "fallback", "codec", "subtitles", "label")
    /** Keys refused on the device whatever the engine: server-only data. */
    private val SERVER_ONLY = setOf("secrets")
    /** Hook points by engine (Node jsonSourceHooks.POINTS; engine 2 adds find). */
    val HOOK_POINTS = listOf("buildRequest", "decode", "extract", "pick", "label")
    val HOOK_POINTS_V2 = listOf("buildRequest", "find", "decode", "extract", "pick", "label")
    /** Hook names this app implements, by point. None yet (Node ships none either). Each passes [hookNameProblem]. */
    val HOOKS: Map<String, Set<String>> = HOOK_POINTS_V2.associateWith { emptySet() }

    /**
     * Capability names (spec, the general flow). A block lives inside source and needs
     * source.engine 3; at record top level it is refused (Node jsonSource2 CAPABILITY_TOP_REFUSED).
     * heal and languages are record fields today and keep that meaning at top level.
     */
    val CAPABILITY_BLOCKS = listOf("gate", "ids", "hosts", "session", "find", "decode", "pick", "pageProof", "sources",
        "media", "lengthProof", "languages", "verify", "finish", "late", "delegate", "heal", "throttle", "playback")
    val CAPABILITY_TOP_REFUSED = CAPABILITY_BLOCKS - setOf("heal", "languages")

    private val HOOK_NAME = Regex("^[A-Za-z][A-Za-z0-9.-]{0,39}$")
    private val HOST_END = Regex("\\.(com|net|org|io|to|xyz|cc|me|tv|in|co|app|site|live|living|pro|top|ws|biz|info|online|stream|cloud|lol|example)$", RegexOption.IGNORE_CASE)

    /**
     * Hook name rule (Node jsonSourceHooks.nameProblem): a name says what the hook does, never
     * which site uses it. null when valid, else the reason. [ids]: shipped and retired record ids.
     */
    fun hookNameProblem(name: String?, ids: Collection<String>): String? {
        if (name == null || !HOOK_NAME.matches(name)) return "a name is 1 to 40 of A-Z a-z 0-9 . - and starts with a letter"
        if (HOST_END.containsMatchIn(name)) return "a name says what the hook does, not a host"
        val flat = name.lowercase().replace(".", "").replace("-", "")
        val id = ids.map { it.lowercase() }.firstOrNull { it.length >= 4 && flat.contains(it) }
        return id?.let { "a name says what the hook does, not which server uses it (holds \"$it\")" }
    }
    val PLACEHOLDERS = Grammar.PLACEHOLDERS_V1

    private val STEP_NAME = Regex("^[a-z][a-zA-Z0-9]{0,19}$")
    /** Wave 1 K3 text (keys.md) for a request step's extract.from on engine 3. */
    private const val EXTRACT_FROM_V3 = "one of 'json', 'text', 'script', or { movie, tv } of 'json' | 'text'"
    /** Wave 1 K4: the tokens a fields path may hold on engine 3. */
    private val FIELD_TOKENS = listOf("season", "episode")
    private val STEP_KEYS = listOf("name", "method", "url", "headers", "body", "extract", "choose", "take")
    private val SUB_STEP_KEYS = listOf("method", "url", "headers", "body", "extract")
    private val PARENT_KEYS = listOf("language", "quality", "codec", "mode")
    private val PATH_TOKENS = listOf("season", "episode", "tmdb", "imdb")
    private val ID_TOKENS = listOf("{tmdb}", "{imdb}")
    private val CREDENTIAL_HEADER = Regex("^(cookie|set-cookie|authorization|proxy-authorization)$", RegexOption.IGNORE_CASE)
    internal val BAD_HEADER = Regex("^(cookie|set-cookie|authorization|proxy-authorization|host|content-length|transfer-encoding|connection|range|content-type)$", RegexOption.IGNORE_CASE)
    internal val SECRET_NAME = Regex("key|token|secret|passw|session|signature|auth|cookie|bearer|credential", RegexOption.IGNORE_CASE)
    private val SECRET_VALUE = Regex("(^(?![a-z]+://)[A-Za-z0-9+/=_-]{32,}$)|(eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,})|(^bearer\\s)", RegexOption.IGNORE_CASE)
    private val TOKEN = Regex("\\{([^{}]*)\\}")
    private val FORBIDDEN = setOf("__proto__", "prototype", "constructor")
    private val CONTROL = Regex("[\\u0000-\\u001f\\u007f]")

    /** Checks [entry] for an app whose engine is [appEngine]. */
    fun check(entry: JsonObject, appEngine: Int = ENGINE_VERSION): Checked {
        val id = (entry["id"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it.isNotBlank() }
            ?: return Checked.Invalid("?", listOf("id: required"))
        val source = entry["source"] as? JsonObject ?: return Checked.Invalid(id, listOf("source: must be an object"))
        val engine = wholeNumber(source["engine"])
        if (engine != null && engine > appEngine) return Checked.Newer(id, if (engine > Int.MAX_VALUE) Int.MAX_VALUE else engine.toInt())
        val errors = ArrayList<String>()
        val err: (String, String) -> Unit = { f, e -> errors.add("$f: $e") }
        // Catalogue parts (engine 3): their own whitelist (CatalogueParts.check).
        if (engine != null && engine >= 3 && CatalogueParts.runs(source)) CatalogueParts.check(source, err)
        // Hand-over parts (engine 3): their own whitelist (HandOverParts.check).
        else if (engine != null && engine >= 3 && HandOverParts.runs(source)) HandOverParts.check(source, err)
        // Phased parts (engine 3): a page session and phased asks, their own whitelist (PhasedParts.check).
        else if (engine != null && engine >= 3 && PhasedParts.runs(source)) PhasedParts.check(source, err)
        else if (engine != null && engine >= 2) { checkSourceV2(source, engine.toInt(), err); checkRecordV2(entry, source, err) }
        else checkSource(source, err)
        if (errors.isNotEmpty()) return Checked.Invalid(id, errors)
        val label = (entry["label"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it.isNotEmpty() } ?: id
        val resolveOn = (entry["resolveOn"] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: "server"
        val hostRoutes = (entry["hostRoutes"] as? JsonArray)?.filterIsInstance<JsonObject>().orEmpty()
        val group = (entry["group"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it.isNotBlank() }
        return Checked.Ok(EngineRecord(id, label, resolveOn, hostRoutes, !runtimeOff(entry), limits(entry, source), source, group, entry["config"] as? JsonObject))
    }

    private fun runtimeOff(entry: JsonObject) =
        ((entry["checks"] as? JsonObject)?.get("runtime") as? JsonPrimitive)?.let { !it.isString && it.content == "false" } == true

    /**
     * Defaults, then source fields (engine 1 only), then record limits; clamped (spec section 1). The budget may
     * reach [BUDGET_MAX_MS] (served client.engineLimits, 2026-12-29).
     */
    private fun limits(entry: JsonObject, source: JsonObject): EngineLimits {
        val lim = entry["limits"] as? JsonObject
        fun num(v: JsonElement?): Long? = (v as? JsonPrimitive)?.takeIf { !it.isString && it !is JsonNull }?.content?.toDoubleOrNull()
            ?.takeIf { it.isFinite() }?.toLong()
        val budget = num(lim?.get("budgetMs")) ?: num(source["budgetMs"]) ?: 12_000L
        val step = num(lim?.get("stepTimeoutMs")) ?: num(source["stepTimeoutMs"]) ?: 10_000L
        return EngineLimits(budget.coerceIn(1000, BUDGET_MAX_MS), step.coerceIn(500, 15_000))
    }

    // ---- small JSON helpers (JS semantics) ----------------------------------------------

    private fun bool(v: JsonElement?) = v is JsonPrimitive && !v.isString && (v.content == "true" || v.content == "false")
    private fun isFalse(v: JsonElement?) = bool(v) && (v as JsonPrimitive).content == "false"
    private fun str(v: JsonElement?): String? = (v as? JsonPrimitive)?.takeIf { it.isString }?.content
    private fun finite(v: JsonElement?) = v is JsonPrimitive && !v.isString && v !is JsonNull && v.content.toDoubleOrNull()?.isFinite() == true
    private fun number(v: JsonElement?) = v is JsonPrimitive && !v.isString && v !is JsonNull && !bool(v)

    /** JS Number.isInteger for a JSON value; the value, or null. */
    private fun wholeNumber(v: JsonElement?): Long? {
        if (v !is JsonPrimitive || v.isString || v is JsonNull) return null
        val d = v.content.toBigDecimalOrNull() ?: return null
        return try { d.toBigIntegerExact().let { if (it.bitLength() > 62) Long.MAX_VALUE else it.toLong() } } catch (_: ArithmeticException) { null }
    }

    /** JS truthiness of a JSON value. */
    private fun truthy(v: JsonElement?): Boolean = when (v) {
        null, JsonNull -> false
        is JsonPrimitive -> if (v.isString) v.content.isNotEmpty() else v.content != "false" && v.content.toDoubleOrNull() != 0.0
        else -> true
    }
    private fun jsString(v: JsonElement): String = if (v is JsonPrimitive) v.content else v.toString()

    /** schema.js looksSecret. */
    internal fun looksSecret(v: String): Boolean {
        if (SECRET_VALUE.containsMatchIn(v)) return true
        val q = v.indexOf('?')
        if (q < 0) return false
        return v.substring(q + 1).split('&').filter { it.isNotEmpty() }.any { part ->
            val k = formDecode(part.substringBefore('='))
            val x = formDecode(if (part.contains('=')) part.substringAfter('=') else "")
            (SECRET_NAME.containsMatchIn(k) && x.isNotEmpty() && !x.startsWith("{")) || SECRET_VALUE.containsMatchIn(x)
        }
    }
    private fun formDecode(s: String): String = try { java.net.URLDecoder.decode(s, "UTF-8") } catch (_: Exception) { s }

    private fun keysOnly(err: (String, String) -> Unit, field: String, v: JsonObject, allowed: Collection<String>) {
        for (k in v.keys) if (k !in allowed) err("$field.$k", "unknown field")
    }

    // ---- engine 1 ---------------------------------------------------------------------

    private fun checkSource(source: JsonObject, err: (String, String) -> Unit) {
        val engine = 1
        fun f(k: String) = "source.$k"
        fun path(field: String, v: JsonElement?, blank: Boolean = false) {
            val s = str(v)
            if (blank && s == "") return
            if (s != null && s.contains('{')) { err(field, "needs engine 2"); return }
            if (s == null || s in FORBIDDEN || !Grammar.pathValid(s)) err(field, "a dotted path of field names, like data.items")
        }
        fun pathSpec(field: String, v: JsonElement?, blank: Boolean = false) {
            if (v is JsonObject) {
                keysOnly(err, field, v, listOf("movie", "tv"))
                for ((k, x) in v) if (k == "movie" || k == "tv") path("$field.$k", x, blank)
            } else path(field, v, blank)
        }
        fun paths(field: String, v: JsonElement?) {
            if (v !is JsonArray || v.isEmpty() || v.size > 5) { err(field, "a list of 1 to 5 dotted paths"); return }
            v.forEachIndexed { i, p -> path("$field.$i", p) }
        }
        fun statusList(field: String, v: JsonElement?) {
            val ok = v is JsonArray && v.size <= 5 && v.all { n -> wholeNumber(n)?.let { it in 400..599 } == true }
            if (!ok) err(field, "up to 5 HTTP statuses 400 to 599")
        }
        fun template(field: String, v: JsonElement?) {
            val s = str(v)
            if (s.isNullOrEmpty()) { err(field, "template must be a non-empty string"); return }
            for (m in TOKEN.findAll(s)) if (m.groupValues[1] !in PLACEHOLDERS) { err(field, "unknown placeholder {${m.groupValues[1]}} in template $s"); return }
        }
        fun subKeys(field: String, v: JsonObject, table: Map<String, Int>) {
            for (k in v.keys) { val since = table[k]; if (since == null) err("$field.$k", "unknown field") else if (since > engine) err("$field.$k", "needs engine $since") }
        }

        for ((k, v) in source) {
            val field = f(k)
            if (k in SERVER_ONLY) { err(field, "server only (secrets)"); continue }
            val since = SOURCE_KEYS[k]
            if (since == null) { err(field, "unknown field"); continue }
            if (since > engine) { err(field, "needs engine $since"); continue }
            when (k) {
                "engine" -> { val n = wholeNumber(v); if (n == null || n < 1) err(field, "a whole number from 1") }
                "accepts" -> checkAccepts(field, v, err)
                "base" -> if (Grammar.httpsUrl(str(v)) == null) err(field, "https only")
                "requestUrls" -> {
                    val o = v as? JsonObject
                    if (o == null || (!truthy(o["movie"]) && !truthy(o["tv"]))) { err(field, "needs movie and/or tv templates"); continue }
                    for ((tk, tv) in o) if (tk != "movie" && tk != "tv") err("$field.$tk", "unknown field") else template("$field.$tk", tv)
                }
                // Decision D3: Cookie and Authorization are refused, as Node engine 1 (schema.js headers) does.
                "requestHeaders", "playbackHeaders" -> if (v !is JsonObject) err(field, "must be an object")
                    else for (hk in v.keys) if (CREDENTIAL_HEADER.matches(hk)) err("$field.$hk", "Cookie and Authorization headers are refused")
                "extract" -> {
                    if (v !is JsonObject) { err(field, "an object"); continue }
                    val from = str(v["from"])
                    if (from !in listOf("json", "next-rsc", "pattern")) err("$field.from", "one of 'json', 'next-rsc', 'pattern'")
                    keysOnly(err, field, v, when (from) { "next-rsc" -> listOf("from", "startKey"); "pattern" -> listOf("from", "pattern"); else -> listOf("from") })
                    if (from == "next-rsc") { if (!v.containsKey("startKey")) err("$field.startKey", "required") else pathSpec("$field.startKey", v["startKey"]) }
                    if (from == "pattern") {
                        val p = v["pattern"]
                        if (p == null) err("$field.pattern", "required")
                        else if (str(p)?.let(Grammar::patternValid) != true) err("$field.pattern", "outside the shared pattern grammar")
                    }
                }
                "pick" -> {
                    if (v !is JsonObject) { err(field, "an object"); continue }
                    keysOnly(err, field, v, listOf("item", "titleId", "episodes"))
                    if (v.containsKey("item")) pathSpec("$field.item", v["item"], blank = true)
                    if (v.containsKey("titleId")) pathSpec("$field.titleId", v["titleId"])
                    if (v.containsKey("episodes")) {
                        val e = v["episodes"] as? JsonObject
                        if (e == null) { err("$field.episodes", "an object"); continue }
                        keysOnly(err, "$field.episodes", e, listOf("seasons", "seasonNumber", "list", "episodeNumber", "ready"))
                        for (r in listOf("seasons", "seasonNumber", "list", "episodeNumber")) {
                            if (!e.containsKey(r)) err("$field.episodes.$r", "required") else path("$field.episodes.$r", e[r])
                        }
                        if (e.containsKey("ready")) path("$field.episodes.ready", e["ready"])
                    }
                }
                "output" -> if (str(v) !in listOf("files", "master")) err(field, "'files' or 'master'")
                "fields" -> {
                    if (v !is JsonObject) { err(field, "an object"); continue }
                    val out = if (str(source["output"]) == "master") "master" else "files"
                    val table = FIELD_KEYS.getValue(out)
                    subKeys(field, v, table)
                    for ((fk, fv) in v) if (table[fk] == 1) pathSpec("$field.$fk", fv)
                    if (!v.containsKey("url")) err("$field.url", "required")
                    if (out == "files" && !v.containsKey("list")) err("$field.list", "required")
                }
                "fileKind" -> if (str(v)?.let { Regex("^[a-z0-9]{1,10}$").matches(it) } != true) err(field, "a short word, like mp4")
                "subtitles" -> {
                    if (v !is JsonObject) { err(field, "an object"); continue }
                    subKeys(field, v, SUBTITLE_KEYS)
                    if (!v.containsKey("list")) err("$field.list", "required") else pathSpec("$field.list", v["list"])
                    for (pk in listOf("url", "language", "languageHint", "label")) if (v.containsKey(pk)) paths("$field.$pk", v[pk])
                    idPrefix(field, v, err)
                }
                "originalAudio" -> originalAudio(field, v, err)
                "statuses" -> {
                    if (v !is JsonObject) { err(field, "an object"); continue }
                    keysOnly(err, field, v, listOf("notListed", "throttled", "expired"))
                    for ((sk, sv) in v) if (sk in listOf("notListed", "throttled", "expired")) statusList("$field.$sk", sv)
                }
                "expiry" -> expiry(field, v, err)
                "hooks" -> hooks(field, v, HOOK_POINTS, err)
                "budgetMs", "stepTimeoutMs" -> if (!finite(v)) err(field, "a number")
            }
        }
        for (k in listOf("engine", "accepts", "base", "requestUrls", "output", "fields")) if (!source.containsKey(k)) err(f(k), "required")
        val accepts = source["accepts"] as? JsonObject
        val urls = source["requestUrls"] as? JsonObject
        if (accepts != null && urls != null) {
            for (t in listOf("movie", "tv")) if (truthy(accepts[t]) && !truthy(urls[t])) err("${f("requestUrls")}.$t", "required: accepts.$t is true")
            if (str(accepts["id"]) == "tmdb" && urls.values.any { jsString(it).contains("{imdb}") }) err(f("requestUrls"), "{imdb} needs accepts.id imdb")
        }
    }

    // ---- shared by both engines ------------------------------------------------------

    private fun checkAccepts(field: String, v: JsonElement?, err: (String, String) -> Unit) {
        if (v !is JsonObject) { err(field, "an object { movie, tv, id }"); return }
        keysOnly(err, field, v, listOf("movie", "tv", "id"))
        for (b in listOf("movie", "tv")) if (!bool(v[b])) err("$field.$b", "true or false")
        if (str(v["id"]) !in listOf("tmdb", "imdb")) err("$field.id", "'tmdb' or 'imdb'")
        if (isFalse(v["movie"]) && isFalse(v["tv"])) err(field, "accepts no title")
    }
    private fun idPrefix(field: String, v: JsonObject, err: (String, String) -> Unit) {
        if (v.containsKey("idPrefix") && str(v["idPrefix"])?.let { Regex("^[a-z0-9-]{1,20}$").matches(it) } != true) err("$field.idPrefix", "up to 20 of a-z 0-9 -")
    }
    private fun originalAudio(field: String, v: JsonElement?, err: (String, String) -> Unit) {
        val ok = v is JsonArray && v.size <= 5 && v.all { x -> str(x)?.let { Regex("^[A-Za-z0-9 _-]{1,30}$").matches(it) } == true }
        if (!ok) err(field, "up to 5 short words")
    }
    private fun expiry(field: String, v: JsonElement?, err: (String, String) -> Unit) {
        if (v !is JsonObject) { err(field, "an object { param, addSec }"); return }
        keysOnly(err, field, v, listOf("param", "addSec"))
        if (str(v["param"])?.let { Regex("^[A-Za-z0-9_]{1,20}$").matches(it) } != true) err("$field.param", "a query field name")
        if (v.containsKey("addSec") && wholeNumber(v["addSec"])?.let { it in 0..86400 } != true) err("$field.addSec", "whole seconds 0 to 86400")
    }
    private fun hooks(field: String, v: JsonElement?, points: List<String>, err: (String, String) -> Unit) {
        if (v !is JsonObject) { err(field, "an object { point: name }"); return }
        for ((hk, hv) in v) {
            if (hk !in points) err("$field.$hk", "unknown hook point; points: ${points.joinToString(", ")}")
            else if (str(hv)?.let { it in HOOKS.getValue(hk) } != true) err("$field.$hk", "unknown hook; this app has: ${HOOKS.getValue(hk).joinToString(", ").ifEmpty { "none" }}")
        }
    }

    // ---- engine 2 (jsonSource2.js checkSourceV2) -------------------------------------

    private fun checkSourceV2(source: JsonObject, engine: Int, err: (String, String) -> Unit) {
        fun f(k: String) = "source.$k"
        fun pathOk(v: JsonElement?, blankOk: Boolean = false, tokens: List<String>? = null): Boolean {
            val s = str(v) ?: return false
            if (blankOk && s == "") return true
            var p = s
            if (tokens != null && s.contains('{')) {
                for (m in TOKEN.findAll(s)) if (m.groupValues[1] !in tokens) return false
                p = TOKEN.replace(s, "x")
            }
            return Grammar.pathValid(p)
        }
        fun path(field: String, v: JsonElement?, blankOk: Boolean = false, tokens: List<String>? = null) {
            if (!pathOk(v, blankOk, tokens)) err(field, if (tokens != null) "a dotted path of field names; {season} {episode} {tmdb} {imdb} may sit inside a name" else "a dotted path of field names, like data.items")
        }
        fun pathSpec(field: String, v: JsonElement?, blankOk: Boolean = false, tokens: List<String>? = null) {
            if (v is JsonObject) {
                keysOnly(err, field, v, listOf("movie", "tv"))
                for ((k, x) in v) if (k == "movie" || k == "tv") path("$field.$k", x, blankOk, tokens)
            } else path(field, v, blankOk, tokens)
        }
        fun paths(field: String, v: JsonElement?) {
            if (v !is JsonArray || v.isEmpty() || v.size > 5) { err(field, "a list of 1 to 5 dotted paths"); return }
            v.forEachIndexed { i, p -> path("$field.$i", p) }
        }
        // Wave 1 K4: an engine 3 fields path may hold {season} and {episode} (the episode key); no other token.
        fun fieldPath(field: String, v: JsonElement?) {
            val s = str(v)
            if (s != null && (s.contains('{') || s.contains('}'))) {
                val names = TOKEN.findAll(s).map { it.groupValues[1] }.toList()
                val rest = TOKEN.replace(s, "x")
                if (names.any { it !in FIELD_TOKENS } || rest.contains('{') || rest.contains('}')) { err(field, "only {season} and {episode} here"); return }
                if (!Grammar.pathValid(rest)) err(field, "a dotted path of field names, like data.items")
                return
            }
            path(field, v)
        }
        fun fieldPathSpec(field: String, v: JsonElement?) {
            if (v is JsonObject) {
                keysOnly(err, field, v, listOf("movie", "tv"))
                for ((k, x) in v) if (k == "movie" || k == "tv") fieldPath("$field.$k", x)
            } else fieldPath(field, v)
        }
        // Secrets never run on the device as text: a {secret.*} is refused here whatever source.secrets says
        // (a public secret is read by a decode hook only). Engine 3 request templates may use {heal.<field>}
        // (heal.fields), and headers and body fields {private.<name>} (source.privateFields).
        val healExtra = if (engine >= 3) EngineSecrets.healNames(source).map { "heal.$it" } else emptyList()
        val privateExtra = if (engine >= 3) EngineSecrets.privateNames(source).map { "private.$it" } else emptyList()
        fun tpl(field: String, v: JsonElement?, builtins: List<String> = Grammar.BUILTINS_V2, values: List<String> = emptyList(), url: Boolean = false) {
            var s = str(v)
            if (s.isNullOrEmpty() || s.length > 300 || CONTROL.containsMatchIn(s)) { err(field, "must be text up to 300 characters"); return }
            // Step parts (Node jsonSource2 P0b): {v.<name>?} is query text a part gives, in a request address only.
            if (engine >= 3 && s.contains("?}")) {
                val q = Regex("\\{v\\.([^{}?]*)\\?\\}")
                if (q.findAll(s).any { m -> !url || m.groupValues[1] !in StepParts.queryValues(source) || m.groupValues[1] !in values }) {
                    err(field, "{v.<name>?}: only query text a step part gives, in a request address"); return
                }
                s = q.replace(s, "")
                if (s.contains("?}")) { err(field, "unknown placeholder"); return }
                if (s.isEmpty()) return
            }
            val names = if (builtins === Grammar.BUILTINS_V2) builtins + healExtra + (if (url) emptyList() else privateExtra) else builtins
            try { Grammar.scanTemplate(s, names, values, emptyList()) } catch (e: IllegalArgumentException) {
                err(field, if (TOKEN.findAll(s).any { it.groupValues[1].startsWith("secret.") }) "secrets are server only: {secret.*} is not run on the device" else e.message ?: "bad template")
                return
            }
            if (!url) return
            // Fix brief C1: a {v.*} that starts the address is filled raw (Grammar.fillTemplate), so a
            // site may hand out the next address; the run-time guard in read() still checks every hop.
            if (s.startsWith("{base}") || Regex("^\\{v\\.[^{}]+\\}").containsMatchIn(s)) return
            if (!s.startsWith("https://")) { err(field, "must start with {base}, {v.<name>} or https://"); return }
            val sample = Grammar.fillTemplate(s, "url") { n -> when { n.startsWith("v.") -> "v"; n == "title" -> "t"; n == "year" -> "2000"; n == "imdb" -> "tt1"; else -> "1" } }
            if (Grammar.httpsUrl(sample) == null) err(field, "https only")
        }
        fun urlSpec(field: String, v: JsonElement?, values: List<String>) {
            if (v is JsonPrimitive && v.isString) { tpl(field, v, values = values, url = true); return }
            if (v !is JsonObject || (!truthy(v["movie"]) && !truthy(v["tv"]))) { err(field, "a template, or { movie, tv } templates"); return }
            for ((k, x) in v) if (k != "movie" && k != "tv") err("$field.$k", "unknown field") else tpl("$field.$k", x, values = values, url = true)
        }
        fun headerSet(field: String, v: JsonElement?, builtins: List<String> = Grammar.BUILTINS_V2, values: List<String> = emptyList(), headersMax: Int = StepParts.HEADERS_MAX) {
            if (v !is JsonObject) { err(field, "must be an object of header names and values"); return }
            if (v.size > headersMax) { err(field, "at most $headersMax headers"); return }
            for ((k, x) in v) {
                val hf = "$field.$k"
                if (!Regex("^[A-Za-z0-9-]{1,40}$").matches(k)) { err(hf, "bad header name"); continue }
                if (BAD_HEADER.matches(k)) { err(hf, "this header is set by the engine or refused (Cookie, Authorization, Host, Content-Length, Content-Type, Transfer-Encoding, Connection, Range)"); continue }
                val s = str(x)
                if (s == null || s.length > 300 || Regex("[\\r\\n\\u2028\\u2029\\u0000-\\u001f\\u007f]").containsMatchIn(s)) { err(hf, "value must be one line up to 300 characters"); continue }
                val viaSecret = s.contains("{secret.") || s.contains("{private.")
                if (!viaSecret && (SECRET_NAME.containsMatchIn(k) || looksSecret(s))) { err(hf, "looks like a secret: name it in source.secrets and use {secret.<name>}"); continue }
                if (s.contains('{') || s.contains('}')) tpl(hf, x, builtins, values)
            }
        }
        fun extractSpec(field: String, v: JsonElement?, script: Boolean = false) {
            if (v !is JsonObject) { err(field, "an object"); return }
            val from = str(v["from"])
            // Wave 1 K16 (review fault 4): a step's unreadable JSON answer may read as "not listed".
            if (script && v.containsKey("unreadable")) {
                val fo = v["from"]
                val json = from == "json" || (fo as? JsonObject)?.values?.any { str(it) == "json" } == true
                // Wave 2 C5: 'dropped' reads an unreadable answer as a parse drop (Node stepAt).
                if (str(v["unreadable"]) !in listOf("notListed", "dropped") || !json) err("$field.unreadable", "'notListed' or 'dropped', only with from 'json' or { movie, tv } with a 'json'")
            }
            val also = if (script) listOf("unreadable") else emptyList()
            // Engine 3 (SPEC 2.7): a request step may read values a page script sets.
            if (script && from == "script") { Capabilities.checkScript(field, v, err); return }
            // Wave 1 K3: a request step may read its answer as text, per title type or for both.
            if (script && (from == "text" || v["from"] is JsonObject)) {
                val fo = v["from"] as? JsonObject
                if (fo != null && (fo.isEmpty() || fo.any { (k, x) -> k !in listOf("movie", "tv") || str(x) !in listOf("json", "text") }))
                    err("$field.from", EXTRACT_FROM_V3)
                keysOnly(err, field, v, listOf("from") + also)
                return
            }
            if (from !in listOf("json", "next-rsc", "pattern")) err("$field.from", if (script) EXTRACT_FROM_V3 else "one of 'json', 'next-rsc', 'pattern'")
            keysOnly(err, field, v, when (from) { "next-rsc" -> listOf("from", "startKey"); "pattern" -> listOf("from", "pattern"); else -> listOf("from") } + also)
            if (from == "next-rsc") { if (!v.containsKey("startKey")) err("$field.startKey", "required") else pathSpec("$field.startKey", v["startKey"]) }
            if (from == "pattern") {
                val p = v["pattern"]
                if (p == null) err("$field.pattern", "required")
                else if (str(p)?.let(Grammar::patternValid) != true) err("$field.pattern", "outside the shared pattern grammar")
            }
        }
        fun bodySpec(field: String, v: JsonElement?, values: List<String>) {
            if (v !is JsonObject) { err(field, "an object { type, fields }"); return }
            keysOnly(err, field, v, listOf("type", "fields"))
            if (str(v["type"]) !in listOf("json", "form")) err("$field.type", "'json' or 'form'")
            val fields = v["fields"] as? JsonObject
            if (fields == null || fields.isEmpty() || fields.size > 20) { err("$field.fields", "an object of 1 to 20 fields"); return }
            for ((k, x) in fields) {
                val bf = "$field.fields.$k"
                if (!Regex("^[A-Za-z0-9_.\\[\\]-]{1,40}$").matches(k) || k in FORBIDDEN) { err(bf, "a field name: letters, digits, _ . - [ ]"); continue }
                if (bool(x)) continue
                if (number(x)) { if (!finite(x)) err(bf, "a finite number"); continue }
                tpl(bf, x, values = values)
            }
        }
        fun valueName(field: String, n: String) { if (!STEP_NAME.matches(n)) err(field, "a value name: a letter, then up to 19 letters or digits") }
        fun stepCore(sf: String, s: JsonObject, values: List<String>, script: Boolean = false) {
            val method = if (s.containsKey("method")) str(s["method"]) else "GET"
            if (method !in listOf("GET", "POST")) err("$sf.method", "'GET' or 'POST'")
            if (!s.containsKey("url")) err("$sf.url", "required") else urlSpec("$sf.url", s["url"], values)
            if (s.containsKey("headers")) headerSet("$sf.headers", s["headers"], values = values, headersMax = if (engine >= 3) StepParts.requestHeadersMax(source) else StepParts.HEADERS_MAX)
            if (method == "POST" && !s.containsKey("body")) err("$sf.body", "required for POST")
            if (method != "POST" && s.containsKey("body")) err("$sf.body", "only with POST")
            if (s.containsKey("body")) bodySpec("$sf.body", s["body"], values)
            if (s.containsKey("extract")) extractSpec("$sf.extract", s["extract"], script)
        }

        val taken = ArrayList<String>()
        // Step parts: values given before step 0 (query text, the host's front).
        if (engine >= 3) taken.addAll(StepParts.valuesBefore(source))
        val hasRequests = source.containsKey("requests")
        // Engine 3 sources.askEach: {v.<as>} exists from its fromStep on (SPEC 2.11).
        val askEach = if (engine >= 3) Capabilities.askEachOf(source) else null
        for ((k, v) in source) {
            val field = f(k)
            // Engine 3 public-secret rule (EngineSecrets): a secret read from a served config field runs here.
            if (k in SERVER_ONLY && engine >= 3) { EngineSecrets.checkSecrets(source, err); continue }
            if (k in SERVER_ONLY) { err(field, "server only (secrets)"); continue }
            if (k == "privateFields" && engine >= 3) { EngineSecrets.checkPrivate(source, err); continue }
            val until = SOURCE_KEYS_UNTIL[k]
            if (until != null && engine > until) { err(field, "not with engine $engine: set limits.$k (clamped)"); continue }
            // Engine 3: built blocks are checked by Capabilities.check (below); any other block is an
            // unknown field (fault 8). pick keeps its engine 2 meaning and gains answerOk.
            if (engine >= 3 && (k in Capabilities.BUILT || k in StepParts.SOURCE_KEYS)) continue
            val since = SOURCE_KEYS[k]
            if (since == null) { err(field, "unknown field"); continue }
            if (since > engine) { err(field, "needs engine $since"); continue }
            when (k) {
                "engine" -> { val n = wholeNumber(v); if (n == null || n < 1) err(field, "a whole number from 1") }
                "accepts" -> checkAccepts(field, v, err)
                "base" -> if (Grammar.httpsUrl(str(v)) == null) err(field, "https only")
                "requestUrls" -> if (hasRequests) err(field, "not together with requests") else urlSpec(field, v, emptyList())
                "requestHeaders" -> if (hasRequests) err(field, "not together with requests: each step has headers") else headerSet(field, v)
                "requests" -> {
                    if (v !is JsonArray || v.isEmpty() || v.size > 3) { err(field, "a list of 1 to 3 steps"); continue }
                    val seen = HashSet<String>()
                    v.forEachIndexed { i, se ->
                        val sf = "$field.$i"
                        val s = se as? JsonObject
                        if (s == null) { err(sf, "a step object"); return@forEachIndexed }
                        keysOnly(err, sf, s, STEP_KEYS)
                        val name = str(s["name"])
                        if (name == null || !STEP_NAME.matches(name)) err("$sf.name", "a step name: a letter, then up to 19 letters or digits")
                        else if (!seen.add(name)) err("$sf.name", "used twice")
                        if (askEach != null && name == askEach.second && askEach.first !in taken) taken.add(askEach.first)
                        val values = taken.toList()
                        stepCore(sf, s, values, script = engine >= 3)
                        if (s.containsKey("choose")) {
                            val ch = s["choose"] as? JsonObject
                            if (ch == null) err("$sf.choose", "an object { list, where }")
                            else {
                                keysOnly(err, "$sf.choose", ch, listOf("list", "where"))
                                if (!ch.containsKey("list")) err("$sf.choose.list", "required") else path("$sf.choose.list", ch["list"], blankOk = true)
                                val where = ch["where"] as? JsonArray
                                if (where == null || where.isEmpty() || where.size > 3) err("$sf.choose.where", "a list of 1 to 3 conditions")
                                else where.forEachIndexed { j, we ->
                                    val wf = "$sf.choose.where.$j"
                                    val w = we as? JsonObject
                                    if (w == null) { err(wf, "an object { path, equals }"); return@forEachIndexed }
                                    keysOnly(err, wf, w, listOf("path", "equals"))
                                    if (!w.containsKey("path")) err("$wf.path", "required") else path("$wf.path", w["path"], blankOk = true)
                                    if (!w.containsKey("equals")) err("$wf.equals", "required") else tpl("$wf.equals", w["equals"], values = values)
                                }
                            }
                        }
                        if (s.containsKey("take")) {
                            val take = s["take"] as? JsonObject
                            if (take == null || take.isEmpty() || take.size > 5) err("$sf.take", "an object of 1 to 5 { valueName: path }")
                            else for ((n, p) in take) {
                                valueName("$sf.take.$n", n)
                                if (n in taken) err("$sf.take.$n", "value name used twice")
                                path("$sf.take.$n", p, blankOk = true)
                                taken.add(n)
                            }
                        }
                        if (i < v.size - 1 && !s.containsKey("choose") && !s.containsKey("take")) err(sf, "a step before the last needs choose or take")
                    }
                }
                "extract" -> if (hasRequests) err(field, "not together with requests: each step has extract") else extractSpec(field, v)
                "pick" -> {
                    if (v !is JsonObject) { err(field, "an object"); continue }
                    if (engine >= 3) {
                        // Engine 3 key answerOk is checked by Capabilities.check; pick.on is unknown (lead decision L1).
                        for (pk in v.keys) when {
                            pk in listOf("item", "titleId", "episodes") || pk in Capabilities.PICK_KEYS_V3 || pk in StepParts.PICK_KEYS -> {}
                            else -> err("$field.$pk", "unknown field")
                        }
                    } else keysOnly(err, field, v, listOf("item", "titleId", "episodes"))
                    if (v.containsKey("item")) pathSpec("$field.item", v["item"], blankOk = true, tokens = PATH_TOKENS)
                    if (v.containsKey("titleId")) pathSpec("$field.titleId", v["titleId"])
                    if (v.containsKey("episodes")) {
                        val e = v["episodes"] as? JsonObject
                        if (e == null) { err("$field.episodes", "an object"); continue }
                        keysOnly(err, "$field.episodes", e, listOf("seasons", "seasonNumber", "list", "episodeNumber", "ready"))
                        for (r in listOf("seasons", "seasonNumber", "list", "episodeNumber")) {
                            if (!e.containsKey(r)) err("$field.episodes.$r", "required") else path("$field.episodes.$r", e[r], tokens = PATH_TOKENS)
                        }
                        if (e.containsKey("ready")) path("$field.episodes.ready", e["ready"])
                    }
                }
                "output" -> if (str(v) !in listOf("files", "master")) err(field, "'files' or 'master'")
                "fields" -> {
                    if (v !is JsonObject) { err(field, "an object"); continue }
                    val out = if (str(source["output"]) == "master") "master" else "files"
                    val allowed = FIELD_KEYS.getValue(out).filterValues { it <= engine }.keys
                    // Engine 3 fields.thumbs (SPEC 2.12): checked on its own, with its own error.
                    if (engine >= 3 && v.containsKey("thumbs")) Capabilities.checkThumbs(v["thumbs"], out == "master", v.containsKey("list"), err)
                    keysOnly(err, field, v, if (engine >= 3) allowed + "thumbs" + StepParts.FIELD_KEYS else allowed)
                    for ((fk, fv) in v) {
                        if (fk !in allowed) continue
                        when (fk) {
                            "languageValue" -> if (str(fv)?.let { Grammar.knownLanguage(it) } == null) err("$field.$fk", "a known language name or code, like Telugu or te")
                            // Wave 2 W25: master url may be 1 to 3 paths, the first non-blank wins.
                            "url" -> if (engine >= 3 && out == "master" && fv is JsonArray) {
                                if (fv.size !in 1..3) err("$field.url", "a dotted path or a list of 1 to 3")
                                else fv.forEachIndexed { i, x -> fieldPath("$field.url.$i", x) }
                            } else if (engine >= 3) fieldPathSpec("$field.$fk", fv) else pathSpec("$field.$fk", fv)
                            // Wave 2 W24.
                            "alsoLink" -> {
                                val a = fv as? JsonObject
                                if (a == null) { err("$field.alsoLink", "an object { url, fallback, codec, subtitles, label }"); continue }
                                keysOnly(err, "$field.alsoLink", a, ALSO_LINK_KEYS)
                                if (!a.containsKey("url")) err("$field.alsoLink.url", "required")
                                for (ak in listOf("url", "fallback", "codec", "subtitles")) if (a.containsKey(ak)) path("$field.alsoLink.$ak", a[ak])
                                if (a.containsKey("label") && str(a["label"])?.let { it.isNotBlank() && it.length <= 20 } != true) err("$field.alsoLink.label", "text of 1 to 20 characters")
                                if (!v.containsKey("list")) err("$field.alsoLink", "only with output master and fields.list")
                            }
                            // Wave 2 W1, W20, W23: values checked by MasterKeys.check.
                            "entries", "qualityRule", "mastersMax" -> {}
                            "urlBase" -> if (str(fv) != "answer") tpl("$field.$fk", fv, values = taken, url = true)
                            "parent" -> {
                                val po = fv as? JsonObject
                                if (po == null || po.isEmpty()) { err("$field.parent", "an object of { language, quality, codec, mode } paths"); continue }
                                keysOnly(err, "$field.parent", po, PARENT_KEYS)
                                for ((pk, pv) in po) if (pk in PARENT_KEYS) pathSpec("$field.parent.$pk", pv)
                            }
                            else -> if (engine >= 3) fieldPathSpec("$field.$fk", fv) else pathSpec("$field.$fk", fv)
                        }
                    }
                    if (!v.containsKey("url")) err("$field.url", "required")
                    if (out == "files" && !v.containsKey("list")) err("$field.list", "required")
                    if (out == "files" && v.containsKey("parent") && !v.containsKey("each")) err("$field.parent", "only with each")
                    if (out == "master" && v.containsKey("label") && !v.containsKey("list") && !v.containsKey("entries")) err("$field.label", "only with list")
                }
                "fileKind" -> if (str(v)?.let { Regex("^[a-z0-9]{1,10}$").matches(it) } != true) err(field, "a short word, like mp4")
                "subtitles" -> {
                    if (v !is JsonObject) { err(field, "an object"); continue }
                    keysOnly(err, field, v, SUBTITLE_KEYS.filterValues { it <= engine }.keys + if (engine >= 3) StepParts.SUBTITLE_KEYS else emptySet())
                    for (fk in SUBTITLE_FLAGS) if (v.containsKey(fk) && v[fk] != JsonPrimitive(true)) err("$field.$fk", "true or absent")
                    val rootList = v["rootList"] == JsonPrimitive(true)
                    if (rootList && v.containsKey("list")) err("$field.rootList", "not with list")
                    else if (!rootList && !v.containsKey("list")) err("$field.list", "required") else if (v.containsKey("list")) pathSpec("$field.list", v["list"])
                    for (pk in listOf("url", "language", "languageHint", "label")) if (v.containsKey(pk)) paths("$field.$pk", v[pk])
                    idPrefix(field, v, err)
                    if (v.containsKey("urlBase") && str(v["urlBase"]) != "answer") tpl("$field.urlBase", v["urlBase"], values = taken, url = true)
                    if (v.containsKey("request")) {
                        val rf = "$field.request"
                        val r = v["request"] as? JsonObject
                        if (r == null) { err(rf, "a step object"); continue }
                        keysOnly(err, rf, r, SUB_STEP_KEYS)
                        stepCore(rf, r, taken.toList())
                    }
                }
                "originalAudio" -> originalAudio(field, v, err)
                "playbackHeaders" -> headerSet(field, v, builtins = Grammar.PLAYBACK_BUILTINS)
                "statuses" -> {
                    if (v !is JsonObject) { err(field, "an object"); continue }
                    keysOnly(err, field, v, listOf("notListed", "throttled", "expired"))
                    fun list(sk: String, ok: (Long) -> Boolean, words: String) {
                        val sv = v[sk]
                        val good = sv is JsonArray && sv.size <= 5 && sv.all { n -> wholeNumber(n)?.let(ok) == true }
                        if (!good) err("$field.$sk", words)
                    }
                    if (v.containsKey("notListed")) list("notListed", { it == 404L || it == 410L }, "only 404 and 410: other statuses are failures the breaker must see")
                    if (v.containsKey("throttled")) list("throttled", { it == 429L || it == 503L }, "only 429 and 503")
                    if (v.containsKey("expired")) {
                        list("expired", { it in 400..499 }, "statuses 400 to 499")
                        fun nums(sk: String, dflt: Long) = (v[sk] as? JsonArray)?.mapNotNull { wholeNumber(it) } ?: if (v.containsKey(sk)) emptyList() else listOf(dflt)
                        val others = nums("notListed", 404) + nums("throttled", 429)
                        if ((v["expired"] as? JsonArray)?.any { wholeNumber(it) in others } == true) err("$field.expired", "must not repeat a notListed or throttled status")
                    }
                }
                "expiry" -> expiry(field, v, err)
                "hooks" -> hooks(field, v, HOOK_POINTS_V2, err)
            }
        }
        val findHook = (source["hooks"] as? JsonObject)?.containsKey("find") == true
        for (k in listOf("engine", "accepts", "base", "output", "fields")) if (!source.containsKey(k)) err(f(k), "required")
        if (!findHook && !hasRequests && !source.containsKey("requestUrls")) err(f("requests"), "required: requests or requestUrls")
        val accepts = source["accepts"] as? JsonObject
        if (accepts != null) {
            val urls: List<Pair<String, JsonElement?>> = when {
                source["requests"] is JsonArray -> (source["requests"] as JsonArray).mapIndexed { i, s -> "${f("requests")}.$i.url" to (s as? JsonObject)?.get("url") }
                source.containsKey("requestUrls") -> listOf(f("requestUrls") to source["requestUrls"])
                else -> emptyList()
            }
            for (t in listOf("movie", "tv")) {
                if (!truthy(accepts[t])) continue
                for ((where, u) in urls) if (u is JsonObject && !truthy(u[t])) err("$where.$t", "required: accepts.$t is true")
            }
            val onPage = engine >= 3 && (Capabilities.idOnPageProves(source) || Capabilities.idInAddressProves(source))
            if (truthy(accepts["tv"]) && !titleIdFor(source, "tv") && !chooseProves(source) && !onPage) err(f("pick.titleId"), "a series needs proof: pick.titleId, or a choose.where comparing with {tmdb} or {imdb}")
        }
        if (engine >= 3) {
            Capabilities.check(source, err)
            // Wave 2 master keys (stated 'hint', trackName 'raw' and subtitles.rootList now run on the device: MasterKeys).
            MasterKeys.check(source, err)
            // Wave 1 K6: each source's header set is checked as source.playbackHeaders.
            val ph = ((source["sources"] as? JsonObject)?.get("askEach") as? JsonObject)?.get("playbackHeaders") as? JsonObject
            ph?.forEach { (w, h) -> headerSet("source.sources.askEach.playbackHeaders.$w", h, builtins = Grammar.PLAYBACK_BUILTINS) }
        }
    }

    /** Record-level engine 2 rules (jsonSource2.js checkRecordV2): film proof with checks.runtime off. */
    private fun checkRecordV2(entry: JsonObject, source: JsonObject, err: (String, String) -> Unit) {
        for (k in CAPABILITY_TOP_REFUSED) if (entry.containsKey(k)) err(k, "a capability block lives inside source and needs source.engine 3")
        val accepts = source["accepts"] as? JsonObject ?: return
        val onPage = (wholeNumber(source["engine"]) ?: 1) >= 3 && (Capabilities.idOnPageProves(source) || Capabilities.idInAddressProves(source))
        if (truthy(accepts["movie"]) && runtimeOff(entry) && !titleIdFor(source, "movie") && !chooseProves(source) && !onPage) {
            err("source.pick.titleId", "a film needs proof: pick.titleId, a choose.where comparing with {tmdb} or {imdb}, or checks.runtime on")
        }
    }

    /** Spec 6: a choose.where comparing with {tmdb} or {imdb}. */
    private fun chooseProves(source: JsonObject): Boolean = (source["requests"] as? JsonArray)?.any { s ->
        (((s as? JsonObject)?.get("choose") as? JsonObject)?.get("where") as? JsonArray)?.any { w ->
            str((w as? JsonObject)?.get("equals"))?.let { e -> ID_TOKENS.any { e.contains(it) } } == true
        } == true
    } == true

    private fun titleIdFor(source: JsonObject, type: String): Boolean {
        val t = (source["pick"] as? JsonObject)?.get("titleId")
        return truthy(if (t is JsonObject) t[type] else t)
    }
}
