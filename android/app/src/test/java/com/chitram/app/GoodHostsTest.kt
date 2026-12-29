package com.chitram.app

import com.chitram.app.data.MemoryKeyValue
import com.chitram.app.engine.GoodHosts
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** GoodHosts: the engine's good host per record, kept over an app start for 7 days, only a listed host or a proven move. */
class GoodHostsTest {
    @After fun off() { GoodHosts.use(null); GoodHosts.now = System::currentTimeMillis }

    @Test fun `no store keeps nothing`() {
        GoodHosts.use(null)
        GoodHosts.remember("r", "https://b.example", "https://a.example", GoodHosts.How.LISTED)
        assertNull(GoodHosts.healed("r"))
    }

    @Test fun `a listed host is used while listed, a win on the first host forgets it, 7 days`() {
        var t = 1_000L
        GoodHosts.now = { t }
        GoodHosts.use(MemoryKeyValue())
        val list = listOf("https://a.example", "https://b.example")
        GoodHosts.remember("r", "https://b.example/", "https://a.example", GoodHosts.How.LISTED)
        assertEquals("https://b.example", GoodHosts.healed("r"))
        assertEquals("https://b.example", GoodHosts.firstOf("r", list))
        assertNull("no longer listed", GoodHosts.firstOf("r", listOf("https://a.example")))
        t += GoodHosts.TTL_MS
        assertNull("stale after 7 days", GoodHosts.healed("r"))
        t = 1_000L
        GoodHosts.remember("r", "https://a.example", "https://a.example", GoodHosts.How.LISTED)
        assertNull("a win on the first host forgets", GoodHosts.healed("r"))
    }

    @Test fun `a proven move is used only while the record starts where it moved from`() {
        GoodHosts.use(MemoryKeyValue())
        GoodHosts.remember("r", "https://new.example", "https://old.example", GoodHosts.How.MOVED)
        assertEquals("https://new.example", GoodHosts.movedFrom("r", "https://old.example"))
        assertNull("the record's base changed", GoodHosts.movedFrom("r", "https://other.example"))
        assertNull("a move is not a listed host", GoodHosts.firstOf("r", listOf("https://other.example")))
        assertNull("not https", GoodHosts.remember("q", "http://x.example", null, GoodHosts.How.LISTED).let { GoodHosts.healed("q") })
    }
}
