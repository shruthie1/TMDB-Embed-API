package com.chitram.app.engine

import com.chitram.app.engine.parts.LengthRule
import com.chitram.app.engine.parts.MasterRow
import com.chitram.app.engine.parts.lengthVerdict
import com.chitram.app.resolve.Resolved
import com.chitram.app.resolve.fetch
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.FormBody
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import java.util.Base64
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

/**
 * What a hand-over gave: the service's rows, or why there are none. [partial]: the service
 * answered with some of its work missing (Node rows.upstreamError or timedOut).
 */
class HandOverAnswer(val rows: List<Resolved>, val partial: Boolean = false, val notListed: Boolean = false, val titleEmpty: Boolean = false)

/**
 * Runs a hand-over source (checked by [HandOverParts]): twin of Node providers/types/linked.js
 * resolveTitle over lib/mmhub/linkedResolver.js resolveLinked, lib/mmhub/gdDirectory.js and
 * lib/mmhub/embedded.js, with the catalogue page of lib/mmhub/page.js readOnce. The services a
 * page lists are handed to [EngineDeps.handOver]: the app's own resolver for that service.
 *
 * Not ported (server only, no row can depend on it in one run): the catalogue page's site-move
 * repair (redirect adoption and the publisher page) and its 6 h / 7 day caches.
 */
class HandOverRun(base0: OkHttpClient, private val deps: EngineDeps) {
    /** Third-party pages and directories: read only through the engine guard (https, public address, bounded body). */
    private val base: OkHttpClient = JsonSourceEngine.guarded(base0)
    private class Facts(val base: String, val key: String?)
    private class Link(val url: String, val platform: String?, val kind: String)
    private class Answer(val status: Int, val text: String, val location: String?, val retryAfter: String?)
    private class Ran(val rows: List<Resolved>? = null, val notListed: Boolean = false, val partial: Boolean = false, val error: Exception? = null, val unlisted: Boolean = false)
    private class Throttled(msg: String, val retryAfterSec: Long?) : Exception(msg)
    private class BudgetSpent : Exception("Linked source budget spent")
    private class Found(val status: String, val serverUrl: String? = null, val reason: String? = null, val path: String? = null)

    private fun str(v: JsonElement?): String? = (v as? JsonPrimitive)?.takeIf { it.isString }?.content
    private fun obj(v: JsonElement?) = v as? JsonObject

    suspend fun resolve(rec: EngineRecord, t: EngineTitle): EngineResult {
        val tag = "[${rec.id}]"
        return try { resolveTitle(rec, t) } catch (e: CancellationException) { throw e } catch (e: Throttled) {
            EngineResult.Failed(429, true, e.retryAfterSec?.let { it * 1000 }, e.message ?: "rate limited", e)
        } catch (e: Exception) {
            android.util.Log.i("Chitram", "$tag hand-over failed: ${e.message}")
            EngineResult.Failed(null, false, null, e.message ?: e.javaClass.simpleName, e)
        }
    }

    private suspend fun resolveTitle(rec: EngineRecord, t: EngineTitle): EngineResult {
        val src = rec.source
        val d = obj(src["delegate"])!!
        val link = obj(obj(src["find"])?.get("catalogueLink"))!!
        val templates = obj(d["url"])!!
        val tpl = str(templates[if (t.type == "tv") "tv" else "movie"]) ?: return EngineResult.NotListed()
        val keyParam = str(link["keyParam"])
        val marker = str(obj(obj(src["pageProof"])?.get("listedMarker"))?.get("pattern"))
        val label = rec.label
        val deadline = deps.now() + BUDGET_MS
        val clock = Clock(deadline)
        val needsImdb = templates.values.any { v -> str(v)?.let { HandOverParts.placeholders(it) }.orEmpty().contains("imdb") }
        var facts = memory[rec.id] ?: Facts(str(src["base"])!!.trimEnd('/'), null)
        var pageUsed = false
        var imdb: String? = null
        fun remember(url: String): Boolean {
            val u = url.toHttpUrlOrNull()?.takeIf { it.scheme == "https" && it.username.isEmpty() && it.password.isEmpty() } ?: return false
            val origin = "https://${u.host}${if (u.port != 443) ":${u.port}" else ""}"
            val next = Facts(origin, keyParam?.let { u.queryParameter(it)?.takeIf(String::isNotEmpty) } ?: facts.key)
            val changed = next.base != facts.base || next.key != facts.key
            facts = next
            memory[rec.id] = next
            return changed
        }
        val settings = str(link["settings"])!!
        val page = CataloguePage(settings, clock)
        suspend fun ask(): Found { pageUsed = true; return page.server(t, str(link["server"])!!) }
        fun unavailable(f: Found) = Exception("$label: catalog lookup unavailable${f.reason?.let { ": $it" } ?: ""}")

        var start: String? = null
        if ("key" in HandOverParts.placeholders(tpl).orEmpty() && facts.key == null) {
            val f = ask()
            if (f.status == "unavailable") throw unavailable(f)
            if (f.status != "listed") return EngineResult.NotListed("catalogue: ${f.status}")
            remember(f.serverUrl!!)
            start = f.serverUrl
        }
        if (needsImdb) imdb = runCatching { deps.imdbOf(t.type, t.tmdbId) }.onFailure { if (it is CancellationException) throw it }.getOrNull()
        if (start == null) start = fill(tpl, mapOf("base" to facts.base, "tmdb" to t.tmdbId.toString(), "imdb" to imdb,
            "season" to t.season.takeIf { it > 0 }?.toString(), "episode" to t.episode.takeIf { it > 0 }?.toString(), "key" to facts.key))
        if (start == null) {
            val f = ask()
            if (f.status == "unavailable") throw unavailable(f)
            if (f.status != "listed") return EngineResult.NotListed("catalogue: ${f.status}")
            remember(f.serverUrl!!)
            start = f.serverUrl
        }
        val walk = Walk(rec, t, label, clock, imdb)
        suspend fun run(url: String): Ran {
            var seed: String? = null
            var unlisted = false
            if (marker != null) {
                try {
                    val r = clock.read(url, mapOf("User-Agent" to UA, "Referer" to originOf(url) + "/"), STEP_MS)
                    if (r.status == 200) {
                        seed = r.text
                        val p = fillPattern(marker, mapOf("base" to facts.base, "tmdb" to t.tmdbId.toString(), "imdb" to (imdb ?: "none"),
                            "season" to t.season.toString(), "episode" to t.episode.toString(), "key" to (facts.key ?: "none")))
                        unlisted = !Regex(p).containsMatchIn(seed)
                    }
                } catch (e: CancellationException) { throw e } catch (e: Exception) {
                    if (clock.spent()) throw e
                    return Ran(error = e)
                }
            }
            return try { walk.linked(url, seed).let { Ran(rows = it.first, notListed = it.second, partial = it.third, unlisted = unlisted) } }
            catch (e: CancellationException) { throw e } catch (e: Exception) { Ran(error = e, unlisted = unlisted) }
        }
        fun answered(o: Ran) = o.rows != null && (o.rows.isNotEmpty() || o.notListed)
        fun final(o: Ran): EngineResult {
            o.error?.let { throw it }
            val rows = o.rows.orEmpty()
            if (rows.isEmpty()) return if (o.notListed) EngineResult.NotListed("listed services: not listed") else EngineResult.Rows(emptyList())
            return EngineResult.Rows(if (o.partial) rows.map { it.copy(incomplete = true) } else rows)
        }
        fun stop(o: Ran) = clock.spent() || o.error is Throttled

        var out = run(start)
        if (answered(out) || stop(out)) return final(out)
        if (out.unlisted) return EngineResult.NotListed("the embed page lists no title-specific server")
        if (pageUsed) return final(out)
        val f = try { ask() } catch (e: CancellationException) { throw e } catch (e: Exception) { if (clock.spent()) return final(out); Found("unavailable", reason = e.message) }
        if (f.status == "not_listed" || f.status == "no_server") return EngineResult.NotListed("catalogue: ${f.status}")
        if (f.status == "listed" && remember(f.serverUrl!!)) out = run(f.serverUrl)
        return final(out)
    }

