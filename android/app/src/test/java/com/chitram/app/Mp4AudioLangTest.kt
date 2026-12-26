package com.chitram.app

import com.chitram.app.resolve.Mp4AudioLang
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.int
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.longOrNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.security.MessageDigest

/**
 * Server twin: test/mp4AudioLang.test.js. The vectors are one file for both
 * (fixtures/multimovies/mp4-lang-vectors.json): each is built with [TestMp4], a port of
 * test/fixtures/multimovies/mp4Fixture.js checked byte for byte by sha256, and read
 * with [Mp4AudioLang.infoOf]; lang, length and read count must equal the server's.
 */
class Mp4AudioLangTest {
    private val doc = Json.parseToJsonElement(Fixtures.read("multimovies/mp4-lang-vectors.json")).jsonObject

    private fun reader(buf: ByteArray): Pair<suspend (Long, Long) -> ByteArray?, MutableList<Pair<Long, Long>>> {
        val reads = mutableListOf<Pair<Long, Long>>()
        val read: suspend (Long, Long) -> ByteArray? = { s, e ->
            reads += s to e
            buf.copyOfRange(minOf(s, buf.size.toLong()).toInt(), minOf(buf.size.toLong(), e + 1).toInt())
        }
        return read to reads
    }

    @Test fun sharedVectorsMatchTheServer() = runBlocking {
        val vectors = doc["vectors"]!!.jsonArray.map { it.jsonObject }
        assertTrue(vectors.size >= 8)
        for (v in vectors) {
            val name = v["name"]!!.jsonPrimitive.content
            val buf = TestMp4.build(v["build"]!!.jsonObject)
            val sha = MessageDigest.getInstance("SHA-256").digest(buf).joinToString("") { "%02x".format(it) }
            assertEquals("$name: same bytes as mp4Fixture.js", v["sha256"]!!.jsonPrimitive.content, sha)
            val (read, reads) = reader(buf)
            val info = Mp4AudioLang.infoOf(read)
            assertEquals(name, v["lang"]?.jsonPrimitive?.contentOrNull, info.lang)
            assertEquals(name, v["durationSec"]?.jsonPrimitive?.doubleOrNull, info.durationSec)
            assertEquals("$name: reads", v["reads"]!!.jsonPrimitive.int, reads.size)
            v["maxRangeBytes"]?.jsonPrimitive?.long?.let { max -> reads.forEach { (s, e) -> assertTrue("$name: range $s-$e", e - s < max) } }
        }
    }

    @Test fun notAnMp4OrAFailedReadGivesNothing() = runBlocking {
        assertNull(Mp4AudioLang.infoOf { _, _ -> "<html>no</html>".toByteArray() }.lang)
        assertNull(Mp4AudioLang.infoOf { _, _ -> throw java.io.IOException("boom") }.lang)
        assertNull(Mp4AudioLang.infoOf { _, _ -> null }.lang)
    }
}

/** Port of test/fixtures/multimovies/mp4Fixture.js buildTestMp4. */
object TestMp4 {
    private fun box(type: String, vararg parts: ByteArray): ByteArray {
        val body = ByteArrayOutputStream().apply { parts.forEach { write(it) } }.toByteArray()
        return ByteBuffer.allocate(8 + body.size).putInt(8 + body.size).put(type.toByteArray(Charsets.ISO_8859_1)).put(body).array()
    }

    private fun packLang(l: String) = ((l[0].code - 0x60) shl 10) or ((l[1].code - 0x60) shl 5) or (l[2].code - 0x60)

    private fun trak(handler: String, lang: String, pad: Int): ByteArray {
        val mdhd = ByteBuffer.allocate(24).apply { putInt(12, 1000); putShort(20, packLang(lang).toShort()) }.array()
        val hdlr = ByteArray(8) + handler.toByteArray(Charsets.ISO_8859_1) + ByteArray(12) + "Handler\u0000".toByteArray(Charsets.ISO_8859_1)
        val stbl = box("stbl", ByteArray(pad))
        return box("trak", box("tkhd", ByteArray(84)), box("mdia", box("mdhd", mdhd), box("hdlr", hdlr), box("minf", stbl)))
    }

    private fun mvhd(timescale: Long, duration: Long, v1: Boolean): ByteArray {
        val b = ByteBuffer.allocate(if (v1) 112 else 100)
        if (v1) { b.put(0, 1); b.putInt(20, timescale.toInt()); b.putLong(24, duration) }
        else { b.putInt(12, timescale.toInt()); b.putInt(16, duration.toInt()) }
        return box("mvhd", b.array())
    }

    fun build(o: JsonObject): ByteArray {
        val tracks = o["tracks"]!!.jsonArray.map { it.jsonObject }.map {
            trak(it["handler"]!!.jsonPrimitive.content, it["lang"]!!.jsonPrimitive.content, it["pad"]?.jsonPrimitive?.intOrNull ?: 0)
        }
        val ftyp = box("ftyp", "isom\u0000\u0000\u0002\u0000isomavc1".toByteArray(Charsets.ISO_8859_1))
        // { freeBoxes, freePad }: a hostile moov (mp4Fixture.js freeRun): a 'free' box of freePad bytes, then empty ones.
        val freeBoxes = o["freeBoxes"]?.jsonPrimitive?.intOrNull ?: 0
        val freePad = o["freePad"]?.jsonPrimitive?.intOrNull ?: 0
        val free = if (freeBoxes == 0 && freePad == 0) emptyList() else listOf(box("free", ByteArray(freePad))) + List(freeBoxes) { box("free") }
        val moov = box("moov", mvhd(o["timescale"]?.jsonPrimitive?.longOrNull ?: 0, o["duration"]?.jsonPrimitive?.longOrNull ?: 0,
            o["mvhdV1"]?.jsonPrimitive?.booleanOrNull == true), *free.toTypedArray(), *tracks.toTypedArray())
        val mdat = box("mdat", ByteArray(300000))
        return if (o["moovLast"]?.jsonPrimitive?.booleanOrNull == true) ftyp + mdat + moov else ftyp + moov + mdat
    }

    /** buildTestMp4 with plain arguments, for resolver tests. */
    fun build(vararg tracks: Pair<String, String>, pad: Int = 0): ByteArray = build(Json.parseToJsonElement(
        """{"tracks":[${tracks.mapIndexed { i, (h, l) -> """{"handler":"$h","lang":"$l","pad":${if (i == 0) pad else 0}}""" }.joinToString(",")}]}""").jsonObject)
}
