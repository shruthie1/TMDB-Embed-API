package com.chitram.app.engine

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.math.BigDecimal
import java.math.BigInteger
import java.util.regex.Pattern
import java.util.regex.PatternSyntaxException

/**
 * The value grammar Node and Kotlin share (docs/provider-engine-spec.md section 3,
 * review clients.md F3). Node reference: providers/types/json-source.js (at, PATH,
 * httpsUrl), lib/providers/patternFns.js, patternSandbox.js (cut), patternCheck.js
 * (nestedRepeat), utils/streamSchema.js (languages). Vectors: test/fixtures/engine-shared/.
 */
object Grammar {
    // ---- base64 (spec 3.5) ---------------------------------------------------------

    private const val STD = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
    private const val URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"

    /** Bytes, or null on a decode error. mode "std" or "url"; padding optional; ASCII whitespace ignored. */
    fun base64(input: String, mode: String): ByteArray? {
        val alphabet = when (mode) { "std" -> STD; "url" -> URL; else -> return null }
        val s = input.filterNot { it == ' ' || it == '\t' || it == '\n' || it == '\r' || it == '\u000c' }
        var end = s.length
        var pad = 0
        while (end > 0 && s[end - 1] == '=' && pad < 2) { end--; pad++ }
        val body = s.substring(0, end)
        if (body.length % 4 == 1) return null
        if (pad > 0 && (body.length + pad) % 4 != 0) return null
        val out = java.io.ByteArrayOutputStream(body.length * 3 / 4)
        var buf = 0
        var bits = 0
        for (c in body) {
            val v = alphabet.indexOf(c)
            if (v < 0) return null
            buf = (buf shl 6) or v
            bits += 6
            if (bits >= 8) { bits -= 8; out.write((buf shr bits) and 0xff) }
        }
        return out.toByteArray()
    }

    // ---- dates (since 2; spec has no date rule yet) ---------------------------------

    private val ISO = Regex("^(\\d{4})-(\\d{2})-(\\d{2})(?:T(\\d{2}):(\\d{2})(?::(\\d{2})(?:\\.(\\d{1,3}))?)?(Z|[+-]\\d{2}:\\d{2})?)?$")

    /** Epoch ms: an integer (or digit string) of epoch seconds, or an ISO-8601 date; else null. */
    fun date(v: JsonElement?): Long? {
        val p = v as? JsonPrimitive ?: return null
        if (p is JsonNull) return null
        if (!p.isString) return int(p)?.let { Math.multiplyExact(it, 1000L) }
        val s = p.content
        if (Regex("^\\d{1,15}$").matches(s)) return s.toLong() * 1000L
        val m = ISO.matchEntire(s) ?: return null
        val g = m.groupValues
        return try {
            val date = java.time.LocalDate.of(g[1].toInt(), g[2].toInt(), g[3].toInt())
            if (g[4].isEmpty()) return date.atStartOfDay(java.time.ZoneOffset.UTC).toInstant().toEpochMilli()
            val ms = if (g[7].isEmpty()) 0 else g[7].padEnd(3, '0').toInt()
            val time = java.time.LocalTime.of(g[4].toInt(), g[5].toInt(), g[6].ifEmpty { "0" }.toInt(), ms * 1_000_000)
            val zone = when {
                g[8].isEmpty() || g[8] == "Z" -> java.time.ZoneOffset.UTC
                else -> {
                    val h = g[8].substring(1, 3).toInt(); val mi = g[8].substring(4, 6).toInt()
                    if (h > 23 || mi > 59) return null
                    java.time.ZoneOffset.ofTotalSeconds((if (g[8][0] == '-') -1 else 1) * (h * 3600 + mi * 60))
                }
            }
            java.time.OffsetDateTime.of(date, time, zone).toInstant().toEpochMilli()
        } catch (_: Exception) { null }
    }

    // ---- numbers and strings (spec 3.2) ------------------------------------------------

    private val MAX_SAFE = BigDecimal(9007199254740992L) // 2^53
    private val INT_TEXT = Regex("^-?\\d{1,15}$")

    /** An integer: a JSON number with no fraction within +-2^53, or a string /^-?\d{1,15}$/. Else null. */
    fun int(v: JsonElement?): Long? {
        val p = v as? JsonPrimitive ?: return null
        if (p is JsonNull) return null
        if (p.isString) return if (INT_TEXT.matches(p.content)) p.content.toLong() else null
        val d = p.content.toBigDecimalOrNull() ?: return null
        if (d.abs() > MAX_SAFE) return null
        return try { d.toBigIntegerExact().toLong() } catch (_: ArithmeticException) { null }
    }

    /** Text form of a JSON value (JS String rules for numbers), or null when blank. */
    fun str(v: JsonElement?): String? {
        val p = v as? JsonPrimitive ?: return null
        if (p is JsonNull) return null
        val s = when {
            p.isString -> p.content
            p.content == "true" || p.content == "false" -> p.content
            else -> p.content.toDoubleOrNull()?.takeIf { it.isFinite() }?.let(::jsNumber) ?: return null
        }
        return s.takeIf { it.trim().isNotEmpty() }
    }

