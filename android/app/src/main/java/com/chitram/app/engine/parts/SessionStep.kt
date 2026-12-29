package com.chitram.app.engine.parts

import com.chitram.app.engine.Grammar
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * Engine part for `session` on a page (Node steps/asksSession.js): one request per title before the
 * asks; its values become {v.<name>} and {v.url} is the request address. Never stored, never logged.
 * Also `sources.askEach.listPath` with `from: "session"` (Node steps/1asks.js): the ask list read from
 * the session text. No server names here.
 */
object SessionStep {
    private val CONTROL = Regex("[\\u0000-\\u0020\\u007f]")
    private val FAIL_ON = Regex("^>=(\\d{3})((?:\\s+!\\d{3})*)$")

    /** `failOn` ">=400 !404": the lowest failing status and the statuses excepted. */
    class FailOn(val min: Int, val except: Set<Int>) {
        fun fails(status: Int) = status >= min && status !in except
    }

    fun failOnOf(v: String?): FailOn? {
        val m = FAIL_ON.matchEntire(v?.trim() ?: return null) ?: return null
        val except = Regex("!(\\d{3})").findAll(m.groupValues[2]).map { it.groupValues[1].toInt() }.toSet()
        return FailOn(m.groupValues[1].toInt(), except)
    }

    /** A value from page text: the pattern's first group, JSON-string decoded when asked, at most `max`, no control characters. */
    fun fromText(text: String, spec: JsonObject): String? {
        val pattern = (spec["pattern"] as? JsonPrimitive)?.content ?: return null
        // A pattern too deep for the text is a refusal, like a value longer than max.
        var v = try { Grammar.firstGroup(pattern, text) } catch (_: Grammar.PatternTimeout) { null } ?: return null
        if ((spec["decode"] as? JsonPrimitive)?.content == "jsonString") {
            v = try { (Json.parseToJsonElement(v) as? JsonPrimitive)?.takeIf { it.isString }?.content } catch (_: Exception) { null } ?: return null
        }
        val max = (spec["max"] as? JsonPrimitive)?.content?.toIntOrNull() ?: 4096
        if (v.isEmpty() || v.length > max || CONTROL.containsMatchIn(v)) return null
        return v
    }

    /** Every value the set names, from the page text (read "page") or the JSON answer (read "json", a path per name). */
    fun valuesOf(text: String, set: JsonObject): Map<String, String> {
        val json = (set["read"] as? JsonPrimitive)?.content == "json"
        val root: JsonElement? = if (json) runCatching { Json.parseToJsonElement(text) }.getOrNull() else null
        val out = LinkedHashMap<String, String>()
        for ((name, spec) in (set["value"] as? JsonObject).orEmpty()) {
            val v = when (spec) {
                is JsonObject -> fromText(text, spec)
                is JsonPrimitive -> if (root != null) (Grammar.at(root, spec.content) as? JsonPrimitive)?.content else null
                else -> null
            }
            if (!v.isNullOrEmpty()) out[name] = v
        }
        return out
    }

    /** The marker without a value: the page says a value is there but none was read. */
    fun markerWithoutValue(text: String, set: JsonObject, values: Map<String, String>): Int? {
        val m = set["markerWithoutValue"] as? JsonObject ?: return null
        if (values.isNotEmpty()) return null
        val p = (m["pattern"] as? JsonPrimitive)?.content ?: return null
        return if (Grammar.patternFinds(p, text)) (m["status"] as? JsonPrimitive)?.content?.toIntOrNull() ?: 502 else null
    }

    /**
     * listPath from the session text: the pattern's group is a JSON list of objects; each `id` that
     * passes idPattern, in order, once. Null when nothing is read (the fallback list is the caller's).
     */
    fun listFrom(text: String?, listPath: JsonObject): List<String>? {
        val pattern = (listPath["pattern"] as? JsonPrimitive)?.content ?: return null
        val raw = try { Grammar.firstGroup(pattern, text ?: return null) } catch (_: Grammar.PatternTimeout) { null } ?: return null
        if (raw.length > 65536) return null
        val list = runCatching { Json.parseToJsonElement(raw) as? JsonArray }.getOrNull() ?: return null
        return idsOf(list, listPath)
    }

    /** Ids of a list: plain names, or objects' `id`; bad ids left out; at most 32, once each (Node asksPlan.idsOf). */
    fun idsOf(list: List<JsonElement>, listPath: JsonObject): List<String>? {
        val idOk = (listPath["idPattern"] as? JsonPrimitive)?.content?.let { runCatching { Regex(it, RegexOption.IGNORE_CASE) }.getOrNull() } ?: DEFAULT_ID
        val ids = list.mapNotNull { x ->
            val v = if (x is JsonObject) x["id"] else x
            (v as? JsonPrimitive)?.takeIf { it.isString || it.content.toDoubleOrNull() != null }?.content
        }.filter { idOk.matches(it) }
        return ids.distinct().take(32).ifEmpty { null }
    }

    private val DEFAULT_ID = Regex("^[A-Za-z0-9_.-]{1,40}$")

    /** listPath.addNamed: the item an answer names at that path, when it is a good id. */
    fun namedIn(root: JsonElement?, listPath: JsonObject): String? {
        val path = (listPath["addNamed"] as? JsonPrimitive)?.content ?: return null
        val v = Grammar.at(root ?: return null, path) as? JsonPrimitive ?: return null
        return idsOf(listOf(v), listPath)?.firstOrNull()
    }
}
