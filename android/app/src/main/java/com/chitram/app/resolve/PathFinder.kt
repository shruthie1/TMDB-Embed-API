package com.chitram.app.resolve

import okhttp3.Headers
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.IOException
import java.util.concurrent.atomic.AtomicInteger

/**
 * A gate step failed with a "path" signature on a live site (client self-heal spec 2.2):
 * the step's address looks renamed. [field] is the config field behind the step.
 */
class PathStepException(step: String, code: Int, detail: String, val field: String) : StepException(step, code, detail)

/** One path failure, for [RepairRunner]: the title that failed and the values it failed with. */
data class PathFailure(
    val provider: String, val step: String, val field: String, val code: Int,
    val base: String, val type: String, val id: Long, val season: Int, val episode: Int,
    /** Every repairable field's value at the failure. */
    val values: Map<String, String>,
    val at: Long,
)

/**
 * Spec 2.2 and 3.2: what a failed response says. Only `path` may start a repair; the
 * never-trigger cases (rate limit, challenge, down, clock) are checked first, from the
 * response already fetched (no added request).
 */
object RepairTrigger {
    const val PATH = "path"; const val BLOCKED = "blocked"; const val RATE = "rate"; const val DOWN = "down"
    const val EMPTY = "empty"; const val DRIFT = "drift"; const val OFFLINE = "offline"; const val CLOCK = "clock"; const val OTHER = "other"

    /** Server twins: lib/selfheal/needs.js CAPTCHA_RE, classify.js BLOCKED_RE. */
    private val CHALLENGE = Regex("""Just a moment|turnstile|captcha|hcaptcha|cf-chl""", RegexOption.IGNORE_CASE)
    /** VaplayerResolver rateLimited, the site's "rate limit" text. */
    private val RATE_TEXT = Regex("""rate.?limit|rateLimited""", RegexOption.IGNORE_CASE)
    /** The Next.js not-found page. */
    private val NOT_FOUND_PAGE = Regex("""This page could not be found|NEXT_HTTP_ERROR_FALLBACK;404|NEXT_NOT_FOUND""")
    const val CLOCK_SKEW_MS = 5 * 60 * 1000L

    /**
     * [step]: `session`, `media`, `encrypt` (mapple) or `va_src`, `generate` (vaplayer).
     * [now]: the device clock, compared with the response's Date header.
     */
    fun classify(step: String, code: Int, headers: Headers, body: String, now: Long): String {
        if (code == 429 || headers["Retry-After"] != null || RATE_TEXT.containsMatchIn(body.take(4000))) return RATE
        if (headers["cf-mitigated"] != null || CHALLENGE.containsMatchIn(body.take(20_000))) return BLOCKED
        if (code == 0 || code >= 500) return DOWN
        val date = headers.getDate("Date")?.time
        if (date != null && kotlin.math.abs(date - now) > CLOCK_SKEW_MS) return CLOCK
        val json = headers["Content-Type"]?.contains("application/json", true) == true
        val notFoundPage = NOT_FOUND_PAGE.containsMatchIn(body)
        return when (step) {
            "session" -> if (code in setOf(403, 404, 405) && (json || notFoundPage)) PATH else OTHER
            "encrypt" -> if (code == 404 || code == 405 || (code == 403 && json)) PATH else OTHER
            "media", "va_src", "generate" -> if (code == 404 || code == 405) PATH else OTHER
            else -> OTHER
        }
    }

    /** Spec 3.2 `fail` for a `provider` event: step, HTTP code (0 = none), class. Null when nothing is known. */
    data class Fail(val step: String, val code: Int, val cls: String)

    private val STEPS = listOf(
        "session rejected" to "media", "media-session" to "media", "session" to "session", "watch" to "watch",
        "encrypt" to "encrypt", "front" to "encrypt", "master" to "master", "va_src" to "va_src", "generate" to "generate",
        "player" to "player", "api" to "api", "pow" to "media",
    )

    fun failOf(e: Throwable?, offline: Boolean = false): Fail? {
        val se = e as? StepException ?: return if (offline) Fail("api", 0, OFFLINE) else null
        val words = se.step.substringAfter(' ', "")
        val step = STEPS.firstOrNull { words.startsWith(it.first) }?.second ?: "api"
        val cls = when {
            offline -> OFFLINE
            se is PathStepException -> PATH
            se is ShapeDriftException -> DRIFT
            se.code == 429 || se is ProviderThrottled -> RATE
            se.code == 403 && se.message.orEmpty().contains("captcha", true) -> BLOCKED
            se.code == 0 || se.code >= 500 -> DOWN
            else -> OTHER
        }
        return Fail(step, se.code, cls)
    }
}