    /** JS `String(n)` for a finite double. */
    internal fun jsNumber(d: Double): String {
        if (d == 0.0) return "0"
        if (d == Math.floor(d) && Math.abs(d) < 9.007199254740992E15) return d.toLong().toString()
        val neg = d < 0
        val bd = BigDecimal(java.lang.Double.toString(Math.abs(d))).stripTrailingZeros()
        val digits = bd.unscaledValue().toString()
        val k = digits.length
        val n = k - bd.scale()
        val body = when {
            n in k..21 -> digits + "0".repeat(n - k)
            n in 1..21 -> digits.substring(0, n) + "." + digits.substring(n)
            n in -5..0 -> "0." + "0".repeat(-n) + digits
            else -> {
                val e = n - 1
                val exp = "e" + (if (e < 0) "-" else "+") + Math.abs(e)
                if (k == 1) digits + exp else digits[0] + "." + digits.substring(1) + exp
            }
        }
        return if (neg) "-$body" else body
    }

    private val DIGITS = Regex("^\\d+$")

    /** Season or episode compare: trimmed decimal digits on both sides, equal as integers. */
    fun seasonMatch(a: JsonElement?, b: JsonElement?): Boolean {
        val x = str(a)?.trim() ?: return false
        val y = str(b)?.trim() ?: return false
        if (!DIGITS.matches(x) || !DIGITS.matches(y)) return false
        return BigInteger(x) == BigInteger(y)
    }

    private val QUALITY = Pattern.compile("(?<![A-Za-z0-9_])(2160|1440|1080|720|480|360)p(?![A-Za-z0-9_])", Pattern.CASE_INSENSITIVE)
    private val QUALITIES = setOf("2160", "1440", "1080", "720", "480", "360")

    /** "1080p" etc. from the first `\b(2160|...|360)p\b`; engine 2 also takes the bare number. Else "Auto". */
    fun quality(v: JsonElement?, engine: Int): String {
        val s = str(v) ?: return "Auto"
        val m = QUALITY.matcher(s)
        if (m.find()) return "${m.group(1)}p"
        if (engine >= 2 && s in QUALITIES) return "${s}p"
        return "Auto"
    }

    // ---- addresses (spec 3.4): WHATWG URL for https -------------------------------

    /** The WHATWG href (as Node `new URL(v).href`) when v is https with no user or password; else null. */
    fun httpsUrl(v: String?): String? = if (v == null) null else try { Whatwg.https(v) } catch (_: Exception) { null }

    /** The link as the site wrote it, when it is a plain https address; else null. */
    fun httpsLink(v: JsonElement?): String? {
        val p = v as? JsonPrimitive ?: return null
        if (p is JsonNull || !p.isString) return null
        return if (httpsUrl(p.content) != null) p.content else null
    }

    // ---- templates (spec 3.3; Node providers/types/template.js scanV2, fillV2) ---------

    /** Engine 1 placeholders (json-source.js requestUrls). */
    val PLACEHOLDERS_V1 = listOf("base", "tmdb", "imdb", "season", "episode", "key", "timestamp")
    /** Engine 2 built-ins for request templates. */
    val BUILTINS_V2 = listOf("base", "tmdb", "imdb", "season", "episode", "timestamp", "title", "year")
    /** Engine 2 built-ins for playback headers. */
    val PLAYBACK_BUILTINS = listOf("base", "tmdb", "imdb", "season", "episode", "title", "year")
    private val TOKEN = Regex("\\{([^{}]*)\\}")
    private val VALUE_NAME = Regex("^[a-z][a-zA-Z0-9]{0,19}$")

    /** A template a value cannot fill: code TEMPLATE_VALUE (blank value) or PATH_VALUE (a dot in a path segment). */
    class TemplateValue(val code: String, val placeholder: String, message: String) : RuntimeException(message)

    /**
     * The placeholder names an engine 2 template uses, in order, no repeats. Throws
     * IllegalArgumentException on a lone brace or a name that is not allowed:
     * a built-in, `v.<name>` taken by an earlier step, or `secret.<name>` in [secrets].
     */
    fun scanTemplate(t: String, builtins: Collection<String> = BUILTINS_V2, values: Collection<String> = emptyList(),
                     secrets: Collection<String> = emptyList()): List<String> {
        require(t.isNotEmpty()) { "template must be a non-empty string" }
        require(!TOKEN.replace(t, "").any { it == '{' || it == '}' }) { "a lone { or } in template $t" }
        val out = ArrayList<String>()
        for (m in TOKEN.findAll(t)) {
            val name = m.groupValues[1]
            val ok = when {
                !name.contains('.') -> name in builtins
                name.startsWith("v.") -> VALUE_NAME.matches(name.substring(2)) && name.substring(2) in values
                name.startsWith("secret.") -> VALUE_NAME.matches(name.substring(7)) && name.substring(7) in secrets
                // A dotted name the caller allows outright (engine 3 {heal.<field>}, {private.<name>}).
                else -> name in builtins
            }
            if (!ok) {
                val why = when {
                    name.startsWith("v.") -> "no earlier step takes this value"
                    name.startsWith("secret.") -> "not named in source.secrets"
                    else -> "unknown placeholder"
                }
                throw IllegalArgumentException("$why: {$name} in template $t")
            }
            if (name !in out) out.add(name)
        }
        return out
    }

