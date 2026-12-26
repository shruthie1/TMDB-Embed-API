package com.chitram.app.resolve

import com.chitram.app.data.KeyValue
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/**
 * Remembers which base host last worked for a provider, like the backend's
 * utils/upstreamBase.js: a healed host wins while fresh (7 days), then the
 * configured list is tried again. Healing itself happens in [heal]: try each
 * candidate, follow a cross-host redirect (mapple.uk -> mapple.rip was how a
 * past move showed up), keep the first that passes the provider's own probe.
 */
class HostBook(private val kv: KeyValue, private val now: () -> Long = System::currentTimeMillis) {
    fun healed(name: String): String? {
        val raw = kv.get(key(name)) ?: return null
        val base = raw.substringBefore('|')
        val at = raw.substringAfter('|', "0").toLongOrNull() ?: 0L
        return base.takeIf { it.startsWith("http") && now() - at < TTL_MS }
    }

    /**
     * Healed host, then [configured], then [builtIn] last (deduped): a config list
     * that drops the built-in host never removes it (review I2).
     */
    fun candidates(name: String, configured: List<String>, builtIn: List<String> = emptyList()): List<String> =
        (listOfNotNull(healed(name)) + configured + builtIn).map { it.trimEnd('/') }.distinct()

    /** The first configured host is the default: remembering it means forgetting any heal. */
    fun remember(name: String, base: String, configured: List<String>) {
        if (base == configured.firstOrNull()?.trimEnd('/')) kv.put(key(name), null)
        else kv.put(key(name), "$base|${now()}")
    }

    sealed interface Probe<out T> {
        /**
         * The host answered. [remember] false: use it for this call but do not
         * (re)pin it, for an answer that says nothing about the host's health
         * (no sources, rate limit). Review I3.
         */
        data class Ok<T>(val value: T, val remember: Boolean = true) : Probe<T>
        /** The host answered with a redirect to another origin: try that origin too. */
        data class Moved(val origin: String) : Probe<Nothing>
        /** [counts] false: the walk stopped for a reason of ours (budget spent), not the host's: no failed heal. */
        data class Dead(val error: Exception, val counts: Boolean = true) : Probe<Nothing>
    }

    /**
     * Tries candidates in order (healed, configured, built-in, then redirect targets found
     * on the way, at most [MAX_EXTRA]). Returns the base that worked and its
     * value; throws the last error when none did.
     *
     * 2026-12-19 (server twins utils/dohResolver.js, lib/selfheal/ledger.js):
     *  - A host whose name did not resolve while another host of the same walk
     *    answered: a confirmed no-such-name ([isConfirmedNoName]: rcode 3, "No address
     *    associated") is skipped for [NX_TTL_MS]; any other lookup failure (resolver
     *    blip, EAI_AGAIN, a wrapped error) only for [DNS_BLIP_TTL_MS] (review-2
     *    finding 4). With no answer at all the device may be offline, so nothing is
     *    remembered.
     *  - A walk where every host was dead is a failed heal. The next full walk waits
     *    [healBackoffMs] (30 min doubling, 24 h cap); meanwhile only the healed and the
     *    first configured host are asked. [QUARANTINE_AFTER] failed heals in a row:
     *    no request at all until the back-off ends, then one full walk; a pass
     *    releases it. Any pass clears the ledger. A new configured list starts a
     *    fresh one (the VM sent hosts it verified). Kept in [kv] (PrefsKeyValue).
     */
    suspend fun <T> heal(name: String, configured: List<String>, builtIn: List<String> = emptyList(),
                         /**
                          * The provider's path fields, hashed into the ledger's list id (client self-heal
                          * spec 2.9): a path change starts a fresh ledger, so a repair releases a quarantine.
                          * Empty: the list id is the host list alone, as before.
                          */
                         pathsId: String = "",
                         probe: suspend (String) -> Probe<T>): Pair<String, T> {
        val all = candidates(name, configured, builtIn)
        val led = ledger(name, configured, pathsId)
        val backingOff = led != null && now() < led.next
        if (backingOff && led!!.failed >= QUARANTINE_AFTER) {
            android.util.Log.i("Chitram", "[heal] $name quarantined after ${led.failed} failed heals: skipped, next walk in ${(led.next - now()) / 60_000} min")
            throw HealQuarantined(name, led.next - now())
        }
        val walk = if (backingOff) (listOfNotNull(healed(name)) + configured.take(1)).map { it.trimEnd('/') }.distinct().ifEmpty { all.take(1) } else all
        val live = walk.filterNot { nxdomain(hostOf(it)) }.ifEmpty { walk }
        if (live.size < walk.size) android.util.Log.i("Chitram", "[dns] $name skipped ${walk.size - live.size} host(s) with no DNS record")
        val queue = ArrayDeque(live)
        val seen = all.toMutableSet()
        var extra = 0
        var counted = 0
        val noName = mutableListOf<Pair<String, Boolean>>()
        var last: Exception = StepException(name, 0, "no candidate host")
        while (queue.isNotEmpty()) {
            val base = queue.removeFirst()
            val r = try { probe(base) } catch (e: Exception) {
                if (e is kotlinx.coroutines.CancellationException) throw e
                Probe.Dead(e)
            }
            when (r) {
                is Probe.Ok -> {
                    if (r.remember) remember(name, base, configured)
                    if (base != configured.firstOrNull()?.trimEnd('/')) android.util.Log.i("Chitram", "heal: $name using $base")
                    noName.forEach { (host, confirmed) -> markNoName(host, confirmed) }
                    // Any pass clears the ledger, also a row kept under an older list id (a path change, spec 2.9).
                    val row = led ?: readLedger(name)
                    if (row != null) {
                        kv.put(ledgerKey(name), null)
                        android.util.Log.i("Chitram", "[heal] $name verified ok via $base (was ${row.failed} failed heal(s))")
                    }
                    return base to r.value
                }
                is Probe.Moved -> if (seen.add(r.origin) && extra++ < MAX_EXTRA) queue.addFirst(r.origin)
                is Probe.Dead -> {
                    last = r.error
                    // A 429 asks us to wait (server ledger recordWait): not a failed heal.
                    if (r.counts && (r.error as? StepException)?.code != 429) counted++
                    if (isNoName(r.error)) noName += hostOf(base) to isConfirmedNoName(r.error)
                }
            }
        }
        if (!backingOff && counted > 0) recordFailedHeal(name, configured, (led?.failed ?: 0) + 1, pathsId)
        throw last
    }