    /** The run's deadline and its reads (redirects returned as data, as Node fetchPublic). */
    private inner class Clock(val deadline: Long) {
        fun spent() = deps.now() >= deadline
        /** Node runConfig.remaining: throws once the deadline passed. */
        fun left(stepMs: Long): Long { val l = deadline - deps.now(); if (l <= 0) throw BudgetSpent(); return maxOf(1, minOf(stepMs, l)) }
        suspend fun read(url: String, headers: Map<String, String>, stepMs: Long, post: Map<String, String>? = null): Answer {
            val http = base.newBuilder().followRedirects(false).followSslRedirects(false).callTimeout(left(stepMs), TimeUnit.MILLISECONDS).build()
            val b = Request.Builder().url(url)
            for ((k, v) in headers) b.header(k, v)
            if (post != null) b.post(FormBody.Builder().apply { for ((k, v) in post) add(k, v) }.build())
            val r = http.fetch(b.build())
            return Answer(r.code, r.body, r.headers["Location"], r.headers["Retry-After"])
        }
    }

    /** One page walk (Node resolveLinked). */
    private inner class Walk(val rec: EngineRecord, val t: EngineTitle, val display: String, val clock: Clock, val imdb: String?) {
        private val src = rec.source
        private val d = obj(src["delegate"])!!
        private val handTo = (d["handTo"] as? JsonArray).orEmpty().mapNotNull { str(it) }.toSet()
        private val section = str(obj(obj(src["find"])?.get("catalogueLink"))?.get("settings"))!!
        private val table = servers(section)
        /** The servers table this app ships (Node page.DEFAULTS.servers): its owners are matched first. */
        private val builtIn = servers(section, deps.builtInConfig)
        private val directoryHosts = str(d["directoryOf"])?.let { id -> table.filter { it.extractor == id }.flatMap { it.hosts }.toSet() }.orEmpty()

        suspend fun linked(start: String, seedText: String?): Triple<List<Resolved>, Boolean, Boolean> {
            val errors = ArrayList<String>()
            val seen = HashSet<String>(); val services = HashSet<String>(); val urls = HashSet<String>()
            val out = ArrayList<Resolved>(); val empty = ArrayList<String>()
            val headers = mapOf("User-Agent" to UA, "Referer" to originOf(start) + "/")

            suspend fun visit(raw: String, depth: Int, text: String? = null) {
                val url = raw.toHttpUrlOrNull()?.newBuilder()?.fragment(null)?.build()?.toString() ?: return
                if (depth > 4 || seen.size >= 8 || url in seen) return
                seen += url
                clock.left(STEP_MS)
                var body = text
                if (body == null) {
                    val r = clock.read(url, headers, STEP_MS)
                    quota(r)?.let { throw it }
                    if (r.status in 300..399 && r.location != null) { resolveAgainst(url, r.location)?.let { visit(it, depth + 1) }; return }
                    if (r.status != 200) { errors += "linked-http-${r.status}"; return }
                    body = r.text
                }
                if (body.trimStart().startsWith("#EXTM3U")) {
                    val row = MasterRow.row(body, url, rec.id, display, headers)?.let { r -> r.copy(languages = r.audio.mapNotNull { a -> a.language?.let(Grammar::canonicalLanguage) }.distinct()) }
                    if (row != null && t.type == "movie") {
                        val minutes = runCatching { withTimeoutOrNull(clock.left(BUDGET_MS)) { deps.runtimeMinutes(t.tmdbId) } }.onFailure { if (it is CancellationException) throw it }.getOrNull()
                        if (minutes != null && minutes > 0 && runtimeMismatch(body, url, minutes, headers)) { errors += "runtime-mismatch"; return }
                    }
                    if (row != null && url !in urls) { urls += url; out += row }
                    return
                }
                val content = body + "\n" + Embedded.unpack(body)
                for (l in Embedded.mediaLinks(content, url)) { if (l in urls) continue; visit(l, depth + 1) }
                val pageHost = url.toHttpUrlOrNull()!!.host.lowercase()
                val hasFinalId = Regex("\\bFinalID\\s*=").containsMatchIn(content)
                val dir = if (pageHost in directoryHosts && hasFinalId) Directory(clock, headers, t, imdb, display, str(d["directoryPlayer"])).links(content, url) else Pair(emptyList(), false)
                if (dir.second) errors += "directory-partial"
                val listed = dir.first + Embedded.serverItems(content, url) + Embedded.embedLinks(content, url)
                val known = listed.filter { serviceFor(it.url, it.platform) != null }
                val candidates = known + listed.filter { serviceFor(it.url, it.platform) == null }
                for (l in candidates.take(16)) {
                    val lu = l.url.toHttpUrlOrNull() ?: continue
                    val sameOrigin = originOf(l.url) == originOf(url)
                    val sameProxy = sameOrigin && PROXYISH.containsMatchIn(lu.encodedPath)
                    val service = serviceFor(l.url, l.platform)
                    if (sameProxy && l.url != url) { visit(l.url, depth + 1); continue }
                    if (service != null) {
                        if (!services.add(service)) continue
                        val a = try {
                            withTimeoutOrNull(clock.left(BUDGET_MS)) { deps.handOver(service, t) } ?: throw BudgetSpent()
                        } catch (e: CancellationException) { throw e } catch (e: Exception) { errors += "$service: ${(e.message ?: e.javaClass.simpleName).take(80)}"; continue }
                        if (a.partial) errors += "$service-partial"
                        else if (a.rows.isEmpty()) empty += "$service: ${if (a.notListed) "not listed" else if (a.titleEmpty) "title empty" else "no rows"}"
                        val childLabel = "$display / ${com.chitram.app.data.ProviderRecords.label(service) ?: service}"
                        for (row in a.rows) if (row.url.isNotEmpty() && row.url !in urls) { urls += row.url; out += child(row, childLabel) }
                    } else if ((l.kind == "embed" || sameOrigin && PROXYISH.containsMatchIn(lu.encodedPath)) && !ASSET.containsMatchIn(lu.encodedPath)) {
                        try { visit(l.url, depth + 1) } catch (e: CancellationException) { throw e } catch (e: Throttled) { throw e } catch (e: BudgetSpent) { throw e } catch (e: Exception) { errors += "linked-page" }
                    }
                }
            }
            try { visit(start, 0, seedText) } catch (e: CancellationException) { throw e } catch (e: Exception) {
                if (out.isEmpty()) throw e
                errors += "discovery-incomplete"
            }
            val why = (errors + empty).distinct().joinToString(", ").take(240)
            if (out.isEmpty() && errors.isEmpty() && empty.isNotEmpty())
                return Triple(emptyList(), empty.all { Regex(": (not listed|title empty)$").containsMatchIn(it) }, false)
            if (out.isEmpty()) throw Exception("$display: no supported playable sources in published embed${if (why.isNotEmpty()) " ($why)" else ""}")
            if (errors.isNotEmpty()) android.util.Log.i("Chitram", "[${rec.id}] some linked services failed: ${errors.distinct().joinToString(", ").take(300)}")
            return Triple(out, false, errors.isNotEmpty())
        }

        /** Node taggedChild: the child's own languages stay; only a row with none reads them from its audio tags. */
        private fun child(row: Resolved, label: String): Resolved {
            val tagged = row.audio.mapNotNull { a -> a.language?.let(Grammar::canonicalLanguage) }.distinct()
            val base = row.copy(provider = rec.id, label = label)
            return if (row.languages.isNotEmpty() || tagged.isEmpty()) base else base.copy(languages = tagged, audioTagsOnly = true)
        }

        /**
         * Node serviceFor: the table entry for the link's host, then its stated name; only services in handTo.
         * Engine 3 SPEC 10 R21: the built-in table's owner (host, then name) first; a served entry may add a
         * host none of them matches, never take one over.
         */
        private fun serviceFor(url: String, platform: String?): String? {
            val host = url.toHttpUrlOrNull()?.host?.lowercase() ?: return null
            fun owner(list: List<Server>): String? {
                val pool = list.filter { it.extractor != null && it.extractor in handTo }
                val hit = pool.firstOrNull { host in it.hosts } ?: pool.firstOrNull { e -> e.name != null && runCatching { Regex(e.name, RegexOption.IGNORE_CASE).containsMatchIn(platform.orEmpty()) }.getOrDefault(false) }
                return hit?.extractor
            }
            return owner(builtIn) ?: owner(table)
        }

        /** Node masterRow.runtimeCheck with the oneLevel rule: true only on a measured mismatch. */
        private suspend fun runtimeMismatch(master: String, url: String, minutes: Int, headers: Map<String, String>): Boolean {
            val smallest = levelsBestFirst(master, url).lastOrNull() ?: return false
            return try {
                val r = clock.read(smallest, headers, STEP_MS)
                if (r.status !in 200..299) return false
                val secs = EXTINF.findAll(r.text).sumOf { it.groupValues[1].toDoubleOrNull() ?: 0.0 }
                secs > 0 && lengthVerdict(LengthRule.oneLevel, minutes, secs) == com.chitram.app.player.PlayPolicy.Runtime.MISMATCH
            } catch (e: CancellationException) { throw e } catch (e: Exception) { false }
        }
    }

