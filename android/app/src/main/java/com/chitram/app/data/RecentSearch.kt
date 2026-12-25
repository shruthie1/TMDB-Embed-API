package com.chitram.app.data

/** Recent searches, newest first, max 8 (web/lib/recent.js). */
class RecentSearchStore(private val kv: KeyValue) {
    private val KEY = "recent:v1"
    fun all(): List<String> = kv.get(KEY)?.split('\n')?.filter { it.isNotBlank() } ?: emptyList()
    fun add(q: String) {
        val t = q.trim()
        if (t.length < 2) return
        kv.put(KEY, (listOf(t) + all().filter { !it.equals(t, ignoreCase = true) }).take(MAX).joinToString("\n"))
    }
    fun clear() = kv.put(KEY, null)
    companion object { const val MAX = 8 }
}