    /**
     * Fills a template. [lookup] gives each value's text (use [str] for JSON values);
     * blank throws [TemplateValue] TEMPLATE_VALUE. mode:
     * - "url": {base} raw with trailing / cut; a {v.*} that starts the template raw;
     *   every other value [encodeURIComponent].
     * - "raw": values as text (headers, JSON bodies, form values before [formEncode]).
     * - "path": a pick path segment; a value holding '.' throws PATH_VALUE.
     */
    fun fillTemplate(t: String, mode: String, lookup: (String) -> String?): String {
        val sb = StringBuilder()
        var last = 0
        for (m in TOKEN.findAll(t)) {
            sb.append(t, last, m.range.first)
            last = m.range.last + 1
            val name = m.groupValues[1]
            val v = lookup(name)
            if (v == null || v.trim().isEmpty()) throw TemplateValue("TEMPLATE_VALUE", name, "template needs {$name}: $t")
            val text = if (name == "base") v.trimEnd('/') else v
            sb.append(when {
                mode == "path" -> if (text.contains('.')) throw TemplateValue("PATH_VALUE", name, "{$name} holds a dot") else text
                mode == "raw" || name == "base" -> text
                m.range.first == 0 && name.startsWith("v.") -> text
                else -> encodeURIComponent(text)
            })
        }
        sb.append(t, last, t.length)
        return sb.toString()
    }

    private const val URI_UNRESERVED = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()"
    private const val FORM_SAFE = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789*-._"

    /** JS encodeURIComponent. A lone surrogate throws IllegalArgumentException (JS URIError). */
    fun encodeURIComponent(s: String): String = utf8Escape(s, strict = true) { it in URI_UNRESERVED }

    /** application/x-www-form-urlencoded as WHATWG URLSearchParams writes it: space as +. */
    fun formEncode(fields: List<Pair<String, String>>): String =
        fields.joinToString("&") { (k, v) -> formPart(k) + "=" + formPart(v) }

    private fun formPart(s: String) = utf8Escape(s, strict = false) { it in FORM_SAFE }.replace("%20", "+")

    private fun utf8Escape(s: String, strict: Boolean, keep: (Char) -> Boolean): String {
        val sb = StringBuilder()
        var i = 0
        while (i < s.length) {
            val c = s[i]
            if (c.code < 0x80 && keep(c)) { sb.append(c); i++; continue }
            var cp = s.codePointAt(i)
            i += Character.charCount(cp)
            if (cp in 0xD800..0xDFFF) { require(!strict) { "URI malformed" }; cp = 0xFFFD }
            for (b in String(Character.toChars(cp)).toByteArray(Charsets.UTF_8)) sb.append('%').append("%02X".format(b.toInt() and 0xff))
        }
        return sb.toString()
    }

    /** A filled header value may not hold CR or LF (spec 3.3: a broken answer). */
    fun headerValueOk(v: String): Boolean = v.none { it == '\r' || it == '\n' }

    // ---- paths (spec 3.1) -------------------------------------------------------------

    private val PATH = Regex("^(?:[A-Za-z0-9_$-]{1,40})(?:\\.[A-Za-z0-9_$-]{1,40}){0,7}$")
    private val FORBIDDEN = setOf("__proto__", "prototype", "constructor")

    fun pathValid(p: String): Boolean = PATH.matches(p) && p.split('.').none { it in FORBIDDEN }

    /**
     * The value at a dotted path ("" or null = root). Own keys only; on an array only
     * digit segments index it (spec 3.1: `length` is missing). Missing = Kotlin null;
     * a JSON null that is there = JsonNull.
     */
    fun at(root: JsonElement?, path: String?): JsonElement? {
        if (path == null || path == "") return root
        var cur: JsonElement? = root
        for (k in path.split('.')) {
            if (k in FORBIDDEN) return null
            cur = when (val c = cur) {
                is JsonObject -> c[k] ?: return null
                is JsonArray -> {
                    if (!DIGITS.matches(k)) return null
                    val i = k.toBigInteger()
                    // Node: "01" is not an own key of an array.
                    if (i.toString() != k || i >= BigInteger.valueOf(c.size.toLong())) return null
                    c[i.toInt()]
                }
                else -> return null
            }
        }
        return cur
    }

    // ---- patterns (spec 3.6) ------------------------------------------------------------

    const val PATTERN_MAX = 300
    const val TEXT_MAX = 1024 * 1024
    const val PATTERN_LIMIT_MS = 250L

    /** A pattern run that passed its time limit or overflowed (Node: PATTERN_TIMEOUT). */
    class PatternTimeout(message: String) : RuntimeException(message)

    fun patternValid(p: String): Boolean = compiled(p) != null

    /**
     * Group 1 of the first match (flag i, ASCII case folding), or null. Text is cut to
     * [TEXT_MAX] as Node patternSandbox.cut. An invalid pattern gives null. A run past
     * [PATTERN_LIMIT_MS] throws [PatternTimeout] (Node's worker limit).
     */
    fun firstGroup(p: String, text: String): String? {
        val re = compiled(p) ?: return null
        val t = if (text.length > TEXT_MAX) text.substring(0, TEXT_MAX) else text
        val chars = Deadline(t, System.nanoTime() + PATTERN_LIMIT_MS * 1_000_000)
        return try {
            val m = re.matcher(chars)
            if (!m.find() || m.groupCount() < 1) null else m.group(1)
        } catch (e: Deadline.Passed) {
            throw PatternTimeout("pattern passed ${PATTERN_LIMIT_MS} ms")
        } catch (e: StackOverflowError) {
            throw PatternTimeout("pattern too deep for this text")
        }
    }

    /**
     * Wave 1 K5 (pick.dropWhen): true when [p] (flag i) matches anywhere in [text]. Same compile,
     * cut and time limit as [firstGroup]; an invalid pattern never matches.
     */
    fun patternFinds(p: String, text: String): Boolean {
        val re = compiled(p) ?: return false
        val t = if (text.length > TEXT_MAX) text.substring(0, TEXT_MAX) else text
        return try {
            re.matcher(Deadline(t, System.nanoTime() + PATTERN_LIMIT_MS * 1_000_000)).find()
        } catch (e: Deadline.Passed) {
            throw PatternTimeout("pattern passed ${PATTERN_LIMIT_MS} ms")
        } catch (e: StackOverflowError) {
            throw PatternTimeout("pattern too deep for this text")
        }
    }