    private fun levelsBestFirst(text: String, base: String): List<String> {
        val lines = text.split(Regex("\r?\n"))
        val out = ArrayList<Triple<String?, Int, Long>>()
        for ((i, raw) in lines.withIndex()) {
            val line = raw.trim()
            if (!line.startsWith("#EXT-X-STREAM-INF:")) continue
            val a = com.chitram.app.resolve.Hls.attrs(line)
            val uri = lines.drop(i + 1).map { it.trim() }.firstOrNull { it.isNotEmpty() && !it.startsWith("#") }
            val res = a["RESOLUTION"].orEmpty()
            out += Triple(uri?.let { resolveAgainst(base, it) }, if ('x' in res) res.substringAfter('x').toIntOrNull() ?: 0 else 0, a["BANDWIDTH"]?.toDoubleOrNull()?.toLong() ?: 0)
        }
        return out.sortedWith(compareByDescending<Triple<String?, Int, Long>> { it.second }.thenByDescending { it.third }).mapNotNull { it.first }
    }

    /** Node upstreamFailure.quotaError for a failed answer: a quota page or a throttle. */
    private fun quota(r: Answer): Throttled? {
        val ok = r.status in 200..299
        val text = if (ok) "" else r.text.take(65536)
        val isQuota = QUOTA.containsMatchIn(text)
        if (!isQuota && r.status != 429 && !THROTTLE.containsMatchIn(text)) return null
        val secs = r.retryAfter?.trim()?.toLongOrNull()?.takeIf { it > 0 } ?: if (isQuota) 3600 else 900
        return Throttled(if (isQuota) "upstream quota reached" else "upstream rate limited", secs)
    }

