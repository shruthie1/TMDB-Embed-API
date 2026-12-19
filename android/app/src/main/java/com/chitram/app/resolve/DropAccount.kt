package com.chitram.app.resolve

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import java.util.concurrent.ConcurrentHashMap

/**
 * Selfheal F (2026-12-19), the server twin of lib/selfheal/dropAccount.js: per
 * resolve, what the upstream listed (`found`), what the device kept (`kept`),
 * how many kept rows are not known dead (`usable`) and why the rest went
 * (`reasons`). The provider event carries the last account (docs/api/events.md
 * `drops`) so the admin page shows the device's account beside the server's.
 * Counting only: a drop is never made here, and no row or label is dropped to
 * make an account look ok.
 */
object DropBook {
    data class Account(val found: Int, val kept: Int, val usable: Int, val reasons: Map<String, Int>) {
        fun toJson(): JsonObject = buildJsonObject {
            put("found", found); put("kept", kept); put("usable", usable)
            putJsonObject("reasons") { reasons.entries.take(MAX_REASONS).forEach { (k, n) -> put(k, n) } }
        }
    }

    /** One resolve's tally. [finish] stores it under the provider and logs it. */
    class Tally(private val provider: String) {
        private var found = 0
        private val reasons = LinkedHashMap<String, Int>()
        @Synchronized fun found(n: Int = 1) { found += n }
        @Synchronized fun drop(reason: String, n: Int = 1) { if (n > 0) reasons[reason] = (reasons[reason] ?: 0) + n }
        @Synchronized fun finish(kept: Int, usable: Int = kept): Account {
            val a = Account(found, kept, usable, reasons.toMap())
            put(provider, a)
            return a
        }
    }

    private const val MAX_REASONS = 8
    private val last = ConcurrentHashMap<String, Account>()

    fun put(provider: String, a: Account) {
        last[provider.lowercase()] = a
        if (a.reasons.isNotEmpty() || (a.found > 0 && a.usable == 0)) {
            val state = when {
                a.found == 0 -> "empty"
                a.usable > 0 -> "ok"
                else -> "dropped-all"
            }
            runCatching {
                android.util.Log.i("Chitram", "[selfheal] drops $provider found=${a.found} kept=${a.kept} usable=${a.usable} state=$state " +
                    "drops=${a.reasons.entries.joinToString(",") { "${it.key}:${it.value}" }}")
            }
        }
    }

    /** The provider's last account, removed so one event carries it once. */
    fun take(provider: String): Account? = last.remove(provider.lowercase())

    fun clear() = last.clear()
}
