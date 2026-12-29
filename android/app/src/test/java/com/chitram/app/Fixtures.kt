package com.chitram.app

import java.io.File

/**
 * Resets what a served resolve-config sets for the whole JVM beside EngineRecords (ResolveConfigStore:
 * ProviderRecords and Lift). A test that serves a config calls it in its @After.
 */
fun servedStateReset() {
    com.chitram.app.engine.EngineRecords.use(null)
    com.chitram.app.data.ProviderRecords.resetToShipped()
    com.chitram.app.data.Lift.use(emptyMap())
}

object Fixtures {
    fun read(name: String): String =
        requireNotNull(javaClass.classLoader!!.getResource("fixtures/$name")) { "missing fixture $name" }.readText()
}

/**
 * Main source text for source-text guard tests. [rel] is relative to src/main/.
 * Gradle runs unit tests from android/app; an IDE may run them from android/.
 */
object SourceText {
    fun read(rel: String): String =
        listOf(File("src/main/$rel"), File("app/src/main/$rel")).first { it.exists() }.readText()

    /** A file under java/com/chitram/app/. */
    fun app(rel: String): String = read("java/com/chitram/app/$rel")
}