    // ---- the servers table and the catalogue page (Node lib/mmhub/page.js readOnce) --------

    private class Server(val name: String?, val hosts: List<String>, val extractor: String?)

    private fun servers(section: String, read: (String, String) -> JsonElement? = deps.config): List<Server> = (read(section, "servers") as? JsonArray).orEmpty().mapNotNull { e ->
        val o = e as? JsonObject ?: return@mapNotNull null
        Server(str(o["name"]), (o["hosts"] as? JsonArray).orEmpty().mapNotNull { str(it)?.lowercase() }, str(o["extractor"]))
    }

    private inner class CataloguePage(val section: String, val clock: Clock) {
        private fun field(k: String) = deps.config(section, k)
        private fun list(k: String) = (field(k) as? JsonArray).orEmpty().mapNotNull { str(it) }
        private val configured = str(field("site"))?.trimEnd('/')
        /** The configured site, or the origin it proved it moved to (kept while the configured value stays). */
        private val site = movedSites[section]?.takeIf { it.first == configured }?.second ?: configured

        private suspend fun get(url: String): String? {
            var tries = 3
            while (true) {
                val r = try { clock.read(url, mapOf("user-agent" to PAGE_UA), PAGE_STEP_MS) }
                catch (e: CancellationException) { throw e } catch (e: java.net.SocketException) {
                    if (tries-- > 0 && e.message.orEmpty().contains("reset", true) && !clock.spent()) { kotlinx.coroutines.delay(100); continue }
                    throw SiteError(e.message.orEmpty().take(80))
                } catch (e: BudgetSpent) { throw e } catch (e: Exception) { throw SiteError(e.message.orEmpty().take(80)) }
                if (r.status in 200..299) return r.text
                if (r.status == 404 || r.status == 410) return null
                val move = com.chitram.app.resolve.RedirectMove.candidate(url, r.status, r.location)
                throw SiteError(move?.let { com.chitram.app.resolve.RedirectMove.describe(it) } ?: "HTTP ${r.status}", move?.origin)
            }
        }

        suspend fun server(t: EngineTitle, pattern: String): Found {
            val read = try { readOnce(t) } catch (e: SiteError) {
                // Node page.js heal 1: the site's own same-brand redirect, one hop, adopted only when the
                // title is proven there (listed, with servers that name our id). A candidate's redirect is not followed.
                val to = e.moveTo?.takeIf { it != site } ?: return Found("unavailable", reason = e.message)
                val moved = try { readOnce(t, to) } catch (e2: SiteError) { null }
                if (moved?.first == null || moved.second.isEmpty()) return Found("unavailable", reason = e.message)
                if (configured != null) movedSites[section] = configured to to
                android.util.Log.i("Chitram", "[handover] site moved ${site?.toHttpUrlOrNull()?.host} -> ${to.toHttpUrlOrNull()?.host} via redirect (title ${t.tmdbId} proven)")
                moved
            } ?: return Found("unavailable")
            if (read.first == null) return Found("not_listed")
            val re = runCatching { Regex(pattern, RegexOption.IGNORE_CASE) }.getOrNull() ?: throw Exception("link finder: bad server pattern")
            val hit = read.second.firstOrNull { re.containsMatchIn(it.first) } ?: return Found("no_server", path = read.first)
            return Found("listed", serverUrl = hit.second, path = read.first)
        }

        /** (path, servers) for a listed title, (null, []) when not listed, null when unknown (no name). */
        private suspend fun readOnce(t: EngineTitle, at: String? = site): Pair<String?, List<Pair<String, String>>>? {
            val s = at ?: throw SiteError("no site")
            val series = t.type != "movie"
            fun pagePath(p: String) = if (series) p + (str(field("episodePath")) ?: "").replace("{s}", t.season.coerceAtLeast(1).toString()).replace("{e}", t.episode.coerceAtLeast(1).toString()) else p
            val name = runCatching { deps.titleInfo(t.type, t.tmdbId)?.first }.onFailure { if (it is CancellationException) throw it }.getOrNull()?.takeIf { it.isNotBlank() } ?: return null
            val queries = ArrayList(searchQueries(name).map { it to name })
            runCatching { deps.otherTitle(t.type, t.tmdbId) }.onFailure { if (it is CancellationException) throw it }.getOrNull()?.takeIf { it.isNotBlank() }?.let { other ->
                searchQueries(other).firstOrNull()?.takeIf { q -> queries.none { it.first == q } }?.let { queries += it to other }
            }
            val tried = HashSet<String>()
            val max = (field("maxCandidates") as? JsonPrimitive)?.content?.toIntOrNull()?.takeIf { it > 0 } ?: 3
            for ((query, want) in queries) {
                val q = java.net.URLEncoder.encode(query, "UTF-8").replace("+", "%20")
                var cands: List<String>? = null
                str(field("jsonSearchPath"))?.let { p -> get(s + p.replace("{q}", q))?.let { cands = jsonCandidates(it, series) } }
                if (cands == null) {
                    val page = get(s + (str(field("searchPath")) ?: "/search?q={q}").replace("{q}", q)) ?: throw SiteError("Search endpoint unavailable")
                    cands = searchCandidates(page, want, series)
                }
                for (p in cands!!.filter { it !in tried }.take(max)) {
                    tried += p
                    val html = get(s + pagePath(p)) ?: continue
                    val parsed = parseServers(html) ?: continue
                    if (!provesId(parsed, t.tmdbId)) continue
                    return pagePath(p) to parsed
                }
            }
            return null to emptyList()
        }

        private fun parseServers(html: String): List<Pair<String, String>>? {
            for (pat in list("watchConfigPatterns")) {
                val m = runCatching { Regex(pat).find(html) }.getOrNull() ?: continue
                val brace = html.indexOf('{', m.range.last).takeIf { it >= 0 } ?: continue
                val o = objectAt(html, brace) ?: continue
                for (p in list("serverListPaths")) {
                    val l = p.split('.').fold(o as JsonElement?) { a, k -> (a as? JsonObject)?.get(k) } as? JsonArray ?: continue
                    val servers = l.mapNotNull { x -> val xo = x as? JsonObject; val n = str(xo?.get("name")); val u = str(xo?.get("url")); if (n != null && u != null) n.trim() to u else null }
                    if (servers.isNotEmpty()) return servers
                }
            }
            return null
        }

        private fun searchCandidates(html: String, title: String, series: Boolean): List<String> {
            val want = if (series) "/series/" else "/movie/"
            val seen = LinkedHashSet<String>()
            for (src in list("titleLinkPatterns")) {
                val re = runCatching { Regex(src, RegexOption.IGNORE_CASE) }.getOrNull() ?: continue
                re.findAll(html).forEach { m -> m.groupValues.getOrNull(1)?.takeIf { it.startsWith(want) }?.let { seen += it } }
                if (seen.isNotEmpty()) break
            }
            val slug = slugify(title)
            fun slugOf(p: String) = p.split('/')[2].replace(Regex("-\\d+$"), "")
            fun rank(p: String) = if (slugOf(p) == slug) 0 else if (slugOf(p).startsWith("$slug-")) 1 else 2
            return seen.sortedBy { rank(it) }
        }
    }

