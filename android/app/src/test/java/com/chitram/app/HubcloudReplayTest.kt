package com.chitram.app

import org.junit.Assert.assertEquals
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.File

/**
 * HubCloud: the compiled HubcloudResolver against the served engine record (sealedPage hook,
 * public seal secrets), replayed from ~/.chitram-fixtures/wave1/hubcloud-* (no network, no VM).
 * The table goes to REPLAY-hubcloud.md at the worktree root (not committed). Skips without cassettes.
 * Mutated cassettes (~/.chitram-fixtures/wave1-mut) run in report mode only: CHITRAM_REPLAY_MUT=1.
 */
class HubcloudReplayTest {
    @Test fun compiledAgainstEngine() {
        val dir = Wave1Replay.fixturesDir()
        assumeTrue("no wave 1 cassettes", dir != null)
        val t = AppServersReplay.table("hubcloud", listOf(dir!!), "hubcloud-", AppServersReplay::runHubcloud)
        File(AppServersReplay.root, "REPLAY-hubcloud.md").writeText(t.markdown)
        println(t.markdown)
        assertEquals("a path threw", false, t.threw)
        assertEquals("engine asked our server", 0, t.vmAsked)
        assertEquals("lost rows, languages, subtitles, qualities or headers (REPLAY-hubcloud.md)", 0, t.lost)
    }

    @Test fun mutatedReport() {
        val mut = File(System.getProperty("user.home"), ".chitram-fixtures/wave1-mut")
        assumeTrue(System.getenv("CHITRAM_REPLAY_MUT") == "1" && mut.isDirectory)
        val t = AppServersReplay.table("hubcloud", listOf(mut), "hubcloud-", AppServersReplay::runHubcloud)
        File(AppServersReplay.root, "REPLAY-hubcloud-mut.md").writeText(t.markdown)
        println("[hubcloud-mut] lost ${t.lost}")
    }
}
