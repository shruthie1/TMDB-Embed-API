package com.chitram.app.engine

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject

/**
 * Values a record reads that are not in its source (Node jsonSourceParts.secretValue,
 * jsonSourceSearch.healedField, lib/providers/privateConfig.js).
 *
 * Public-secret rule: a `source.secrets` entry `{ from: "healField", field, index?, env?, bytes? }`
 * reads a config field the server already serves in /resolve-config, so the device may run it.
 * A REF string (server env only) stays server only, and so does a field named in privateFields.
 *
 * Private fields (`source.privateFields`, `{private.<name>}`): the value is never served. The
 * device reads it from a constant already compiled in the app, through [PrivateValues]. A record
 * whose private field this app holds no value for is skipped. Values are never logged.
 */
object EngineSecrets {
    private val CONFIG_FIELD = Regex("^[a-zA-Z][a-zA-Z0-9]{0,39}$")
    private val PRIVATE_NAME = Regex("^[a-z][a-zA-Z0-9]{0,19}$")
    private val REF = Regex("^[A-Z][A-Z0-9_]{2,39}$")
    private val ORIGIN = Regex("^https://[^/?#\\s]+/*$", RegexOption.IGNORE_CASE)
    /** Node jsonSourceParts SECRET_MIN: a shorter value is not used. */
    private const val SECRET_MIN = 8
    const val SECRETS_MAX = 8

    /** A compiled value for a private field. */
    fun interface PrivateValues { fun valueOf(recordId: String, field: String): String? }

    /** Where private values come from: the app's compiled constants (resolve.PrivateConstants). Tests replace it. */
    @Volatile var privateValues: PrivateValues = PrivateValues { id, field -> com.chitram.app.resolve.PrivateConstants.valueOf(id, field) }

    private fun str(v: JsonElement?): String? = (v as? JsonPrimitive)?.takeIf { it.isString }?.content
    private fun whole(v: JsonElement?): Long? = (v as? JsonPrimitive)?.takeIf { !it.isString && it !is JsonNull }?.content
        ?.toBigDecimalOrNull()?.let { runCatching { it.toBigIntegerExact().toLong() }.getOrNull() }

    /** The private field names of a source (source.privateFields), [] when none. */
    fun privateNames(source: JsonObject): List<String> =
        (source["privateFields"] as? JsonArray).orEmpty().mapNotNull { str(it)?.takeIf { n -> PRIVATE_NAME.matches(n) } }

    /** The `heal.fields` names of a source ({heal.<name>}). */
    fun healNames(source: JsonObject): List<String> = ((source["heal"] as? JsonObject)?.get("fields") as? JsonObject)?.keys?.toList().orEmpty()

    /** True when every secret reads a served config field (engine 3, object form, not private). */
    fun allPublic(source: JsonObject): Boolean {
        val s = source["secrets"] as? JsonObject ?: return true
        val privates = privateNames(source)
        return s.values.all { e -> e is JsonObject && str(e["from"]) == "healField" && str(e["field"])?.let { it !in privates } == true }
    }

    /** Checks source.secrets for the device (Node jsonSource2 secretFromCheck, plus the public rule). */
    fun checkSecrets(source: JsonObject, err: (String, String) -> Unit) {
        val f = "source.secrets"
        val s = source["secrets"] as? JsonObject
        if (s == null || s.isEmpty() || s.size > SECRETS_MAX) { err(f, "an object of 1 to $SECRETS_MAX { name: REF }"); return }
        val privates = privateNames(source)
        // A REF string reads server env: the record stays server only (same text as engine 2).
        if (s.values.any { it !is JsonObject }) { err(f, "server only (secrets)"); return }
        for ((n, ref) in s) {
            val nf = "$f.$n"
            if (!PRIVATE_NAME.matches(n)) err(nf, "a value name (a letter, then up to 19 letters or digits)")
            ref as JsonObject
            for (k in ref.keys) if (k !in listOf("from", "field", "index", "env", "bytes")) err("$nf.$k", "unknown field")
            if (str(ref["from"]) != "healField") err("$nf.from", "only 'healField'")
            val field = str(ref["field"])
            if (field == null || !CONFIG_FIELD.matches(field)) err("$nf.field", "a config field name")
            else if (field in privates) err("$nf.field", "server only (secrets): a private field is not served")
            if (ref.containsKey("index") && whole(ref["index"])?.let { it in 0..7 } != true) err("$nf.index", "0 to 7")
            if (ref.containsKey("env") && str(ref["env"])?.let { REF.matches(it) } != true) err("$nf.env", "a reference like <ID>_KEY (A-Z 0-9 _, 3 to 40)")
            if (ref.containsKey("bytes") && whole(ref["bytes"])?.let { it in 8..64 } != true) err("$nf.bytes", "8 to 64")
        }
    }

    /** Checks source.privateFields: 1 to 4 names, each once (Node jsonSource3Check privateFieldsCheck). */
    fun checkPrivate(source: JsonObject, err: (String, String) -> Unit) {
        val names = (source["privateFields"] as? JsonArray)?.map { str(it) }
        if (names == null || names.isEmpty() || names.size > 4 || names.any { it == null || !PRIVATE_NAME.matches(it) } || names.toSet().size != names.size)
            err("source.privateFields", "1 to 4 field names (a letter, then up to 19 letters or digits), each once")
    }

    /** The first private field of [id] this app holds no compiled value for, or null when all have one. */
    fun missingPrivate(id: String, source: JsonObject): String? =
        privateNames(source).firstOrNull { runCatching { privateValues.valueOf(id, it) }.getOrNull().isNullOrBlank() }