    /** Failed heals in a row for [name] (0: none, or the ledger was cleared). */
    fun healFails(name: String): Int = readLedger(name)?.failed ?: 0

    /** True while [name] is out of the walk after [QUARANTINE_AFTER] failed heals. */
    fun quarantined(name: String): Boolean = readLedger(name)?.let { it.failed >= QUARANTINE_AFTER && now() < it.next } == true

    /** True while [host] is inside its NXDOMAIN window. */
    fun nxdomain(host: String): Boolean {
        val until = kv.get(nxKey(host))?.toLongOrNull() ?: return false
        if (now() < until) return true
        kv.put(nxKey(host), null)
        return false
    }

    internal fun markNxdomain(host: String) = markNoName(host, confirmed = true)

    /**
     * [host] did not resolve while another host answered: [NX_TTL_MS] when [confirmed]
     * (a real NXDOMAIN), else [DNS_BLIP_TTL_MS]. A longer window already set is kept.
     */
    fun markNoName(host: String, confirmed: Boolean) {
        if (host.isEmpty()) return
        val ttl = if (confirmed) NX_TTL_MS else DNS_BLIP_TTL_MS
        val until = now() + ttl
        val cur = kv.get(nxKey(host))?.toLongOrNull()
        if (cur != null && cur >= until) return
        kv.put(nxKey(host), until.toString())
        if (confirmed) android.util.Log.i("Chitram", "[dns] $host has no DNS record; skipped for ${NX_TTL_MS / 60_000} min")
        else android.util.Log.i("Chitram", "[dns] $host lookup failed (not a confirmed NXDOMAIN); skipped for ${DNS_BLIP_TTL_MS / 1000} s")
    }

    /** Ledger row: failed heals in a row, when the next full walk may run, and the configured list it belongs to. */
    private class Ledger(val failed: Int, val next: Long, val list: String)

    private fun readLedger(name: String): Ledger? {
        val p = kv.get(ledgerKey(name))?.split('|', limit = 3) ?: return null
        val failed = p.getOrNull(0)?.toIntOrNull() ?: return null
        return Ledger(failed, p.getOrNull(1)?.toLongOrNull() ?: 0L, p.getOrNull(2).orEmpty())
    }

    private fun ledger(name: String, configured: List<String>, pathsId: String = ""): Ledger? =
        readLedger(name)?.takeIf { it.failed > 0 && it.list == listId(configured, pathsId) }