    /** Text whose charAt throws once the deadline passes: a time limit for java.util.regex. */
    private class Deadline(val s: String, val until: Long) : CharSequence {
        class Passed : RuntimeException()
        private var n = 0
        override val length: Int get() = s.length
        override fun get(index: Int): Char {
            if ((++n and 0x3ff) == 0 && System.nanoTime() > until) throw Passed()
            return s[index]
        }
        override fun subSequence(startIndex: Int, endIndex: Int): CharSequence = s.subSequence(startIndex, endIndex)
        override fun toString(): String = s
    }

    private val cache = object : LinkedHashMap<String, Any>(64, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Any>?) = size > 64
    }
    private val INVALID = Any()

    private fun compiled(p: String): Pattern? {
        synchronized(cache) { cache[p] }?.let { return it as? Pattern }
        val out = PatternGrammar.translate(p)?.let { src ->
            try { Pattern.compile(src, Pattern.CASE_INSENSITIVE) } catch (_: PatternSyntaxException) { null }
        }
        synchronized(cache) { cache[p] = out ?: INVALID }
        return out
    }

    // ---- languages (spec 3.7): port of utils/streamSchema.js ------------------------------

    private val LANG_CANON: Map<String, String> = linkedMapOf(
        "hin" to "Hindi", "hi" to "Hindi", "hindi" to "Hindi",
        "tel" to "Telugu", "te" to "Telugu", "telugu" to "Telugu",
        "tam" to "Tamil", "ta" to "Tamil", "tamil" to "Tamil",
        "mal" to "Malayalam", "ml" to "Malayalam", "malayalam" to "Malayalam",
        "kan" to "Kannada", "kn" to "Kannada", "kannada" to "Kannada",
        "eng" to "English", "en" to "English", "english" to "English",
        "ben" to "Bengali", "bn" to "Bengali", "bengali" to "Bengali", "mar" to "Marathi", "mr" to "Marathi", "marathi" to "Marathi",
        "guj" to "Gujarati", "gu" to "Gujarati", "gujarati" to "Gujarati", "pan" to "Punjabi", "pa" to "Punjabi", "punjabi" to "Punjabi",
        "urd" to "Urdu", "ur" to "Urdu", "urdu" to "Urdu", "ori" to "Odia", "odia" to "Odia", "oriya" to "Odia",
        "asm" to "Assamese", "assamese" to "Assamese", "spa" to "Spanish", "spanish" to "Spanish", "fra" to "French", "fre" to "French", "french" to "French",
        "deu" to "German", "ger" to "German", "german" to "German", "jpn" to "Japanese", "japanese" to "Japanese", "kor" to "Korean", "korean" to "Korean",
        "zho" to "Chinese", "chi" to "Chinese", "chinese" to "Chinese", "por" to "Portuguese", "portuguese" to "Portuguese",
        "rus" to "Russian", "ru" to "Russian", "russian" to "Russian",
        "tur" to "Turkish", "turkish" to "Turkish", "ara" to "Arabic", "arabic" to "Arabic", "tha" to "Thai", "thai" to "Thai",
        "ind" to "Indonesian", "indonesian" to "Indonesian", "ita" to "Italian", "italian" to "Italian",
        "vie" to "Vietnamese", "vietnamese" to "Vietnamese", "nld" to "Dutch", "dut" to "Dutch", "dutch" to "Dutch",
        "fas" to "Persian", "per" to "Persian", "persian" to "Persian",
        "ukr" to "Ukrainian", "ukrainian" to "Ukrainian",
    )
    private val NOT_A_LANGUAGE = setOf("und", "unknown", "original", "mul", "zxx")
    private val TAG_ONLY_CODES = mapOf("or" to "Odia", "as" to "Assamese", "uk" to "Ukrainian")
    private val SUBTAG = Regex("^(?:[a-z]{2}|[a-z]{4}|\\d{3})$", RegexOption.IGNORE_CASE)

    /** JS `String(value).trim().toLowerCase()` for a JSON value, or null when JS `!value`. */
    private fun langKey(v: JsonElement?): String? {
        val p = v as? JsonPrimitive ?: return null
        if (p is JsonNull) return null
        val s = if (p.isString) p.content else if (p.content == "false") return null else if (p.content == "true") "true"
            else p.content.toDoubleOrNull()?.takeIf { it != 0.0 && !it.isNaN() }?.let(::jsNumber) ?: return null
        if (s.isEmpty()) return null
        return jsTrim(s).lowercase(java.util.Locale.ROOT)
    }

    /** JS String.prototype.trim: ASCII and Unicode whitespace plus line terminators and BOM. */
    private fun jsTrim(s: String): String = s.trim { it.isWhitespace() || it == '\u00a0' || it == '\ufeff' || it == '\u2007' || it == '\u202f' }

    fun knownLanguage(v: JsonElement?): String? = knownKey(langKey(v))
    fun knownLanguage(v: String?): String? = knownLanguage(v?.let(::JsonPrimitive))

    private fun knownKey(key: String?): String? {
        if (key.isNullOrEmpty() || key in NOT_A_LANGUAGE) return null
        LANG_CANON[key]?.let { return it }
        TAG_ONLY_CODES[key]?.let { return it }
        val sep = key.indexOfFirst { it == '-' || it == '_' }
        if (sep > 0) {
            val base = key.substring(0, sep)
            if (SUBTAG.matches(key.substring(sep + 1))) LANG_CANON[base]?.let { return it }
        }
        return null
    }

    fun canonicalLanguage(v: JsonElement?): String? {
        val key = langKey(v)
        if (key.isNullOrEmpty() || key in NOT_A_LANGUAGE) return null
        knownKey(key)?.let { return it }
        // Server isoLanguageName (2026-12-27): any ISO code the platform names (bho -> Bhojpuri), the app's
        // one code-to-name function. Callers pass structured tags only (audio LANGUAGE, subtitle language).
        com.chitram.app.data.Ranking.isoLanguageName(key)?.let { return it }
        // JS charAt(0).toUpperCase(): one UTF-16 unit, full-case mapping.
        return key.substring(0, 1).uppercase(java.util.Locale.ROOT) + key.substring(1)
    }
    fun canonicalLanguage(v: String?): String? = canonicalLanguage(v?.let(::JsonPrimitive))
}

