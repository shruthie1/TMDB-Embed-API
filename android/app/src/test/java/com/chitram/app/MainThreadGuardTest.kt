package com.chitram.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Static guard (2026-12-20): a known-blocking call must not sit directly in a coroutine
 * launched on Main. Main starters: viewModelScope / lifecycleScope launch or async with no
 * dispatcher, LaunchedEffect, produceState. Blocks inside withContext(Dispatchers.IO or
 * Default) or runInterruptible(Dispatchers.IO) are skipped. Calls one function deep are
 * not followed: this is a cheap net, not a proof. StrictMode (debug) and the play event's
 * freezeMs (release) catch the rest; see AGENTS.md "How to find main-thread stalls".
 *
 * A new hit fails the test. If the site is really safe, add "File.kt: <trimmed line>"
 * to [allowed] with the reason.
 */
class MainThreadGuardTest {
    private val root = listOf(File("src/main/java/com/chitram/app"), File("app/src/main/java/com/chitram/app")).first { it.isDirectory }

    /** Known-safe sites. Empty today: keep each entry justified. */
    private val allowed = emptySet<String>()

    private val starters = Regex("""(?:viewModelScope|lifecycleScope)\.(?:launch|async)\s*(\([^)]*\))?\s*\{|LaunchedEffect\s*\([^)]*\)\s*\{|produceState\s*(?:<[^>]*>)?\s*\([^)]*\)\s*\{""")
    private val offMain = Regex("""(?:withContext|runInterruptible)\s*\([^)]*Dispatchers\.(?:IO|Default)[^)]*\)\s*\{""")
    private val blocking = listOf(Regex("""\.execute\(\)"""), Regex("""\brunBlocking\b"""), Regex("""\bThread\.sleep\s*\("""))

    /** Index just past the brace that closes the one at [open]. */
    private fun close(s: String, open: Int): Int {
        var depth = 0
        var i = open
        while (i < s.length) {
            when (s[i]) { '{' -> depth++; '}' -> if (--depth == 0) return i + 1 }
            i++
        }
        return s.length
    }

    /** [body] with every off-Main block blanked (newlines kept for line numbers). */
    private fun dropOffMain(body: String): String {
        val sb = StringBuilder(body)
        var from = 0
        while (true) {
            val m = offMain.find(sb, from) ?: break
            val end = close(sb.toString(), m.range.last)
            for (i in m.range.first until end) if (sb[i] != '\n') sb.setCharAt(i, ' ')
            from = end
        }
        return sb.toString()
    }

    /** Whole-line // comments and /* */ blocks; a trailing // is kept (it may be a url in a string). */
    private fun stripComments(s: String) =
        s.replace(Regex("""(?s)/\*.*?\*/""")) { m -> m.value.replace(Regex("[^\n]"), " ") }
            .replace(Regex("""(?m)^\s*//.*$"""), "")

    internal fun hits(name: String, text: String): List<String> {
        val src = stripComments(text)
        val out = ArrayList<String>()
        for (m in starters.findAll(src)) {
            val args = m.groupValues.getOrNull(1).orEmpty()
            if (args.contains("Dispatchers.IO") || args.contains("Dispatchers.Default")) continue
            val open = m.range.last
            val end = close(src, open)
            val body = dropOffMain(src.substring(open, end))
            for (re in blocking) for (b in re.findAll(body)) {
                val abs = open + b.range.first
                val line = src.lineSequence().drop(src.substring(0, abs).count { it == '\n' }).first().trim()
                out += "$name: $line"
            }
        }
        return out.distinct()
    }

    @Test fun noBlockingCallDirectlyInAMainCoroutine() {
        val files = root.walkTopDown().filter { it.isFile && it.extension == "kt" }.toList()
        assertTrue("source tree not found", files.size > 50)
        val found = files.flatMap { hits(it.name, it.readText()) }.filterNot { it in allowed }
        assertEquals("blocking call on Main (wrap it in withContext(Dispatchers.IO), or allow-list it with a reason)", emptyList<String>(), found)
    }

    @Test fun theGuardCatchesTheShapesItClaims() {
        val bad = """
            class X : ViewModel() {
                fun a() { viewModelScope.launch { client.newCall(r).execute().use { } } }
                fun b() { viewModelScope.async { Thread.sleep(10) } }
                @Composable fun C() { LaunchedEffect(k) { runBlocking { } } }
            }
        """.trimIndent()
        assertEquals(3, hits("Bad.kt", bad).size)
        val ok = """
            class Y : ViewModel() {
                fun a() { viewModelScope.launch { val t = withContext(Dispatchers.IO) { call.execute() } } }
                fun b() { viewModelScope.launch(Dispatchers.IO) { Thread.sleep(10) } }
                fun c() { viewModelScope.launch { runInterruptible(Dispatchers.IO) { c.execute() } } }
                // viewModelScope.launch { x.execute() } in a comment
                fun d() { thread { Thread.sleep(5) } }
            }
        """.trimIndent()
        assertEquals(emptyList<String>(), hits("Ok.kt", ok))
    }
}
