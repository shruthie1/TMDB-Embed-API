package com.chitram.app

import com.chitram.app.data.EventQueue
import com.chitram.app.data.MemoryKeyValue
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class EventQueueTest {
    private fun ev(id: String, at: Long): JsonObject = buildJsonObject { put("id", id); put("at", at); put("kind", "play") }
    private fun ids(list: List<JsonObject>) = list.map { it["id"]!!.jsonPrimitive.content }

    @Test fun keptOnDiskAcrossInstances() {
        val kv = MemoryKeyValue()
        EventQueue(kv, now = { 1_000L }).add(ev("a", 1_000))
        assertEquals(listOf("a"), ids(EventQueue(kv, now = { 1_000L }).peek(10)))
    }

    @Test fun dedupesById() {
        val q = EventQueue(MemoryKeyValue(), now = { 1_000L })
        q.add(ev("a", 1_000)); q.add(ev("a", 1_000)); q.add(ev("b", 1_000))
        assertEquals(listOf("a", "b"), ids(q.peek(10)))
    }

    @Test fun capDropsOldest() {
        val q = EventQueue(MemoryKeyValue(), now = { 1_000L }, cap = 3)
        for (i in 1..5) q.add(ev("e$i", 1_000))
        assertEquals(listOf("e3", "e4", "e5"), ids(q.peek(10)))
    }

    @Test fun ageDropsStaleEvents() {
        var t = 1_000L
        val q = EventQueue(MemoryKeyValue(), now = { t }, maxAgeMs = 500)
        q.add(ev("old", 1_000))
        t = 1_400; q.add(ev("new", 1_400))
        t = 1_600
        assertEquals(listOf("new"), ids(q.peek(10)))
    }

    @Test fun removeOnlyTheSentIds() {
        val q = EventQueue(MemoryKeyValue(), now = { 1_000L })
        q.add(ev("a", 1_000)); q.add(ev("b", 1_000)); q.add(ev("c", 1_000))
        val batch = q.peek(2)
        q.add(ev("d", 1_000))
        q.remove(ids(batch).toSet())
        assertEquals(listOf("c", "d"), ids(q.peek(10)))
    }

    @Test fun corruptStoreStartsEmpty() {
        val kv = MemoryKeyValue(); kv.put(EventQueue.KEY, "not json")
        val q = EventQueue(kv, now = { 1_000L })
        assertTrue(q.peek(10).isEmpty())
        q.add(ev("a", 1_000))
        assertEquals(1, q.size())
    }
}