/**
 * The strict pattern grammar (spec 3.6) and its translation to java.util.regex so a
 * pattern matches the same text as JS `new RegExp(p, 'i')`. Returns null when the
 * pattern is outside the grammar. Refused: non-ASCII or control characters, over 300
 * characters, lookbehind, inline flags and modifier groups, atomic groups, possessive
 * quantifiers, backreferences, `\p`, letter escapes JS and Java read differently,
 * nested classes and `&&`, empty classes, a `{` that is not a quantifier, a quantifier
 * with nothing to repeat, and a repeated group holding a repeat (patternCheck.nestedRepeat).
 */
internal object PatternGrammar {
    private const val WORD = "A-Za-z0-9_"
    private const val SPACE = "\\t\\n\\u000b\\f\\r \\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff"
    private const val DOT = "[^\\n\\r\\u2028\\u2029]"
    private const val B = "(?:(?<=[$WORD])(?![$WORD])|(?<![$WORD])(?=[$WORD]))"
    private const val NB = "(?:(?<=[$WORD])(?=[$WORD])|(?<![$WORD])(?![$WORD]))"
    private val QUANT = Regex("^\\{(\\d+)(,(\\d*))?\\}")
    private val NAMED = Regex("^\\(\\?<[A-Za-z][A-Za-z0-9]{0,31}>")
    private const val HEX = "0123456789abcdefABCDEF"

    fun translate(p: String): String? {
        if (p.isEmpty() || p.length > Grammar.PATTERN_MAX) return null
        if (p.any { it.code < 0x20 || it.code > 0x7e }) return null
        if (nestedRepeat(p)) return null
        val out = StringBuilder()
        var i = 0
        // What the previous item was: can a quantifier follow it?
        var canRepeat = false
        while (i < p.length) {
            val c = p[i]
            when (c) {
                '\\' -> {
                    if (i + 1 >= p.length) return null
                    val e = p[i + 1]
                    i += 2
                    canRepeat = true
                    when (e) {
                        'd' -> out.append("[0-9]")
                        'D' -> out.append("[^0-9]")
                        'w' -> out.append("[$WORD]")
                        'W' -> out.append("[^$WORD]")
                        's' -> out.append("[$SPACE]")
                        'S' -> out.append("[^$SPACE]")
                        'b' -> { out.append(B); canRepeat = false }
                        'B' -> { out.append(NB); canRepeat = false }
                        'n', 'r', 't', 'f' -> out.append('\\').append(e)
                        'v' -> out.append("\\u000b")
                        'x' -> { val h = hex(p, i, 2) ?: return null; out.append("\\x").append(h); i += 2 }
                        'u' -> { val h = hex(p, i, 4) ?: return null; out.append("\\u").append(h); i += 4 }
                        else -> if (e.isLetterOrDigit()) return null else out.append('\\').append(e)
                    }
                }
                '[' -> {
                    val end = klass(p, i, out) ?: return null
                    i = end
                    canRepeat = true
                }
                '(' -> {
                    if (p.startsWith("(?", i)) {
                        val opener = when {
                            p.startsWith("(?:", i) -> "(?:"
                            p.startsWith("(?=", i) -> "(?="
                            p.startsWith("(?!", i) -> "(?!"
                            // A named group, with a name both JS and Java accept. (?<= (?<! are lookbehind: refused.
                            else -> NAMED.find(p.substring(i))?.value ?: return null
                        }
                        out.append(opener); i += opener.length
                    } else { out.append('('); i++ }
                    canRepeat = false
                    continue
                }
                ')' -> { out.append(')'); i++; canRepeat = true }
                '|' -> { out.append('|'); i++; canRepeat = false; continue }
                '.' -> { out.append(DOT); i++; canRepeat = true }
                '^' -> { out.append('^'); i++; canRepeat = false; continue }
                '$' -> { out.append("\\z"); i++; canRepeat = false; continue }
                '*', '+', '?', '{' -> return null
                ']', '}' -> { out.append('\\').append(c); i++; canRepeat = true }
                else -> { if (c.isLetterOrDigit() || c == ' ') out.append(c) else out.append('\\').append(c); i++; canRepeat = true }
            }
            // A quantifier may follow the item just read.
            if (i < p.length && p[i] in "*+?{") {
                if (!canRepeat) return null
                if (p[i] == '{') {
                    val m = QUANT.find(p.substring(i)) ?: return null
                    val lo = m.groupValues[1].toBigInteger()
                    val hi = m.groupValues[3]
                    if (m.groupValues[2].isNotEmpty() && hi.isNotEmpty() && hi.toBigInteger() < lo) return null
                    if (lo > 100000.toBigInteger() || (hi.isNotEmpty() && hi.toBigInteger() > 100000.toBigInteger())) return null
                    out.append(m.value); i += m.value.length
                } else { out.append(p[i]); i++ }
                if (i < p.length && p[i] == '?') { out.append('?'); i++ }
                if (i < p.length && p[i] in "*+?{") return null
                canRepeat = false
            }
        }
        return out.toString()
    }

