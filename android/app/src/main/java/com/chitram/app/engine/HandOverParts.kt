package com.chitram.app.engine

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * Engine 3 hand-over sources on the device (Node providers/types/jsonSourceDelegate.js over
 * providers/types/linked.js and lib/mmhub/linkedResolver.js). A source is one when it writes
 * `delegate`: an embed page lists other services, and each listed service that the app can
 * resolve is handed over to that service's own resolver (engine record or built-in), by the
 * servers table in the settings section the record names.
 *
 *   delegate.url { movie, tv }      the embed page address: {base} {tmdb} {imdb} {season} {episode} {key}
 *   delegate.handTo [ids]           the services a listed link may be handed to (the table's extractor names)
 *   delegate.directoryOf id         the table entry whose hosts may hold a directory page (page variables
 *                                   FinalID, idType, myKey, api_url, player_base)
 *   delegate.directoryPlayer origin  the directory's player origin when its page names no player_base;
 *                                   absent: that helper step is skipped (the answer is partial)
 *   find.catalogueLink              { page, server, keyParam?, settings } the catalogue page that lists this
 *                                   server's link; settings = the config section with the page's settings
 *   pageProof.listedMarker          { pattern } matched only when the site lists the title
 *
 * Such a source is run whole by [HandOverRun]; this file checks it. Every key is listed: a key not
 * listed here is refused. No server names here.
 */
object HandOverParts {
    private val TOP = setOf("engine", "accepts", "base", "find", "pageProof", "delegate")
    private val DELEGATE_KEYS = setOf("url", "on", "handTo", "directoryOf", "directoryPlayer")
    /** delegate.directoryPlayer: an https origin, no port, path or credentials (as Node DIRECTORY_PLAYER). */
    private val DIRECTORY_PLAYER = Regex("^https://[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$")
    private val LINK_KEYS = setOf("page", "server", "keyParam", "settings")
    private val PLACEHOLDERS = setOf("base", "tmdb", "imdb", "season", "episode", "key")
    private val KEY_PARAM = Regex("^[A-Za-z0-9_]{1,20}$")
    private val NAME = Regex("^[a-z][a-z0-9_-]{0,39}$")
    private val TOKEN = Regex("\\{([^{}]*)\\}")

    private fun obj(v: JsonElement?) = v as? JsonObject
    private fun str(v: JsonElement?): String? = (v as? JsonPrimitive)?.takeIf { it.isString }?.content

    /** True when [source] is a hand-over source: [HandOverRun] runs it. */
    fun runs(source: JsonObject): Boolean = obj(source["delegate"]) != null

    /** The placeholders a template uses, or null when one is unknown. */
    fun placeholders(t: String): List<String>? {
        val names = TOKEN.findAll(t).map { it.groupValues[1] }.toList()
        return if (names.all { it in PLACEHOLDERS }) names.distinct() else null
    }

    /** Checks a hand-over [source] (engine 3). [err] is SourceSpec's checker. */
    fun check(source: JsonObject, err: (String, String) -> Unit) {
        for (k in source.keys) if (k !in TOP) err("source.$k", "not with a hand-over source on the device")
        val accepts = obj(source["accepts"])
        if (accepts == null) err("source.accepts", "required")
        if (Grammar.httpsUrl(str(source["base"])) == null) err("source.base", "https only")
        val d = obj(source["delegate"])!!
        for (k in d.keys) if (k !in DELEGATE_KEYS) err("source.delegate.$k", "unknown field")
        if (d.containsKey("on") && str(d["on"]) != "server") err("source.delegate.on", "'server' or absent")
        var usesKey = false
        val u = obj(d["url"])
        if (u == null) err("source.delegate.url", "an object { movie, tv } of templates")
        else {
            for (k in u.keys) if (k !in setOf("movie", "tv")) err("source.delegate.url.$k", "unknown field")
            for (t in listOf("movie", "tv")) {
                val v = u[t] ?: continue
                val s = str(v)
                if (s == null || s.isEmpty() || s.length > 300) { err("source.delegate.url.$t", "a template of up to 300 characters"); continue }
                val names = placeholders(s)
                if (names == null) { err("source.delegate.url.$t", "unknown placeholder"); continue }
                if ("key" in names) usesKey = true
                if (!s.startsWith("{base}") && !s.startsWith("https://")) err("source.delegate.url.$t", "starts with {base} or https://")
            }
            if (str(u["movie"]) == null) err("source.delegate.url.movie", "required: a template")
            if (accepts?.get("tv") == JsonPrimitive(true) && str(u["tv"]) == null) err("source.delegate.url.tv", "required: accepts.tv is true")
        }
        val handTo = d["handTo"] as? JsonArray
        if (handTo == null || handTo.size !in 1..8 || handTo.any { str(it)?.let(NAME::matches) != true }) err("source.delegate.handTo", "1 to 8 service ids")
        if (d.containsKey("directoryOf") && str(d["directoryOf"])?.let(NAME::matches) != true) err("source.delegate.directoryOf", "a service id")
        if (d.containsKey("directoryPlayer") && str(d["directoryPlayer"])?.let(DIRECTORY_PLAYER::matches) != true) err("source.delegate.directoryPlayer", "an https origin")
        val find = obj(source["find"])
        if (find != null) for (k in find.keys) if (k != "catalogueLink") err("source.find.$k", "not with a hand-over source on the device")
        val link = obj(find?.get("catalogueLink"))
        if (link == null) err("source.find.catalogueLink", "required with delegate")
        else {
            for (k in link.keys) if (k !in LINK_KEYS) err("source.find.catalogueLink.$k", "unknown field")
            if (str(link["page"])?.let(NAME::matches) != true) err("source.find.catalogueLink.page", "a page name")
            val server = str(link["server"])
            if (server == null || server.isEmpty() || server.length > 200 || runCatching { Regex(server, RegexOption.IGNORE_CASE) }.isFailure) err("source.find.catalogueLink.server", "a pattern of 1 to 200 characters")
            if (link.containsKey("keyParam") && str(link["keyParam"])?.let(KEY_PARAM::matches) != true) err("source.find.catalogueLink.keyParam", "a query field name")
            if (usesKey && !link.containsKey("keyParam")) err("source.find.catalogueLink.keyParam", "required: delegate.url uses {key}")
            if (str(link["settings"])?.let(NAME::matches) != true) err("source.find.catalogueLink.settings", "the config section of the page's settings")
        }
        val proof = obj(source["pageProof"])
        if (proof != null) for (k in proof.keys) if (k != "listedMarker") err("source.pageProof.$k", "not with a hand-over source on the device")
        obj(proof?.get("listedMarker"))?.let { m ->
            for (k in m.keys) if (k != "pattern") err("source.pageProof.listedMarker.$k", "unknown field")
            val p = str(m["pattern"])
            if (p == null || p.isEmpty() || p.length > 300 || placeholders(p) == null) err("source.pageProof.listedMarker.pattern", "a pattern of 1 to 300 characters")
            else if (runCatching { Regex(HandOverRun.fillPattern(p, mapOf("base" to "https://a.example", "tmdb" to "1", "imdb" to "tt1", "season" to "1", "episode" to "1", "key" to "k"))) }.isFailure)
                err("source.pageProof.listedMarker.pattern", "not a pattern")
        }
    }
}