/**
 * Finds a provider's renamed paths in the site's own page scripts (spec 2.3). Runs off
 * the play path. The caller passes a client that already counts requests ([Budget]).
 */
class PathFinder(private val http: OkHttpClient, private val userAgent: String, private val budget: Budget) {

    /** Per-field ranking rule (spec 2.3 step 5). */
    data class FieldRule(
        val field: String,
        /** Constant-name words: every word of one group must be in the name. */
        val nameGroups: List<List<String>>,
        /** Constant-name words that rule the name out. */
        val nameNot: List<String> = emptyList(),
        /** Fallback words in the path. */
        val pathWords: List<String>,
    )

    sealed interface Result {
        /** The failing field's current value is still in the scripts: not a rename (rate limit, block). */
        data class NotRenamed(val dpl: String?, val field: String) : Result
        /** Targets and their ranked candidates (each list may be empty). */
        data class Found(val dpl: String?, val targets: Map<String, List<String>>) : Result
        data class Failed(val dpl: String?, val why: String) : Result
    }

    /** Request, byte and time caps for one attempt (spec 2.6: 45 requests, 4 MB, 60 s). */
    class Budget(val maxRequests: Int = 45, val maxBytes: Long = 4L * 1024 * 1024, val maxMs: Long = 60_000) {
        val requests = AtomicInteger()
        @Volatile var bytes = 0L
        /** An interceptor that refuses the request past [maxRequests]. */
        val interceptor = Interceptor { chain ->
            if (requests.incrementAndGet() > maxRequests) throw BudgetSpent("request cap $maxRequests")
            chain.proceed(chain.request())
        }
    }

    class BudgetSpent(why: String) : IOException("repair budget: $why")

    /**
     * [watchUrl]: the failing title's watch page. [current]: every script-repairable field's
     * current value. [failing]: the field whose step failed.
     */
    suspend fun find(watchUrl: String, current: Map<String, String>, failing: String, rules: List<FieldRule>, base: String,
                     /** True: stop after the watch page for this deployment id ([SAME_DPL]). */
                     skipDpl: (String?) -> Boolean = { false }): Result {
        val page = http.fetch(Request.Builder().url(watchUrl).header("User-Agent", userAgent).build())
        if (!page.ok || !page.body.contains("<script", true)) return Result.Failed(null, "watch HTTP ${page.code}")
        budget.bytes += page.body.length
        val dpl = dplOf(page.body)
        if (skipDpl(dpl)) return Result.Failed(dpl, SAME_DPL)
        return scan(page.body, dpl, current, failing, rules, base) { url ->
            val r = http.fetch(Request.Builder().url(url).header("User-Agent", userAgent).header("Referer", "$base/").build())
            if (!r.ok) null else r.body
        }
    }

    /** The scan over already-fetched HTML; [fetchScript] gets one script body (null: skip it). */
    internal suspend fun scan(html: String, dpl: String?, current: Map<String, String>, failing: String, rules: List<FieldRule>, base: String,
                              fetchScript: suspend (String) -> String?): Result {
        val seen = LinkedHashSet<String>()
        val names = HashMap<String, String>()
        val texts = StringBuilder(html)
        fun absorb(text: String) { literals(text).forEach { seen += it }; names.putAll(namedConstants(text)) }
        absorb(html)
        val scripts = scriptUrls(html, base)
        val known = current.values.toSet()
        fun hits(v: String) = texts.contains("\"$v\"") || texts.contains("'$v'") || texts.contains("`$v")
        fun done(): Boolean {
            // Every field: either its literal was seen (not a target) or it has a candidate.
            return rules.all { r -> val v = current[r.field] ?: return@all true; hits(v) || rank(r, seen, names, known).isNotEmpty() }
        }
        val t0 = System.currentTimeMillis()
        for (u in scripts) {
            if (done()) break
            if (System.currentTimeMillis() - t0 > budget.maxMs) return Result.Failed(dpl, "time cap ${budget.maxMs}ms")
            if (budget.bytes > budget.maxBytes) return Result.Failed(dpl, "byte cap ${budget.maxBytes}")
            val body = fetchScript(u) ?: continue
            budget.bytes += body.length
            texts.append('\n').append(body)
            absorb(body)
        }
        current[failing]?.let { if (hits(it)) return Result.NotRenamed(dpl, failing) }
        val targets = LinkedHashMap<String, List<String>>()
        for (r in rules) {
            val v = current[r.field] ?: continue
            if (hits(v)) continue
            targets[r.field] = rank(r, seen, names, known)
        }
        return Result.Found(dpl, targets)
    }