    private fun hex(p: String, i: Int, n: Int): String? =
        if (i + n <= p.length && p.substring(i, i + n).all { it in HEX }) p.substring(i, i + n) else null

    /** Reads the class at p[i] == '[' into out; the index after its ']' or null. */
    private fun klass(p: String, start: Int, out: StringBuilder): Int? {
        var i = start + 1
        val negated = i < p.length && p[i] == '^'
        if (negated) i++
        if (i >= p.length || p[i] == ']') return null // [] and [^] read differently in Java
        out.append(if (negated) "[^" else "[")
        // Was the last item a class escape (no range may touch it)?
        var lastWasSet = false
        var first = true
        while (i < p.length && p[i] != ']') {
            val c = p[i]
            if (c == '[') return null
            if (c == '&' && i + 1 < p.length && p[i + 1] == '&') return null
            if (c == '-' && !first && i + 1 < p.length && p[i + 1] != ']') {
                if (lastWasSet || (i + 1 < p.length && p[i + 1] == '\\' && i + 2 < p.length && p[i + 2] in "dDwWsS")) return null
            }
            first = false
            if (c == '\\') {
                if (i + 1 >= p.length) return null
                val e = p[i + 1]
                i += 2
                lastWasSet = false
                when (e) {
                    'd' -> { out.append("0-9"); lastWasSet = true }
                    'w' -> { out.append(WORD); lastWasSet = true }
                    's' -> { out.append(SPACE); lastWasSet = true }
                    'D', 'W', 'S' -> {
                        if (negated) return null
                        out.append(when (e) { 'D' -> "[^0-9]"; 'W' -> "[^$WORD]"; else -> "[^$SPACE]" })
                        lastWasSet = true
                    }
                    'n', 'r', 't', 'f' -> out.append('\\').append(e)
                    'v' -> out.append("\\u000b")
                    'x' -> { val h = hex(p, i, 2) ?: return null; out.append("\\x").append(h); i += 2 }
                    'u' -> { val h = hex(p, i, 4) ?: return null; out.append("\\u").append(h); i += 4 }
                    else -> if (e.isLetterOrDigit()) return null else out.append('\\').append(e)
                }
            } else {
                lastWasSet = false
                if (c == '-' || c.isLetterOrDigit() || c == ' ') out.append(c) else out.append('\\').append(c)
                i++
            }
        }
        if (i >= p.length) return null
        out.append(']')
        return i + 1
    }

    /** Port of lib/providers/patternCheck.js nestedRepeat. */
    fun nestedRepeat(s: String): Boolean {
        class Frame(var repeats: Boolean)
        val stack = ArrayList<Frame>().apply { add(Frame(false)) }
        fun quant(i: Int): Pair<Int, Boolean>? {
            if (i >= s.length) return null
            val c = s[i]
            var len: Int
            var repeat = false
            when (c) {
                '*', '+' -> { len = 1; repeat = true }
                '?' -> len = 1
                '{' -> {
                    val m = QUANT.find(s.substring(i)) ?: return null
                    len = m.value.length
                    repeat = if (m.groupValues[2].isNotEmpty()) (m.groupValues[3].isEmpty() || m.groupValues[3].toBigInteger() > BigInteger.ONE)
                        else m.groupValues[1].toBigInteger() > BigInteger.ONE
                }
                else -> return null
            }
            if (i + len < s.length && (s[i + len] == '?' || s[i + len] == '+')) len++
            return len to repeat
        }
        val opener = Regex("^\\?(:|=|!|<=|<!|<[A-Za-z_][A-Za-z0-9_]*>)")
        var i = 0
        while (i < s.length) {
            val c = s[i]
            var atomEnd = i + 1
            var group: Frame? = null
            when (c) {
                '\\' -> atomEnd = i + 2
                '[' -> {
                    var j = i + 1
                    if (j < s.length && s[j] == '^') j++
                    if (j < s.length && s[j] == ']') j++
                    while (j < s.length && s[j] != ']') j += if (s[j] == '\\') 2 else 1
                    atomEnd = j + 1
                }
                '(' -> {
                    stack.add(Frame(false))
                    i++
                    if (i < s.length && s[i] == '?') opener.find(s.substring(i))?.let { i += it.value.length }
                    continue
                }
                ')' -> group = if (stack.size > 1) stack.removeAt(stack.size - 1) else Frame(false)
                '|' -> { i++; continue }
            }
            val q = quant(atomEnd)
            val top = stack.last()
            if (group != null) {
                if (q != null && q.second && group.repeats) return true
                if (group.repeats || (q != null && q.second)) top.repeats = true
            } else if (q != null && q.second) top.repeats = true
            i = atomEnd + (q?.first ?: 0)
        }
        return false
    }
}

/** WHATWG URL parsing for absolute https addresses only (the href Node `new URL` gives). */
internal object Whatwg {
    private class Fail : Exception()

    fun https(input: String): String? = try { parse(input) } catch (_: Fail) { null }

