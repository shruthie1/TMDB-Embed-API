package com.chitram.app

import com.chitram.app.resolve.MasterPlaylist
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The trim reads a rendition's language from LANGUAGE, else from NAME, but a
 * HubCloud row trusts only tags (audioTagsOnly). A NAME-only "Telugu" copy listed as DEFAULT
 * was kept and the tagged Telugu copy dropped. On a tag-only row every track now loads then.
 */
class TagOnlyNameTrimTest {
    private val mixed = """#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Telugu",DEFAULT=YES,AUTOSELECT=YES,URI="x.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Track 2",LANGUAGE="te",DEFAULT=NO,AUTOSELECT=YES,URI="y.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Hindi",LANGUAGE="hi",DEFAULT=NO,AUTOSELECT=YES,URI="z.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=600000,RESOLUTION=854x480,AUDIO="audio"
v.m3u8
"""
    private val tagged = """#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Hindi",LANGUAGE="hi",DEFAULT=YES,AUTOSELECT=YES,CHANNELS="2",URI="h.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Telugu",LANGUAGE="te",DEFAULT=NO,AUTOSELECT=YES,CHANNELS="2",URI="t.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Bhojpuri",LANGUAGE="bho",DEFAULT=NO,AUTOSELECT=YES,CHANNELS="2",URI="b.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=600000,RESOLUTION=854x480,AUDIO="audio"
v.m3u8
"""
    private val iso = listOf("te", "tel", "Telugu")

    @Test fun aNameOnlyCopyCanDropTheTaggedTeluguOnAnOrdinaryRow() {
        val t = MasterPlaylist.oneAudioLanguage(mixed, iso)
        // The risk: the NAME-only default is kept, the tagged Telugu is not loaded.
        assertTrue(t.text.contains("x.m3u8"))
        assertFalse(t.text.contains("y.m3u8"))
    }

    @Test fun aTagOnlyRowLoadsEveryTrackWhenTheChosenCopyIsNameOnly() {
        val t = MasterPlaylist.oneAudioLanguage(mixed, iso, MasterPlaylist.AudioWant(tagsOnly = true))
        assertEquals(mixed, t.text)
        assertNull(t.kept)
        assertEquals(listOf("Telugu", "Hindi"), t.languages)
    }

    @Test fun aTagOnlyRowWithEveryCopyTaggedIsStillTrimmedToTelugu() {
        val t = MasterPlaylist.oneAudioLanguage(tagged, iso, MasterPlaylist.AudioWant(tagsOnly = true))
        assertEquals("Telugu", t.kept)
        assertEquals(1, MasterPlaylist.audio(t.text).size)
        assertTrue(t.text.contains("t.m3u8"))
    }
}
