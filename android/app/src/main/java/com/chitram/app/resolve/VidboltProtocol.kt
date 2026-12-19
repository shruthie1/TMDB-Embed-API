package com.chitram.app.resolve

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import java.net.URI

/** Public embed protocol. Tokens belong only to this resolve, never to media rows or a cache. */
internal object VidboltProtocol {
    fun token(html: String): String? {
        val value = Regex("""\bwindow\.__vbTok\s*=\s*("(?:[^"\\]|\\.)*")""").find(html)?.groupValues?.get(1) ?: return null
        return runCatching { (Json.parseToJsonElement(value) as? JsonPrimitive)?.contentOrNull }.getOrNull()
            ?.takeIf { it.isNotEmpty() && it.length <= 4096 && it.none { c -> c <= ' ' || c == '\u007f' } }
    }

    fun embedHeaders(ua: String, page: String): Map<String, String> {
        val uri = URI(page)
        return mapOf("User-Agent" to ua, "Referer" to "${uri.scheme}://${uri.rawAuthority}/",
            "Sec-Fetch-Dest" to "iframe", "Sec-Fetch-Mode" to "navigate", "Sec-Fetch-Site" to "same-origin")
    }

    fun resolveHeaders(ua: String, page: String, token: String?): Map<String, String> =
        mapOf("User-Agent" to ua, "Referer" to page, "Accept" to "*/*", "Accept-Language" to "en-US,en;q=0.9",
            "Sec-Fetch-Dest" to "empty", "Sec-Fetch-Mode" to "cors", "Sec-Fetch-Site" to "same-origin") +
            if (token == null) emptyMap() else mapOf("X-VB-Token" to token)
}