    /** A catalogue site failure; [moveTo] is a same-brand redirect origin to try once (RedirectMove). */
    private class SiteError(m: String, val moveTo: String? = null) : Exception(m)

    /** Node gdDirectory.links: the directory page's fallback links and its mirrors. */
    /** [player]: the record's delegate.directoryPlayer, used when the page names no player_base. */
    private inner class Directory(val clock: Clock, val headers: Map<String, String>, val t: EngineTitle, val imdb: String?, val display: String, val player: String?) {
        suspend fun links(html: String, page: String): Pair<List<Link>, Boolean> {
            val vars = variables(html)
            val fallbacks = templates(html, vars)
            val out = ArrayList(fallbacks)
            var partial = false
            fun partial(e: Exception): Pair<List<Link>, Boolean> { if (out.isEmpty()) throw e; return out to true }
            val idType = vars["idType"]
            if (vars["FinalID"] == null || idType !in setOf("imdbid", "tmdbid")) return fallbacks to false
            if (idType == "tmdbid" && t.tmdbId.toString() != vars["FinalID"]) throw Exception("$display title identity mismatch")
            if (idType == "imdbid" && (imdb == null || imdb != vars["FinalID"])) throw Exception("$display IMDb identity not verified: page ${vars["FinalID"]}, TMDB ${imdb ?: "none"}")
            val apiBase = directoryOrigin(vars["api_url"], originOf(page)) ?: return partial(Exception("$display directory host URL unavailable"))
            val ep = (apiBase + if (t.type == "movie") "/mymovieapi" else "/myseriesapi").toHttpUrlOrNull()!!.newBuilder()
                .addQueryParameter(idType!!, vars["FinalID"]).addQueryParameter("key", vars["myKey"] ?: "")
            if (t.type != "movie") ep.addQueryParameter("season", t.season.toString()).addQueryParameter("epname", t.episode.toString())
            val r = try { clock.read(ep.build().toString(), headers, STEP_MS) } catch (e: CancellationException) { throw e } catch (e: Exception) { return partial(e) }
            quota(r)?.let { return partial(it) }
            if (r.status != 200) return partial(Exception("$display directory HTTP ${r.status}"))
            val data = runCatching { Json.parseToJsonElement(r.text) }.getOrNull() ?: return partial(Exception("$display directory format unavailable"))
            for (item in fileList(data).take(3)) {
                val io = item as? JsonObject
                val slug = listOf("fileslug", "slug", "file_slug", "id").firstNotNullOfOrNull { k -> (io?.get(k) as? JsonPrimitive)?.content?.takeIf { it.isNotEmpty() && it != "null" } } ?: continue
                // The page's player_base, else the record's directoryPlayer; neither: the helper step is skipped
                // (the page's own links stay, the answer is partial), never a fixed host (Node gdDirectory.links).
                if (vars["player_base"].isNullOrBlank() && player.isNullOrBlank()) { partial = true; break }
                val player = directoryOrigin(vars["player_base"], this.player) ?: return partial(Exception("$display directory host URL unavailable"))
                val form = mapOf("sid" to slug, "UserFavSite" to "", "currentDomain" to "[\"${apiBase.toHttpUrlOrNull()!!.host}\",\"${player.toHttpUrlOrNull()!!.host}\"]")
                try {
                    val h = clock.read("$player/embedhelper2.php", headers + mapOf("Content-Type" to "application/x-www-form-urlencoded", "Referer" to page), STEP_MS, post = form)
                    quota(h)?.let { return partial(it) }
                    if (h.status != 200) { partial = true; continue }
                    val reply = runCatching { Json.parseToJsonElement(h.text) as? JsonObject }.getOrNull()
                    if (reply == null) partial = true else out += mirrors(reply)
                } catch (e: CancellationException) { throw e } catch (e: Throttled) { return partial(e) } catch (e: BudgetSpent) { return partial(e) } catch (e: Exception) { partial = true }
            }
            return out.distinctByLast().take(16) to partial
        }

        private fun variables(html: String): Map<String, String> {
            val out = HashMap<String, String>()
            for (n in listOf("FinalID", "idType", "myKey", "player_base", "api_url", "season", "episode", "epname")) {
                val m = Regex("\\b(?:let|var|const)\\s+$n\\s*=\\s*").find(html) ?: continue
                val at = m.range.last + 1
                val s = Embedded.stringAt(html, at)
                if (s != null) out[n] = s.first else Regex("^\\d+").find(html.substring(at))?.let { out[n] = it.value }
            }
            return out
        }

        private fun closeBracket(h: String, open: Int): Int { var d = 0; for (i in open until h.length) { if (h[i] == '[') d++ else if (h[i] == ']' && --d == 0) return i + 1 }; return -1 }
        private fun activeList(h: String, idType: String?): IntRange? {
            val m = Regex("\\bidType\\s*===\\s*[\"'](imdbid|tmdbid)[\"']\\s*\\?\\s*").find(h) ?: return null
            if (idType == null) return null
            val aS = m.range.last + 1; if (h.getOrNull(aS) != '[') return null
            val aE = closeBracket(h, aS); if (aE < 0) return null
            val colon = Regex("^\\s*:\\s*").find(h.substring(aE)) ?: return null
            val bS = aE + colon.value.length; if (h.getOrNull(bS) != '[') return null
            val bE = closeBracket(h, bS); if (bE < 0) return null
            return if (m.groupValues[1] == idType) aS until aE else bS until bE
        }
        private fun templates(h: String, vars: Map<String, String>): List<Link> {
            val span = activeList(h, vars["idType"])
            val out = ArrayList<Link>()
            for (m in Regex("\\blink\\s*:\\s*`([^`]+)`").findAll(h)) {
                if (span != null && m.range.first !in span) continue
                val ls = h.lastIndexOf('\n', m.range.first) + 1
                if (Regex("^\\s*//").containsMatchIn(h.substring(ls, m.range.first))) continue
                val url = m.groupValues[1].replace(Regex("\\$\\{([A-Za-z_][A-Za-z0-9_]*)\\}")) { x -> vars[x.groupValues[1]] ?: x.value }
                if ("\${" !in url && Regex("^https?://").containsMatchIn(url)) out += Link(url, null, "embed")
            }
            return out
        }
        private fun fileList(v: JsonElement): List<JsonElement> {
            if (v is JsonArray) return v
            val o = v as? JsonObject ?: return emptyList()
            for (k in listOf("data", "files", "results", "sources")) (o[k] as? JsonArray)?.let { return it }
            return emptyList()
        }
        private fun decodeCodes(v: JsonElement?): JsonObject {
            (v as? JsonObject)?.let { return it }
            val s = str(v)?.takeIf { it.length <= 512000 } ?: return JsonObject(emptyMap())
            for (x in listOf(s, runCatching { String(Base64.getMimeDecoder().decode(s), Charsets.UTF_8) }.getOrDefault(""))) {
                runCatching { Json.parseToJsonElement(x) as? JsonObject }.getOrNull()?.let { return it }
            }
            return JsonObject(emptyMap())
        }
        private fun mirrors(reply: JsonObject): List<Link> {
            val sources = reply["sources"] as? JsonObject ?: return emptyList()
            val codes = decodeCodes(reply["mresult"])
            val out = ArrayList<Link>()
            for ((k, raw) in sources) {
                val site = str(raw) ?: (raw as? JsonObject)?.let { o -> str(o["siteUrl"]) ?: str(o["site_url"]) ?: str(o["url"]) } ?: continue
                val code = codes[k]
                val cs = str(code)
                val url = when {
                    cs != null && Regex("^https?://").containsMatchIn(cs) -> cs
                    cs != null -> if ("{id}" in site) site.replace("{id}", java.net.URLEncoder.encode(cs, "UTF-8").replace("+", "%20")) else site + cs
                    code is JsonObject && str(code["url"]) != null -> str(code["url"])!!
                    else -> site
                }
                if (Regex("^https?://").containsMatchIn(url)) out += Link(url, null, "embed")
            }
            return out
        }
        /** Node directoryOrigin: a bare DNS name or an https origin; no credentials, paths or ports. */
        private fun directoryOrigin(value: String?, fallback: String?): String? {
            val raw = (value?.takeIf { it.isNotBlank() } ?: fallback ?: "").trim()
            val u = (if ("://" in raw) raw else "https://$raw").toHttpUrlOrNull() ?: return null
            if (u.scheme != "https" || u.username.isNotEmpty() || u.password.isNotEmpty() || u.port != 443) return null
            return "https://${u.host}"
        }
    }