    /**
     * The value of secret [name] of [rec]: its config field from the served document ([config]),
     * element `index` of a list (a text is index 0 only); null when missing, shorter than 8, or of
     * another UTF-8 length than `bytes`.
     */
    fun secretValue(rec: EngineRecord, name: String, config: (String, String) -> JsonElement?): String? {
        val e = (rec.source["secrets"] as? JsonObject)?.get(name) as? JsonObject ?: return null
        if (str(e["from"]) != "healField") return null
        val field = str(e["field"]) ?: return null
        if (field in privateNames(rec.source)) return null
        val idx = whole(e["index"])?.toInt() ?: 0
        val v = runCatching { config(rec.id, field) }.getOrNull()
        val o = if (v is JsonArray) v.getOrNull(idx) else if (idx == 0) v else null
        val t = str(o)?.takeIf { it.isNotBlank() && it.length >= SECRET_MIN } ?: return null
        val bytes = whole(e["bytes"])
        return if (bytes != null && t.toByteArray(Charsets.UTF_8).size.toLong() != bytes) null else t
    }

    /** {heal.<name>}: the served config field when heal.fields names it and it is an origin; trailing / cut. */
    fun healValue(rec: EngineRecord, name: String, config: (String, String) -> JsonElement?): String? {
        if (name !in healNames(rec.source)) return null
        val v = str(runCatching { config(rec.id, name) }.getOrNull())?.trim() ?: return null
        return if (ORIGIN.matches(v)) v.trimEnd('/') else null
    }

    /**
     * Hosts the shipped record of [id] names (ShippedEngineRecords): its source.base and the seed
     * hosts of its heal.startHost.seedField in the shipped sections. Lower case; empty for a new id.
     */
    fun shippedHosts(id: String): Set<String> = shippedHostsById[id].orEmpty()

    private val shippedHostsById: Map<String, Set<String>> by lazy {
        val sections = runCatching { Json.parseToJsonElement(com.chitram.app.data.ShippedEngineRecords.SECTIONS) as JsonObject }.getOrNull()
        com.chitram.app.data.ShippedEngineRecords.LIST.mapNotNull { text ->
            val p = runCatching { Json.parseToJsonElement(text) as JsonObject }.getOrNull() ?: return@mapNotNull null
            val id = str(p["id"]) ?: return@mapNotNull null
            val src = p["source"] as? JsonObject ?: return@mapNotNull null
            val seed = str(((src["heal"] as? JsonObject)?.get("startHost") as? JsonObject)?.get("seedField"))
            val seeds = seed?.let { (sections?.get(id) as? JsonObject)?.get(it) }
            val urls = listOfNotNull(str(src["base"])) + when (seeds) { is JsonArray -> seeds.mapNotNull { str(it) }; else -> listOfNotNull(str(seeds)) }
            id to urls.mapNotNull { u -> runCatching { java.net.URI(u.trim()).host?.lowercase() }.getOrNull() }.toSet()
        }.toMap()
    }

    /**
     * Rev-app recheck 3: a request that carries one of [rec]'s private values (address, headers or
     * body) goes only to a host its shipped record names ([shippedHosts]). Any other host, a served
     * address or a redirect hop included, gets an IOException before the request leaves: the value
     * is never sent there. Add as a network interceptor, so each redirect hop is checked too.
     */
    fun privateGuard(rec: EngineRecord): okhttp3.Interceptor {
        val names = privateNames(rec.source)
        return okhttp3.Interceptor { chain ->
            val req = chain.request()
            if (names.isNotEmpty() && req.url.host.lowercase() !in shippedHosts(rec.id)) {
                val values = names.mapNotNull { privateValue(rec, it) }
                if (values.isNotEmpty()) {
                    val body = req.body?.let { b -> okio.Buffer().also { b.writeTo(it) }.readUtf8() }.orEmpty()
                    val text = req.url.toString() + "\n" + req.headers.toString() + "\n" + body
                    if (values.any { it in text }) throw java.io.IOException("private value not sent: host not in the shipped record")
                }
            }
            chain.proceed(req)
        }
    }

    /** {private.<name>}: the compiled value, only for a name in source.privateFields. */
    fun privateValue(rec: EngineRecord, name: String): String? =
        if (name in privateNames(rec.source)) runCatching { privateValues.valueOf(rec.id, name) }.getOrNull()?.takeIf { it.isNotBlank() } else null
}

/**
 * The served resolve-config sections by record id (`<id>: { field: value }`), the same values
 * the compiled resolvers read. Fed from ResolveConfig beside EngineRecords.use.
 */
object ServedConfig {
    @Volatile private var doc: JsonObject = JsonObject(emptyMap())

    /** Replaces the sections from a raw resolve-config document. Never throws. */
    fun use(body: String?) {
        doc = runCatching { Json.parseToJsonElement(body ?: return).jsonObject }.getOrNull() ?: return
    }

    /** The sections the APK ships with its engine records: used when no served copy has the field (server down, first start). */
    private val shipped: JsonObject by lazy {
        runCatching { Json.parseToJsonElement(com.chitram.app.data.ShippedEngineRecords.SECTIONS).jsonObject }.getOrNull() ?: JsonObject(emptyMap())
    }

    /** Field [field] of record [id]'s section (served, else shipped), or null. */
    fun field(id: String, field: String): JsonElement? = (doc[id] as? JsonObject)?.get(field) ?: (shipped[id] as? JsonObject)?.get(field)

    /** Field [field] of record [id]'s section as this APK ships it, or null. */
    fun shippedField(id: String, field: String): JsonElement? = (shipped[id] as? JsonObject)?.get(field)
}