    private fun parse(input: String): String? {
        var s = input.trim { it.code <= 0x20 }
        s = s.filterNot { it == '\t' || it == '\n' || it == '\r' }
        val colon = s.indexOf(':')
        if (colon <= 0) return null
        val scheme = s.substring(0, colon)
        if (!scheme[0].isAsciiLetter() || !scheme.all { it.isAsciiLetter() || it.isAsciiDigit() || it in "+-." }) return null
        if (scheme.lowercase(java.util.Locale.ROOT) != "https") return null
        var i = colon + 1
        while (i < s.length && (s[i] == '/' || s[i] == '\\')) i++
        var end = i
        while (end < s.length && s[end] !in "/\\?#") end++
        var auth = s.substring(i, end)
        val at = auth.lastIndexOf('@')
        if (at >= 0) {
            val info = auth.substring(0, at)
            val user = info.substringBefore(':')
            val pass = if (info.contains(':')) info.substringAfter(':') else ""
            if (user.isNotEmpty() || pass.isNotEmpty()) return null
            auth = auth.substring(at + 1)
        }
        // host and port: the first ':' outside [ ]
        var hostEnd = 0
        var inBr = false
        while (hostEnd < auth.length) {
            val c = auth[hostEnd]
            if (c == '[') inBr = true else if (c == ']') inBr = false else if (c == ':' && !inBr) break
            hostEnd++
        }
        val rawHost = auth.substring(0, hostEnd)
        var port = ""
        if (hostEnd < auth.length) {
            val pt = auth.substring(hostEnd + 1)
            if (!pt.all { it.isAsciiDigit() }) return null
            if (pt.isNotEmpty()) {
                val n = pt.toBigInteger()
                if (n > 65535.toBigInteger()) return null
                if (n != 443.toBigInteger()) port = n.toString()
            }
        }
        if (rawHost.isEmpty()) return null
        val host = host(rawHost)
        // path, query, fragment
        val rest = s.substring(end)
        var q = rest.indexOf('?')
        val h = rest.indexOf('#')
        if (h >= 0 && q > h) q = -1
        val pathPart = rest.substring(0, if (q >= 0) q else if (h >= 0) h else rest.length)
        val query = if (q >= 0) rest.substring(q + 1, if (h >= 0) h else rest.length) else null
        val frag = if (h >= 0) rest.substring(h + 1) else null
        val sb = StringBuilder("https://").append(host)
        if (port.isNotEmpty()) sb.append(':').append(port)
        sb.append(path(pathPart))
        if (query != null) sb.append('?').append(encode(query) { it < 0x21 || it > 0x7e || it in QUERY })
        if (frag != null) sb.append('#').append(encode(frag) { it < 0x21 || it > 0x7e || it in FRAGMENT })
        return sb.toString()
    }

    private val QUERY = setOf('"'.code, '#'.code, '<'.code, '>'.code, '\''.code)
    private val FRAGMENT = setOf('"'.code, '<'.code, '>'.code, '`'.code)
    private val PATH = setOf('"'.code, '#'.code, '<'.code, '>'.code, '?'.code, '^'.code, '`'.code, '{'.code, '}'.code)

    private fun Char.isAsciiLetter() = this in 'a'..'z' || this in 'A'..'Z'
    private fun Char.isAsciiDigit() = this in '0'..'9'

    /** UTF-8 percent-encoding of every code point that `bad` names. Lone surrogates become U+FFFD. */
    private fun encode(s: String, bad: (Int) -> Boolean): String {
        val sb = StringBuilder()
        var i = 0
        while (i < s.length) {
            var cp = s.codePointAt(i)
            i += Character.charCount(cp)
            if (cp in 0xD800..0xDFFF) cp = 0xFFFD
            if (!bad(cp)) { sb.appendCodePoint(cp); continue }
            for (b in String(Character.toChars(cp)).toByteArray(Charsets.UTF_8)) sb.append('%').append("%02X".format(b.toInt() and 0xff))
        }
        return sb.toString()
    }

    private fun path(p: String): String {
        val segs = ArrayList<String>()
        if (p.isEmpty()) return "/"
        // p starts with '/' or '\' (the authority ended there).
        val parts = p.substring(1).split('/', '\\')
        for ((idx, raw) in parts.withIndex()) {
            val last = idx == parts.size - 1
            val low = raw.lowercase(java.util.Locale.ROOT)
            when {
                low == ".." || low == ".%2e" || low == "%2e." || low == "%2e%2e" -> {
                    if (segs.isNotEmpty()) segs.removeAt(segs.size - 1)
                    if (last) segs.add("")
                }
                low == "." || low == "%2e" -> if (last) segs.add("")
                else -> segs.add(encode(raw) { it < 0x21 || it > 0x7e || it in PATH })
            }
        }
        return "/" + segs.joinToString("/")
    }

    private val FORBIDDEN_DOMAIN = " #%/:<>?@[\\]^|"

    private fun host(raw: String): String {
        if (raw.startsWith("[")) {
            if (!raw.endsWith("]")) throw Fail()
            return "[" + ipv6Text(ipv6(raw.substring(1, raw.length - 1))) + "]"
        }
        if (raw.contains(']')) throw Fail()
        val decoded = percentDecode(raw)
        val ascii = toAscii(decoded)
        if (ascii.isEmpty()) throw Fail()
        if (ascii.any { it.code <= 0x1f || it.code == 0x7f || it in FORBIDDEN_DOMAIN }) throw Fail()
        if (endsInNumber(ascii)) return ipv4(ascii)
        return ascii
    }