    private fun List<Link>.distinctByLast(): List<Link> {
        val m = LinkedHashMap<String, Link>()
        for (l in this) m[l.url] = l
        return m.values.toList()
    }

    /** Data-only parsers for published embed pages (Node lib/mmhub/embedded.js). No script runs. */
    private object Embedded {
        private const val LIMIT = 1024 * 1024
        private const val ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"

        fun stringAt(text: String, at: Int): Pair<String, Int>? {
            val q = text.getOrNull(at) ?: return null
            if (q != '\'' && q != '"') return null
            val v = StringBuilder()
            var i = at + 1
            while (i < text.length && v.length <= LIMIT) {
                val c = text[i]
                if (c == q) return v.toString() to i + 1
                if (c != '\\') { v.append(c); i++; continue }
                val e = text.getOrNull(++i) ?: return null
                if (e == 'u' || e == 'x') {
                    val n = if (e == 'u') 4 else 2
                    val h = text.substring(minOf(i + 1, text.length), minOf(i + 1 + n, text.length))
                    if (!Regex("^[a-fA-F0-9]{$n}$").matches(h)) return null
                    v.append(h.toInt(16).toChar()); i += n
                } else v.append(when (e) { 'n' -> '\n'; 'r' -> '\r'; 't' -> '\t'; 'b' -> '\b'; 'f' -> '\u000c'; else -> e })
                i++
            }
            return null
        }

        private fun token(n0: Int, radix: Int): String { var n = n0; val sb = StringBuilder(); do { sb.insert(0, ALPHABET[n % radix]); n /= radix } while (n > 0); return sb.toString() }

