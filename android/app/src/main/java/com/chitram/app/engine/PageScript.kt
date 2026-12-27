package com.chitram.app.engine

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * Engine 3 `extract: { from: "script", names }` (engine3 SPEC 2.7): values a page sets
 * as `window.NAME = {...}` or `window.NAME = "..."`. Twin of Node lib/media/pageScript.js.
 * The one copy of the page script reader (fault 6). HubcloudResolver.payload and sealKey call [firstObject]
 * and [firstString]: they take the first assignment of their kind, as before.
 */
object PageScript {
    /** An object nested deeper than [MAX_DEPTH]: the answer's shape changed. */
    class TooDeep : Exception("script value nested too deep")

    const val MAX_DEPTH = 64
    // Possessive: the same matches (a quote or backslash has one reading), without one regex recursion
    // per character, which overflows the stack on a long literal (see JsonSourceEngine.rscLiterals).
    private val STRING = Regex("\"(?:[^\"\\\\]++|\\\\.)*+\"")

    /**
     * The root: valueName -> value for each NAME found. Never null: a page with none gives {}.
     * Throws [TooDeep] when a value is nested deeper than 64.
     */
    fun values(text: String, names: Map<String, String>, assign: String = "window"): JsonObject {
        val out = LinkedHashMap<String, JsonElement>()
        for ((valueName, name) in names) (if (assign == "any") anyValueOf(text, name) else valueOf(text, name))?.let { out[valueName] = it }
        return JsonObject(out)
    }

    /**
     * Wave 2 W11 `extract.assign: "any"`: the first `NAME =` (not `==`, `===`, `=>`) where NAME follows
     * the start of the text or a character that cannot be part of a name (so `var`, `let`, `const` and
     * `window.` all match). The value is an object, an array, or a JSON string; anything else: none.
     */
    private fun anyValueOf(text: String, name: String): JsonElement? {
        val m = Regex("(?<![A-Za-z0-9_$])" + Regex.escape(name) + "\\s*=(?![=>])\\s*").find(text) ?: return null
        val start = m.range.last + 1
        if (start >= text.length) return null
        return when (text[start]) {
            '{', '[' -> objectAt(text, start)
            '"' -> stringAt(text, start)
            else -> null
        }
    }

    /**
     * The first `window.NAME = {...}` object, skipping earlier assignments of another kind
     * (HubcloudResolver.payload's rule, kept as it was). Throws [TooDeep] past 64.
     */
    fun firstObject(text: String, name: String): JsonElement? {
        val m = Regex("\\bwindow\\." + Regex.escape(name) + "\\s*=\\s*\\{").find(text) ?: return null
        return objectAt(text, m.range.last)
    }

    /** The first `window.NAME = "..."` string, skipping earlier assignments of another kind (HubcloudResolver.sealKey's rule). */
    fun firstString(text: String, name: String): JsonPrimitive? {
        // The whole string is part of the match: an unclosed string is skipped for a later one, as before.
        val m = Regex("\\bwindow\\." + Regex.escape(name) + "\\s*=\\s*(" + STRING.pattern + ")").find(text) ?: return null
        return stringAt(text, m.groups[1]!!.range.first)
    }

    private fun stringAt(text: String, start: Int): JsonPrimitive? =
        STRING.find(text, start)?.takeIf { it.range.first == start }?.let { s ->
            runCatching { Json.parseToJsonElement(s.value) as? JsonPrimitive }.getOrNull()?.takeIf { it.isString }
        }

    private fun valueOf(text: String, name: String): JsonElement? {
        // SPEC 10 R13: the first assignment, never a comparison (==, ===) or an arrow (=>).
        val m = Regex("\\bwindow\\." + Regex.escape(name) + "\\s*=(?![=>])\\s*").find(text) ?: return null
        val start = m.range.last + 1
        if (start >= text.length) return null
        return when (text[start]) {
            '{' -> objectAt(text, start)
            '"' -> stringAt(text, start)
            else -> null
        }
    }

    /** Scan to the matching close (strings skipped, `{` and `[` count depth), then parse. */
    private fun objectAt(text: String, start: Int): JsonElement? {
        var depth = 0
        var quoted = false
        var escaped = false
        for (i in start until text.length) {
            val c = text[i]
            if (quoted) {
                if (escaped) escaped = false else if (c == '\\') escaped = true else if (c == '"') quoted = false
                continue
            }
            when (c) {
                '"' -> quoted = true
                '{', '[' -> { depth++; if (depth > MAX_DEPTH) throw TooDeep() }
                '}', ']' -> if (--depth == 0) return runCatching { Json.parseToJsonElement(text.substring(start, i + 1)) }.getOrNull()
            }
        }
        return null
    }
}