    private fun percentDecode(s: String): String {
        val bytes = java.io.ByteArrayOutputStream()
        val src = s.toByteArray(Charsets.UTF_8)
        var i = 0
        while (i < src.size) {
            val b = src[i]
            if (b == '%'.code.toByte() && i + 2 < src.size + 0 && i + 2 <= src.size - 1 &&
                Character.digit(src[i + 1].toInt().toChar(), 16) >= 0 && Character.digit(src[i + 2].toInt().toChar(), 16) >= 0) {
                bytes.write(Character.digit(src[i + 1].toInt().toChar(), 16) * 16 + Character.digit(src[i + 2].toInt().toChar(), 16)); i += 3
            } else { bytes.write(b.toInt()); i++ }
        }
        return String(bytes.toByteArray(), Charsets.UTF_8)
    }

    private fun toAscii(s: String): String {
        val lower = s.lowercase(java.util.Locale.ROOT)
        if (lower.all { it.code < 0x80 }) return lower
        return try { java.net.IDN.toASCII(lower, java.net.IDN.ALLOW_UNASSIGNED).lowercase(java.util.Locale.ROOT) } catch (_: Exception) { throw Fail() }
    }

    private fun endsInNumber(h: String): Boolean {
        val parts = h.split('.').toMutableList()
        if (parts.last().isEmpty()) { if (parts.size == 1) return false; parts.removeAt(parts.size - 1) }
        val last = parts.last()
        if (last.isNotEmpty() && last.all { it.isAsciiDigit() }) return true
        return (last.startsWith("0x") || last.startsWith("0X")) && last.substring(2).all { it in HEXDIGITS }
    }
    private const val HEXDIGITS = "0123456789abcdefABCDEF"

    private fun ipv4Number(p: String): BigInteger {
        if (p.isEmpty()) throw Fail()
        var s = p; var radix = 10
        if (s.length >= 2 && (s.startsWith("0x") || s.startsWith("0X"))) { s = s.substring(2); radix = 16 }
        else if (s.length >= 2 && s.startsWith("0")) { s = s.substring(1); radix = 8 }
        if (s.isEmpty()) return BigInteger.ZERO
        return try { BigInteger(s, radix) } catch (_: NumberFormatException) { throw Fail() }
    }

    private fun ipv4(h: String): String {
        val parts = h.split('.').toMutableList()
        if (parts.last().isEmpty() && parts.size > 1) parts.removeAt(parts.size - 1)
        if (parts.size > 4) throw Fail()
        val nums = parts.map(::ipv4Number)
        for (n in nums.dropLast(1)) if (n > 255.toBigInteger()) throw Fail()
        if (nums.last() >= 256.toBigInteger().pow(5 - nums.size)) throw Fail()
        var v = nums.last().toLong()
        for ((k, n) in nums.dropLast(1).withIndex()) v += n.toLong() shl (8 * (3 - k))
        return "${(v shr 24) and 255}.${(v shr 16) and 255}.${(v shr 8) and 255}.${v and 255}"
    }

    /** WHATWG IPv6 parser. */
    private fun ipv6(s: String): IntArray {
        val a = IntArray(8)
        var piece = 0
        var compress = -1
        var i = 0
        if (s.startsWith(":")) { if (!s.startsWith("::")) throw Fail(); i = 2; piece = 1; compress = 1 }
        while (i < s.length) {
            if (piece == 8) throw Fail()
            if (s[i] == ':') { if (compress != -1) throw Fail(); i++; piece++; compress = piece; continue }
            var value = 0; var len = 0
            while (len < 4 && i < s.length && s[i] in HEXDIGITS) { value = value * 16 + Character.digit(s[i], 16); i++; len++ }
            if (i < s.length && s[i] == '.') {
                if (len == 0) throw Fail()
                i -= len
                if (piece > 6) throw Fail()
                var seen = 0
                while (i < s.length) {
                    var v4 = -1
                    if (seen > 0) { if (s[i] == '.' && seen < 4) i++ else throw Fail() }
                    if (i >= s.length || !s[i].isAsciiDigit()) throw Fail()
                    while (i < s.length && s[i].isAsciiDigit()) {
                        val n = s[i] - '0'
                        v4 = when (v4) { -1 -> n; 0 -> throw Fail(); else -> v4 * 10 + n }
                        if (v4 > 255) throw Fail()
                        i++
                    }
                    a[piece] = a[piece] * 0x100 + v4
                    seen++
                    if (seen == 2 || seen == 4) piece++
                }
                if (seen != 4) throw Fail()
                break
            } else if (i < s.length && s[i] == ':') { i++; if (i >= s.length) throw Fail() }
            else if (i < s.length) throw Fail()
            a[piece] = value
            piece++
        }
        if (compress != -1) {
            var swaps = piece - compress
            piece = 7
            while (piece != 0 && swaps > 0) {
                val t = a[piece]; a[piece] = a[compress + swaps - 1]; a[compress + swaps - 1] = t
                piece--; swaps--
            }
        } else if (piece != 8) throw Fail()
        return a
    }

    private fun ipv6Text(a: IntArray): String {
        var best = -1; var bestLen = 1
        var k = 0
        while (k < 8) {
            if (a[k] == 0) {
                var j = k
                while (j < 8 && a[j] == 0) j++
                if (j - k > bestLen) { best = k; bestLen = j - k }
                k = j
            } else k++
        }
        val sb = StringBuilder()
        var ignore0 = false
        for (p in 0 until 8) {
            if (ignore0 && a[p] == 0) continue
            ignore0 = false
            if (best == p) { sb.append(if (p == 0) "::" else ":"); ignore0 = true; continue }
            sb.append(Integer.toHexString(a[p]))
            if (p != 7) sb.append(':')
        }
        return sb.toString()
    }
}