    companion object {
        const val MAX_SCRIPTS = 40
        const val SAME_DPL = "same dpl failed before"
        /** Spec 2.3 step 4. */
        private val LITERAL = Regex("""["'`](/api/[a-z0-9][a-z0-9/_-]{0,58})["'`]""")
        val CANDIDATE = Regex("""^/api/[a-z0-9][a-z0-9/_-]{0,58}$""")
        /** `"UI_BOOTSTRAP_PATH",0,"/api/ui/bootstrap"` (turbopack exports) or `UI_BOOTSTRAP_PATH = "/api/..."`. */
        private val NAMED = listOf(
            Regex("""["']([A-Z][A-Z0-9_]*)["']\s*,\s*\d+\s*,\s*["'](/api/[a-z0-9][a-z0-9/_-]{0,58})["']"""),
            Regex("""\b([A-Z][A-Z0-9_]*)\s*[:=]\s*["'](/api/[a-z0-9][a-z0-9/_-]{0,58})["']"""),
        )
        private val SRC = Regex("""<script[^>]+src=["']([^"']+)["']""", RegexOption.IGNORE_CASE)
        private val CHUNK = Regex("""(?:https?://[^"'\s\\]+)?/_next/static/chunks/[A-Za-z0-9_./-]+\.js(?:\?[^"'\s\\]*)?""")
        private val DPL = Regex("""[?&]dpl=([A-Za-z0-9_-]{4,64})|data-dpl(?:-id)?=["']([A-Za-z0-9_-]{4,64})""")
        /** Spec 2.3 step 5 exclusions: other site features, never a target. */
        private val NON_TARGET = listOf("/api/action-session", "/api/turnstile-config", "/api/verify-turnstile", "/api/register-rate-limit", "/api/socket", "/api/tmdb-key")
        private val NON_TARGET_PREFIX = listOf("/api/mapple/", "/api/ui/assets/")

        val MAPPLE_RULES = listOf(
            FieldRule("sessionPath", listOf(listOf("BOOTSTRAP"), listOf("SESSION"), listOf("TOKEN")), nameNot = listOf("MEDIA", "ACTION"), pathWords = listOf("bootstrap", "session", "token")),
            FieldRule("encryptPath", listOf(listOf("PREPARE"), listOf("ENCRYPT"), listOf("SIGN")), pathWords = listOf("prepare", "encrypt", "sign")),
            FieldRule("mediaSessionPath", listOf(listOf("MEDIA", "SESSION")), pathWords = listOf("media-session", "media/session", "playback")),
        )

        fun dplOf(html: String): String? = DPL.find(html)?.let { m -> m.groupValues[1].ifEmpty { m.groupValues[2] } }

        fun literals(text: String): Set<String> = LITERAL.findAll(text).map { it.groupValues[1] }.toCollection(LinkedHashSet())

        /** path -> constant name. */
        fun namedConstants(text: String): Map<String, String> {
            val out = LinkedHashMap<String, String>()
            for (re in NAMED) for (m in re.findAll(text)) out.putIfAbsent(m.groupValues[2], m.groupValues[1])
            return out
        }

        /** Same-origin script urls in page order: `<script src>` then chunk references. At most [MAX_SCRIPTS]. */
        fun scriptUrls(html: String, base: String): List<String> {
            val origin = originOf(base) ?: return emptyList()
            val raw = SRC.findAll(html).map { it.groupValues[1] } + CHUNK.findAll(html).map { it.value }
            return raw.mapNotNull { resolveAgainst("$origin/", it.replace("&amp;", "&")) }
                .filter { originOf(it) == origin && it.toHttpUrlOrNull()?.encodedPath?.endsWith(".js") == true }
                .distinctBy { it.toHttpUrlOrNull()?.encodedPath }
                .take(MAX_SCRIPTS).toList()
        }

        private fun excluded(v: String) = v in NON_TARGET || NON_TARGET_PREFIX.any { v.startsWith(it) }

        /** At most 3 candidates: named constant first, then path words, in first-seen order. */
        fun rank(rule: FieldRule, seen: Collection<String>, names: Map<String, String>, inUse: Set<String>): List<String> {
            fun nameScore(v: String): Int {
                val n = names[v] ?: return 0
                if (!n.endsWith("PATH") && !n.endsWith("URL") && !n.endsWith("ENDPOINT")) return 0
                if (rule.nameNot.any { n.contains(it) }) return 0
                return if (rule.nameGroups.any { g -> g.all { n.contains(it) } }) 2 else 0
            }
            fun pathScore(v: String) = if (rule.pathWords.any { v.contains(it) }) 1 else 0
            return seen.asSequence()
                .filter { CANDIDATE.matches(it) && it !in inUse && !excluded(it) }
                .map { it to maxOf(nameScore(it), pathScore(it)) }
                .filter { it.second > 0 }
                .sortedByDescending { it.second } // stable: first-seen order inside a score
                .map { it.first }.take(3).toList()
        }
    }
}