        fun unpack(text: String): String {
            if (text.length > LIMIT) throw Exception("Packed source too large")
            val chunks = ArrayList<String>()
            for (m in Regex("\\}\\s*\\(\\s*(?=['\"])").findAll(text)) {
                if (chunks.size >= 8) break
                var pos = m.range.last + 1
                val payload = stringAt(text, pos) ?: continue
                pos = payload.second
                val nums = Regex("^\\s*,\\s*(\\d+)\\s*,\\s*(\\d+)\\s*,\\s*").find(text.substring(pos)) ?: continue
                val radix = nums.groupValues[1].toInt(); val count = nums.groupValues[2].toInt()
                if (radix < 2 || radix > 62 || count > 5000) throw Exception("Packed dictionary bounds")
                pos += nums.value.length
                val words = stringAt(text, pos) ?: continue
                pos = words.second
                if (!Regex("^\\s*\\.split\\(\\s*['\"]\\|['\"]\\s*\\)\\s*(?:,\\s*0\\s*,\\s*\\{\\s*\\}\\s*)?\\)").containsMatchIn(text.substring(pos))) continue
                val dict = words.first.split('|')
                if (dict.size > 5000) throw Exception("Packed dictionary too large")
                val map = HashMap<String, String>()
                for (i in 0 until count) dict.getOrNull(i)?.takeIf { it.isNotEmpty() }?.let { map[token(i, radix)] = it }
                var length = payload.first.length
                chunks += Regex("\\b[0-9A-Za-z]+\\b").replace(payload.first) { w ->
                    val v = map[w.value] ?: w.value
                    length += v.length - w.value.length
                    if (length > LIMIT) throw Exception("Packed expansion too large")
                    v
                }
            }
            return chunks.joinToString("\n")
        }

        private fun deescape(v: String) = v.replace(Regex("\\\\+u([a-fA-F0-9]{4})")) { it.groupValues[1].toInt(16).toChar().toString() }
            .replace(Regex("\\\\+/"), "/").replace("&amp;", "&")

        fun mediaLinks(text: String, base: String): List<String> {
            val s = deescape(text)
            val out = LinkedHashSet<String>()
            for (m in Regex("(?:https?://|/)[^\\s\"'<>\\\\]+?(?:\\.m3u8|/master\\.txt)(?:\\?[^\\s\"'<>\\\\]*)?", RegexOption.IGNORE_CASE).findAll(s)) {
                resolveAgainst(base, m.value)?.takeIf { it.startsWith("http://") || it.startsWith("https://") }?.let { out += it }
            }
            fun rank(u: String) = if ("/hls4/" in u) 0 else if ("/hls3/" in u) 1 else if ("/hls2/" in u) 2 else 3
            return out.sortedBy { rank(it) }
        }

        private class Tag(val name: String, val attrs: List<Pair<String, String>>)
        private val TAG = Regex("<([A-Za-z][A-Za-z0-9-]*)((?:\\s+[^\\s=/>]+(?:\\s*=\\s*(?:\"[^\"]*\"|'[^']*'|[^\\s>]+))?)*)\\s*/?>")
        private val ATTR = Regex("([^\\s=/>]+)(?:\\s*=\\s*(\"[^\"]*\"|'[^']*'|[^\\s>]+))?")
        private fun entities(v: String) = v.replace(Regex("&(amp|lt|gt|quot|apos|#39|#x27|#34);")) { m ->
            when (m.groupValues[1]) { "amp" -> "&"; "lt" -> "<"; "gt" -> ">"; "quot", "#34" -> "\""; else -> "'" } }
        private fun tags(html: String): List<Tag> {
            val noComments = html.replace(Regex("<!--[\\s\\S]*?-->"), "")
            val noScripts = noComments.replace(Regex("(<script\\b[^>]*>)[\\s\\S]*?</script>", RegexOption.IGNORE_CASE), "$1").replace(Regex("(<style\\b[^>]*>)[\\s\\S]*?</style>", RegexOption.IGNORE_CASE), "$1")
            return TAG.findAll(noScripts).map { m ->
                Tag(m.groupValues[1].lowercase(), ATTR.findAll(m.groupValues[2]).map { a ->
                    val raw = a.groupValues[2]
                    a.groupValues[1].lowercase() to entities(if (raw.length >= 2 && (raw[0] == '"' || raw[0] == '\'')) raw.substring(1, raw.length - 1) else raw)
                }.toList())
            }.toList()
        }
        private fun Tag.attr(n: String) = attrs.firstOrNull { it.first == n }?.second

        fun embedLinks(text: String, base: String): List<Link> {
            val out = LinkedHashMap<String, Link>()
            for (tag in tags(text)) for (f in listOf("src", "data-src", "data-link", "data-url", "href")) {
                val raw = tag.attr(f) ?: continue
                if (raw.isEmpty() || raw == "#" || Regex("^(?:javascript|data):", RegexOption.IGNORE_CASE).containsMatchIn(raw)) continue
                val u = resolveAgainst(base, raw.trim())?.toHttpUrlOrNull()?.newBuilder()?.fragment(null)?.build()?.toString() ?: continue
                out[u] = Link(u, tag.attr("data-platform"), if (tag.name in setOf("iframe", "video", "source") || f.startsWith("data-")) "embed" else "link")
            }
            return out.values.toList()
        }

        fun serverItems(text: String, base: String): List<Link> {
            val out = LinkedHashMap<String, Link>()
            for (tag in tags(text)) {
                val cls = tag.attr("class")?.split(Regex("\\s+")).orEmpty()
                val du = tag.attr("data-url") ?: continue
                if ("srv-item" !in cls) continue
                resolveAgainst(base, du)?.let { out[it] = Link(it, tag.attr("data-platform"), "link") }
            }
            for (m in Regex("switchServer\\(\\s*['\"]([^'\"]+)['\"]\\s*,\\s*['\"]([^'\"]+)['\"]").findAll(text)) {
                val u = resolveAgainst(base, "/proxy.php")?.toHttpUrlOrNull()?.newBuilder()?.addQueryParameter("p", m.groupValues[1])
                    ?.addQueryParameter("c", m.groupValues[2])?.addQueryParameter("noredirect", "1")?.build()?.toString() ?: continue
                out[u] = Link(u, m.groupValues[1], "link")
            }
            return out.values.take(8)
        }
    }

