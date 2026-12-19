package com.chitram.app

import android.net.JvmTestUri
import android.net.Uri
import androidx.media3.common.DataReader
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.FileTypes
import androidx.media3.common.util.ParsableByteArray
import androidx.media3.common.util.TimestampAdjuster
import androidx.media3.exoplayer.analytics.PlayerId
import androidx.media3.exoplayer.hls.BundledHlsMediaChunkExtractor
import androidx.media3.exoplayer.hls.DefaultHlsExtractorFactory
import androidx.media3.extractor.DefaultExtractorInput
import androidx.media3.extractor.Extractor
import androidx.media3.extractor.ExtractorOutput
import androidx.media3.extractor.SeekMap
import androidx.media3.extractor.TrackOutput
import androidx.media3.extractor.mp4.FragmentedMp4Extractor
import androidx.media3.extractor.ts.TsExtractor
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Vidrift BigBang segments, captured live 2026-12-19 (RRR 579974), are plain fMP4
 * disguised as images: audio `init.mp4.jpeg` / `00001.m4s.jpeg`, video
 * `init.mp4.png`, all served `Content-Type: image/jpeg`. This runs the APK's own
 * media3 (1.5.1) DefaultHlsExtractorFactory on those bytes with that header, the
 * same call HlsMediaChunk.prepareExtraction makes on the EXT-X-MAP init load.
 *
 * The real segment URIs are used (JvmTestUri), so the .jpeg / .png suffix reaches
 * FileTypes.inferFileTypeFromUri as it does on a device.
 */
class VidriftBigbangExtractorTest {
    private fun bytes(name: String) = javaClass.classLoader!!.getResource("fixtures/vidrift/$name")!!.readBytes()

    private fun input(b: ByteArray): DefaultExtractorInput {
        var pos = 0
        val reader = object : DataReader {
            override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
                if (pos >= b.size) return -1
                val n = minOf(length, b.size - pos)
                System.arraycopy(b, pos, buffer, offset, n); pos += n
                return n
            }
        }
        return DefaultExtractorInput(reader, 0, b.size.toLong())
    }

    private val cdn = "https://aspen3.dark944.online/hls/00d01bb3c0001176"
    private val audioInitUri: Uri = JvmTestUri("$cdn/audio_telugu/init.mp4.jpeg")
    private val videoInitUri: Uri = JvmTestUri("$cdn/video_v480/init.mp4.png")

    private val jpegHeaders = mapOf("Content-Type" to listOf("image/jpeg"))

    /** Rendition/variant formats as the BigBang master gives them: no CODECS, no LANGUAGE. */
    private val audioRendition = Format.Builder().setContainerMimeType(MimeTypes.APPLICATION_M3U8).setLabel("Telugu").build()
    private val videoVariant = Format.Builder().setContainerMimeType(MimeTypes.APPLICATION_M3U8).setWidth(852).setHeight(480).build()

    private fun pick(init: ByteArray, format: Format, uri: Uri = audioInitUri): BundledHlsMediaChunkExtractor =
        DefaultHlsExtractorFactory().createExtractor(
            uri, format, null, TimestampAdjuster(TimestampAdjuster.MODE_NO_OFFSET),
            jpegHeaders, input(init), PlayerId.UNSET,
        )

    private fun underlying(e: BundledHlsMediaChunkExtractor): Extractor =
        BundledHlsMediaChunkExtractor::class.java.getDeclaredField("extractor").apply { isAccessible = true }.get(e) as Extractor

    private class Output : ExtractorOutput {
        val formats = mutableListOf<Format>()
        var samples = 0
        var lastTimeUs = 0L
        override fun track(id: Int, type: Int): TrackOutput = object : TrackOutput {
            override fun format(format: Format) { formats += format }
            override fun sampleData(input: DataReader, length: Int, allowEndOfInput: Boolean, sampleDataPart: Int): Int {
                val n = input.read(ByteArray(length), 0, length)
                return n
            }
            override fun sampleData(data: ParsableByteArray, length: Int, sampleDataPart: Int) { data.skipBytes(length) }
            override fun sampleMetadata(timeUs: Long, flags: Int, size: Int, offset: Int, cryptoData: TrackOutput.CryptoData?) {
                samples++; lastTimeUs = timeUs
            }
        }
        override fun endTracks() {}
        override fun seekMap(seekMap: SeekMap) {}
    }

    private fun drain(e: BundledHlsMediaChunkExtractor, b: ByteArray) {
        val i = input(b)
        while (e.read(i)) { /* until RESULT_END_OF_INPUT */ }
    }

    @Test fun headerAndSuffixSayImage() {
        assertEquals(FileTypes.JPEG, FileTypes.inferFileTypeFromResponseHeaders(jpegHeaders))
        assertEquals(FileTypes.JPEG, FileTypes.inferFileTypeFromUri(audioInitUri))
        assertEquals(FileTypes.PNG, FileTypes.inferFileTypeFromUri(videoInitUri))
        assertEquals(FileTypes.JPEG, FileTypes.inferFileTypeFromUri(JvmTestUri("$cdn/audio_telugu/00001.m4s.jpeg")))
    }

    @Test fun audioInitServedAsJpegGetsTheFmp4Extractor() {
        val e = pick(bytes("bigbang-audio-telugu-init.bin"), audioRendition)
        assertTrue("picked ${underlying(e).javaClass.simpleName}", underlying(e) is FragmentedMp4Extractor)
    }

    @Test fun videoInitServedAsJpegWithPngSuffixGetsTheFmp4Extractor() {
        val e = pick(bytes("bigbang-video-v480-init.bin"), videoVariant, videoInitUri)
        assertTrue("picked ${underlying(e).javaClass.simpleName}", underlying(e) is FragmentedMp4Extractor)
    }

    /** HlsMediaChunk feeds the init, then the media segment, to the same extractor. */
    @Test fun audioInitPlusFirstSegmentYieldAacSamples() {
        val e = pick(bytes("bigbang-audio-telugu-init.bin"), audioRendition)
        val out = Output()
        e.init(out)
        drain(e, bytes("bigbang-audio-telugu-init.bin"))
        drain(e, bytes("bigbang-audio-telugu-00001.bin"))
        val f = out.formats.last()
        assertEquals(MimeTypes.AUDIO_AAC, f.sampleMimeType)
        assertEquals(48000, f.sampleRate)
        // Measured: 235 AAC frames x 1024 / 48 kHz = 5.013 s (EXTINF 4.992 s; the
        // edit list trims the 1024-sample priming frame at playback, not extraction).
        assertEquals(235, out.samples)
    }

    @Test fun videoInitDeclaresAvc() {
        val e = pick(bytes("bigbang-video-v480-init.bin"), videoVariant, videoInitUri)
        val out = Output()
        e.init(out)
        drain(e, bytes("bigbang-video-v480-init.bin"))
        val f = out.formats.last()
        assertEquals(MimeTypes.VIDEO_H264, f.sampleMimeType)
        assertTrue("width ${f.width}", f.width in 800..900)
    }

    /** Control: the test can tell the extractors apart. Unsniffable bytes fall back to TS. */
    @Test fun controlNonMp4BytesFallBackToTs() {
        val e = pick(ByteArray(765) { 0x41 }, audioRendition)
        assertTrue("picked ${underlying(e).javaClass.simpleName}", underlying(e) is TsExtractor)
    }
}
