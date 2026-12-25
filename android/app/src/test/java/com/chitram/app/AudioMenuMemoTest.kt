package com.chitram.app

import com.chitram.app.data.Source
import com.chitram.app.player.AudioMenuMemo
import com.chitram.app.player.LoadingModel
import com.chitram.app.player.MenuItem
import com.chitram.app.player.PlayerVm
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Fire TV 1.2.99 (2026-12-25, Leo 949229): the controls' top chip (PlayerVm.audioLabel) rebuilt the
 * whole Audio sheet on every recomposition, twice a second from the position tick; Main was inside
 * it when it waited 1372 ms on the GC (12:13:18.568). The sheet is now rebuilt only when its inputs change.
 */
class AudioMenuMemoTest {
    private val list: List<Source> = LeoList.merged()
    private val cur = list.first()
    private val tracks = Any()

    private fun sheet(sources: List<Source>, c: Source?, unnamed: String?, curLang: String?): List<MenuItem> =
        PlayerVm.audioMenu(emptyList(), sources, c, unnamed, curLang)

    @Test fun sameInputsSameSheet() {
        val memo = AudioMenuMemo()
        var built = 0
        fun ask(t: Any = tracks, s: List<Source> = list, c: Source? = cur, u: String? = "Telugu", l: String? = "Telugu") =
            memo.get(t, s, c, u, l) { built++; sheet(s, c, u, l) }
        val first = ask()
        repeat(22) { assertSame(first, ask()) } // 11 s of position ticks
        assertEquals(1, built)
        assertEquals(sheet(list, cur, "Telugu", "Telugu"), first)
        ask(t = Any()); assertEquals(2, built)                      // new Tracks (a pick, a new stream)
        ask(t = Any().also { }); assertEquals(3, built)
        val t2 = Any(); ask(t = t2); ask(t = t2, s = list.toList()); assertEquals(5, built) // a new list, even if equal
        ask(t = t2, s = list.toList().also { }, c = list[1]); assertEquals(6, built)
        val s3 = list.toList(); ask(t = t2, s = s3, u = "Hindi"); ask(t = t2, s = s3, u = "Hindi", l = "Hindi"); assertEquals(8, built)
        assertEquals(sheet(s3, cur, "Hindi", "Hindi"), ask(t = t2, s = s3, u = "Hindi", l = "Hindi"))
        assertEquals(8, built)
    }

    @Test fun playerVmAsksTheMemo() {
        val vm = File("src/main/java/com/chitram/app/player/PlayerVm.kt").readText()
        val body = vm.substringAfter("fun audioItems(): List<MenuItem>").substringBefore("fun audioLabel(): String?")
        assertTrue("audioItems goes through AudioMenuMemo", body.contains("audioMemo.get(tracks, sources,"))
    }
}