    companion object {
        /** Node linked ENGINE_DEFAULTS. */
        const val BUDGET_MS = 16_000L
        const val STEP_MS = 8_000L
        private const val PAGE_STEP_MS = 8_000L
        const val UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
        private const val PAGE_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36"
        private val PROXYISH = Regex("proxy|embed|player|stream", RegexOption.IGNORE_CASE)
        private val ASSET = Regex("\\.(?:js|css|png|jpe?g|gif|svg|webp|ico|woff2?)$", RegexOption.IGNORE_CASE)
        private val EXTINF = Regex("""#EXTINF:([\d.]+)""")
        private val QUOTA = Regex("\\bquota\\b|\\b(?:error|code)\\s*[:#]?\\s*1027\\b|owner has reached (?:their|the) plan limits|daily.{0,20}limit|limit.{0,10}exceed", RegexOption.IGNORE_CASE)
        private val THROTTLE = Regex("rate.?limit|throttl", RegexOption.IGNORE_CASE)
        /** What each record's page taught (base and key), in memory only (Node linked `memory`). */
        private val memory = ConcurrentHashMap<String, Facts>()
        /**
         * A settings section's catalogue site after a proven redirect move (Node page.js adopt via redirect),
         * in memory only: a later served or shipped value is not replaced, only read past while the app runs.
         */
        private val movedSites = ConcurrentHashMap<String, Pair<String, String>>()
        internal fun forget() { memory.clear(); movedSites.clear() }

        private fun originOf(url: String): String = url.toHttpUrlOrNull()?.let { "${it.scheme}://${it.host}${if (it.port != okhttp3.HttpUrl.defaultPort(it.scheme)) ":${it.port}" else ""}" } ?: ""
        private fun resolveAgainst(base: String, ref: String): String? = base.toHttpUrlOrNull()?.resolve(ref)?.toString()

        /** Node template.fill: null when a value is missing; values URL-encoded but {base}. */
        fun fill(t: String, values: Map<String, String?>): String? {
            var missing = false
            val out = Regex("\\{([^{}]*)\\}").replace(t) { m ->
                val n = m.groupValues[1]
                val v = values[n]
                if (v.isNullOrEmpty()) { missing = true; "" } else if (n == "base") v.trimEnd('/') else java.net.URLEncoder.encode(v, "UTF-8").replace("+", "%20")
            }
            return if (missing) null else out
        }

        /** Node template.fillPattern: values regex-escaped. */
        fun fillPattern(p: String, values: Map<String, String?>): String = Regex("\\{([^{}]*)\\}").replace(p) { m ->
            val v = values[m.groupValues[1]].orEmpty().let { if (m.groupValues[1] == "base") it.trimEnd('/') else it }
            v.replace(Regex("[.*+?^\${}()|\\[\\]\\\\]")) { "\\" + it.value }
        }

        private fun slugify(t: String) = java.text.Normalizer.normalize(t, java.text.Normalizer.Form.NFKD).replace(Regex("[\\u0300-\\u036f]"), "").lowercase()
            .replace("&", " and ").replace(Regex("[^a-z0-9]+"), "-").trim('-')

        /** Node page.searchQueries. */
        fun searchQueries(name: String): List<String> {
            fun clean(t: String) = t.replace(Regex("[^\\p{L}\\p{N}\\s]"), "").replace(Regex("\\s+"), " ").trim()
            val sep = Regex("\\s+[-\\u2013\\u2014|]\\s+|:\\s*")
            val out = arrayListOf(clean(name))
            val head = clean(name.split(sep).firstOrNull().orEmpty())
            if (head.isNotEmpty() && head != out[0]) out += head
            val parts = name.split(sep)
            if (parts.size > 1 && Regex("[\\p{L}\\p{N}][^\\p{L}\\p{N}\\s]+[\\p{L}\\p{N}]").containsMatchIn(parts[0])) {
                val tail = clean(parts.drop(1).joinToString(" "))
                if (tail.isNotEmpty() && tail !in out) out += tail
            }
            return out.filter { it.isNotEmpty() }
        }

        private fun jsonCandidates(text: String, series: Boolean): List<String>? {
            val j = runCatching { Json.parseToJsonElement(text) }.getOrNull() ?: return null
            val values = (j as? JsonArray) ?: ((j as? JsonObject)?.get("results") as? JsonArray) ?: return null
            val prefix = if (series) "/series/" else "/movie/"
            return values.mapNotNull { (it as? JsonObject)?.get("url")?.let { u -> (u as? JsonPrimitive)?.takeIf { p -> p.isString }?.content } }
                .filter { it.startsWith(prefix) && Regex("^/(?:movie|series)/[a-z0-9][a-z0-9-]*$", RegexOption.IGNORE_CASE).matches(it) }.distinct()
        }

        /** Node page.provesId with no IMDb id (the linked lookup asks by TMDB id only). */
        private fun provesId(servers: List<Pair<String, String>>, tmdbId: Long): Boolean {
            val id = tmdbId.toString()
            return servers.any { (_, u) -> val x = u.toHttpUrlOrNull() ?: return@any false
                x.pathSegments.contains(id) || x.queryParameterNames.any { n -> x.queryParameterValues(n).contains(id) } }
        }

        /** Node page.objectAt: the JSON object at [start], by brace matching; never evaluated. */
        private fun objectAt(s: String, start: Int): JsonObject? {
            var depth = 0; var inStr = false; var esc = false
            for (i in start until s.length) {
                val c = s[i]
                if (inStr) { if (esc) esc = false else if (c == '\\') esc = true else if (c == '"') inStr = false; continue }
                if (c == '"') inStr = true
                else if (c == '{') depth++
                else if (c == '}' && --depth == 0) return runCatching { Json.parseToJsonElement(s.substring(start, i + 1)) as? JsonObject }.getOrNull()
            }
            return null
        }
    }
}