    private fun recordFailedHeal(name: String, configured: List<String>, failed: Int, pathsId: String = "") {
        val wait = healBackoffMs(failed)
        kv.put(ledgerKey(name), "$failed|${now() + wait}|${listId(configured, pathsId)}")
        if (failed >= QUARANTINE_AFTER) android.util.Log.i("Chitram", "[heal] $name quarantine after $failed failed heals: next walk in ${wait / 60_000} min")
        else android.util.Log.i("Chitram", "[heal] $name ledger fail $failed/$QUARANTINE_AFTER next=+${wait / 60_000}m")
    }

    /** For a resolver with its own host walk (Vidrift): the same ledger. */
    internal fun walkAllowed(name: String, configured: List<String>): Boolean = ledger(name, configured)?.let { now() >= it.next } ?: true
    internal fun checkQuarantine(name: String, configured: List<String>) {
        val led = ledger(name, configured) ?: return
        if (led.failed >= QUARANTINE_AFTER && now() < led.next) throw HealQuarantined(name, led.next - now())
    }
    internal fun healPassed(name: String) {
        if (readLedger(name) == null) return
        kv.put(ledgerKey(name), null)
        android.util.Log.i("Chitram", "[heal] $name verified ok")
    }
    internal fun healFailed(name: String, configured: List<String>) {
        if (!walkAllowed(name, configured)) return
        recordFailedHeal(name, configured, (ledger(name, configured)?.failed ?: 0) + 1)
    }

    private fun listId(configured: List<String>, pathsId: String = "") =
        (configured.joinToString(",") { it.trimEnd('/') } + if (pathsId.isEmpty()) "" else "#$pathsId").hashCode().toString(16)
    private fun ledgerKey(name: String) = "resolve.heal.$name"
    private fun nxKey(host: String) = "resolve.nx.${host.lowercase()}"

    private fun key(name: String) = "resolve.host.$name"

    companion object {
        const val TTL_MS = 7 * 24 * 3600 * 1000L
        const val MAX_EXTRA = 3
        /** Server utils/dohResolver.js NX_TTL_MS. */
        const val NX_TTL_MS = 6 * 3600 * 1000L
        /** Server lib/selfheal/ledger.js QUARANTINE_AFTER, BASE_MS, CAP_MS. */
        const val QUARANTINE_AFTER = 6
        private const val HEAL_BASE_MS = 30 * 60 * 1000L
        private const val HEAL_CAP_MS = 24 * 3600 * 1000L
        fun healBackoffMs(failed: Int): Long = (HEAL_BASE_MS shl (failed - 1).coerceIn(0, 10)).coerceAtMost(HEAL_CAP_MS)

        internal fun hostOf(base: String): String = base.toHttpUrlOrNull()?.host ?: base.substringAfter("://").substringBefore('/').substringBefore(':')

        /** A lookup failure that is not a confirmed NXDOMAIN: a short skip, then asked again. */
        const val DNS_BLIP_TTL_MS = 60_000L
        /**
         * The resolver said the name does not exist: UdpDns `rcode 3`, Android getaddrinfo
         * EAI_NODATA/EAI_NONAME ("No address associated with hostname"), or the JVM's
         * "nodename nor servname" / "Name or service not known". Read from the
         * UnknownHostException messages in the cause chain only.
         */
        private val CONFIRMED_NO_NAME = Regex("""rcode 3\b|No address associated with hostname|EAI_NODATA|EAI_NONAME|nodename nor servname provided|Name or service not known""", RegexOption.IGNORE_CASE)
        internal fun isConfirmedNoName(e: Throwable): Boolean =
            generateSequence(e) { it.cause }.take(8).any { it is java.net.UnknownHostException && CONFIRMED_NO_NAME.containsMatchIn(it.message.orEmpty()) }
        /** The name did not resolve: an UnknownHostException anywhere in the cause chain. */
        internal fun isNoName(e: Throwable): Boolean = generateSequence(e) { it.cause }.take(8).any { it is java.net.UnknownHostException }
    }
}

/** The provider's hosts all failed [HostBook.QUARANTINE_AFTER] heals in a row: held back, no request, not a breaker miss. */
class HealQuarantined(name: String, leftMs: Long) :
    StepException(name, 0, "quarantined after failed heals, next try in ${(leftMs + 59_999) / 60_000} min"), SelfImposedSkip
