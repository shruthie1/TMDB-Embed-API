package com.chitram.app

import com.chitram.app.engine.EngineTitle
import com.chitram.app.engine.InlinePlaylists
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Review rev-app 7: the device playlist store is bounded by total size; the playlist being played is never evicted. */
class InlinePlaylistsTest {
    @org.junit.Before fun fresh() { InlinePlaylists.clear(); InlinePlaylists.now = System::currentTimeMillis }
    @After fun clear() { InlinePlaylists.clear(); InlinePlaylists.now = System::currentTimeMillis }

    private val line = "#EXTINF:6,\nhttps://seg.example.net/0123456789abcdef.ts\n"
    private fun playlist(chars: Int) = "#EXTM3U\n#EXT-X-TARGETDURATION:6\n" + line.repeat(chars / line.length) + "#EXT-X-ENDLIST\n"
    private fun put(id: Long, chars: Int, variant: String = "v1") =
        InlinePlaylists.urlFor("fx-inline", EngineTitle("movie", id), variant, "v[0-9]+", playlist(chars))!!

    @Test fun keptTextIsBoundedByTotalSize() {
        val urls = (1L..40L).map { put(it, 1_000_000) }
        val kept = urls.mapNotNull { InlinePlaylists.textOf(it) }
        val total = kept.sumOf { it.length.toLong() }
        assertTrue("kept $total chars in ${kept.size} texts", total <= InlinePlaylists.MAX_TOTAL_CHARS)
        assertNotNull("the newest text is kept", InlinePlaylists.textOf(urls.last()))
    }

    /**
     * Rev-app recheck 5: the player holds the playing title. A read of another title's text (a tag probe)
     * and six large texts after it must not evict it. Fails on the old store (the pointer was the text
     * read last) and with [InlinePlaylists.hold] made a no-op.
     */
    @Test fun thePlayingTextIsNeverEvicted() {
        val playing = put(1, 3_900_000)
        val variant = put(1, 3_900_000, "v2")
        InlinePlaylists.hold(listOf(playing))
        assertNotNull(InlinePlaylists.textOf(variant))
        assertNotNull("a probe reads another title", InlinePlaylists.textOf(put(2, 100)))
        for (id in 3L..8L) put(id, 3_900_000)
        assertNotNull("the playing variant stays", InlinePlaylists.textOf(variant))
        assertNotNull("its master stays", InlinePlaylists.textOf(playing))
        assertNotNull("the newest text is kept", InlinePlaylists.textOf(put(9, 100)))
    }

    /** Rev-app recheck 4: a paused title's text does not expire after 30 minutes; once released it does. */
    @Test fun thePausedTextDoesNotExpire() {
        var t = 1_000_000L
        InlinePlaylists.now = { t }
        val a = put(1, 1000)
        val other = put(2, 1000)
        InlinePlaylists.hold(listOf(a))
        t += 31 * 60 * 1000L
        assertNotNull("held past 30 minutes", InlinePlaylists.textOf(a))
        assertNull("a text not held expires", InlinePlaylists.textOf(other))
        put(3, 1000)                                   // a store pass while held keeps it too
        assertNotNull(InlinePlaylists.textOf(a))
        InlinePlaylists.hold(emptyList())
        assertNull("released: expired", InlinePlaylists.textOf(a))
    }

    /** Rev-app recheck 4: a device playlist url is never handed to a cast device. */
    @Test fun aDevicePlaylistIsNeverCast() {
        val url = put(1, 1000)
        assertTrue(InlinePlaylists.isInline(url))
        val spec = com.chitram.app.player.WvcCast.Spec(url, "application/x-mpegurl", "t", null, emptyMap(), null)
        assertFalse(com.chitram.app.player.WvcCast.sendable(spec))
        assertTrue(com.chitram.app.player.WvcCast.sendable(spec.copy(url = "https://cdn.example.net/master.m3u8")))
        assertTrue(com.chitram.app.player.WvcCast.sendable(spec.copy(url = "http://192.168.1.5:8080/p/master.m3u8")))
    }

    @Test fun smallTextsKeepTheCountLimit() {
        val urls = (1L..60L).map { put(it, 200) }
        assertEquals(40, urls.count { InlinePlaylists.textOf(it) != null })
    }
}
