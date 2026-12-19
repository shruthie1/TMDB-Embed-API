package com.chitram.app

import com.chitram.app.data.CodecSupport
import com.chitram.app.data.Level
import com.chitram.app.data.Ranking
import com.chitram.app.data.RawStream
import com.chitram.app.data.anyVariantPlays
import com.chitram.app.player.HybridPair
import com.chitram.app.player.MediaCodecSupport
import com.chitram.app.resolve.Hls
import com.chitram.app.resolve.OnDeviceResolver
import com.chitram.app.resolve.TaggedHls
import org.junit.Assert.*
import org.junit.Test

/**
 * 2026-12-19: a HubCloud master lists 1080p HEVC first, then 720p and 360p AVC.
 * Only the first variant's CODECS decided the row, so a device without an HEVC
 * decoder marked it unsupported, though ExoPlayer played the 720p AVC variant.
 */
class VariantCodecSupportTest {
    private val hevcFirst = """
        #EXTM3U
        #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",LANGUAGE="tel",NAME="Telugu",DEFAULT=YES,URI="a/te.m3u8"
        #EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x804,CODECS="hvc1.1.6.L120.B0,mp4a.40.2",AUDIO="aud"
        v/1080.m3u8
        #EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x536,CODECS="avc1.64001f,mp4a.40.2",AUDIO="aud"
        v/720.m3u8
        #EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x268,CODECS="avc1.64001e,mp4a.40.2",AUDIO="aud"
        v/360.m3u8
    """.trimIndent()

    private val allHevc = """
        #EXTM3U
        #EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x804,CODECS="hvc1.1.6.L120.B0,mp4a.40.2"
        v/1080.m3u8
        #EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x536,CODECS="hev1.1.6.L93.B0,mp4a.40.2"
        v/720.m3u8
    """.trimIndent()

    /** Device without an HEVC decoder: AVC yes, HEVC no, unknown null. */
    private val noHevc = CodecSupport { v, c -> MediaCodecSupport.familyOf(v, c)?.let { it == "avc" } }
    private val base = "https://cdn.example/m/master.m3u8"

    @Test fun parseKeepsEveryVariantCodecs() {
        val m = Hls.parse(hevcFirst, base)
        assertEquals("hvc1.1.6.L120.B0,mp4a.40.2", m.codecs)
        assertEquals(listOf("hvc1.1.6.L120.B0,mp4a.40.2", "avc1.64001f,mp4a.40.2", "avc1.64001e,mp4a.40.2"), m.variantCodecs)
        assertEquals(listOf(804, 536, 268), m.levels.map { it.height })
    }

    @Test fun sameHeightVariantsStillCountForSupport() {
        // Levels dedupe by height, so the AVC twin at 1080p is only in variantCodecs.
        val text = """
            #EXTM3U
            #EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080,CODECS="hvc1.1.6.L120.B0"
            v/hevc.m3u8
            #EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,CODECS="avc1.640028"
            v/avc.m3u8
        """.trimIndent()
        val m = Hls.parse(text, base)
        assertEquals(1, m.levels.size)
        assertEquals(listOf("hvc1.1.6.L120.B0", "avc1.640028"), m.variantCodecs)
        assertTrue(noHevc.anyVariantPlays(null, m.codecs, m.levels, m.variantCodecs))
    }

    @Test fun hevcFirstAvcLaterIsSupportedWithoutHevc() {
        val r = TaggedHls.row(hevcFirst, base, "hubcloud", "HubCloud", emptyMap())!!
        val s = OnDeviceResolver.toSource(r, noHevc)
        assertFalse(s.unsupported)
        // Display and audio fields keep the top variant.
        assertEquals("1080p", s.quality)
        assertEquals("hvc1.1.6.L120.B0,mp4a.40.2", s.codecString)
        assertEquals(listOf("Telugu"), s.languages)
    }

    @Test fun allVariantsUnsupportedStaysUnsupported() {
        val r = TaggedHls.row(allHevc, base, "hubcloud", "HubCloud", emptyMap())!!
        assertTrue(OnDeviceResolver.toSource(r, noHevc).unsupported)
    }

    @Test fun unknownCodecStaysPlayable() {
        assertTrue(noHevc.anyVariantPlays(null, null))
        assertTrue(noHevc.anyVariantPlays(null, "mp4a.40.2"))
    }

    @Test fun backendHevcWithoutVariantCodecsStaysUnsupported() {
        // mapple/Vidrift rows: videoCodec stated, levels carry no CODECS.
        assertFalse(noHevc.anyVariantPlays("hevc", null, listOf(Level(height = 1080), Level(height = 720))))
        // An audio-only variant CODECS is not proof of a playable video variant.
        assertFalse(noHevc.anyVariantPlays("hevc", null, listOf(Level(height = 720, codecs = "mp4a.40.2"))))
    }

    @Test fun serverRowUsesLevelCodecs() {
        val row = RawStream(url = "https://h/master.m3u8", provider = "hubcloud", quality = "1080p",
            codecs = "hvc1.1.6.L120.B0,mp4a.40.2",
            levels = listOf(Level(height = 804, codecs = "hvc1.1.6.L120.B0,mp4a.40.2"), Level(height = 536, codecs = "avc1.64001f,mp4a.40.2")))
        assertFalse(Ranking.toSource(row, 0, noHevc)!!.unsupported)
        val hevcOnly = row.copy(levels = listOf(Level(height = 804, codecs = "hvc1.1.6.L120.B0")))
        assertTrue(Ranking.toSource(hevcOnly, 0, noHevc)!!.unsupported)
    }

    @Test fun hybridPictureGateUsesEveryVariant() {
        val picture = OnDeviceResolver.toSource(TaggedHls.row(hevcFirst.replace("LANGUAGE=\"tel\"", "LANGUAGE=\"hin\"").replace("NAME=\"Telugu\"", "NAME=\"Hindi\""),
            base, "hubcloud", "HubCloud", emptyMap())!!, noHevc)
        val castle = Ranking.toSource(RawStream(url = "https://c/te.m3u8", provider = "castletv", languages = listOf("Telugu")), 1, noHevc)!!
        assertEquals(castle.id, HybridPair.candidate(picture, listOf(picture, castle), "Telugu", noHevc, null)?.id)
    }
}
