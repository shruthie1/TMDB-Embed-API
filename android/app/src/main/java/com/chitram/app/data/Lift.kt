package com.chitram.app.data

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull

/**
 * Weighted order (docs/provider-architecture.md section 6). Port of the server's
 * lib/ordering/lift.js `order`, `cost`, `weightsOf` and `qualityStep`; web has its
 * own copy in web/lib/player/lift.js. All three run test/fixtures/order-cases.json.
 *
 * Input is a list already in base order, best first. A row with lift moves up past
 * the row above it while the lift it has over that row is more than the cost of the
 * gap between them. It stops at the first row it cannot pass, and always at the edge
 * of its group. With every lift equal the list comes back unchanged.
 */
object Lift {
    /** Known-bad, learned score and quality step. A null fact is unknown and costs nothing. */
    @kotlinx.serialization.Serializable
    data class Facts(val bad: Double? = null, val learned: Double? = null, val step: Double? = null)

    data class Item(val group: Any?, val lift: Double, val facts: Facts)

    private const val MAX_WEIGHT = 10.0
    /** A fresh known-bad mark (server BAD_FULL): more than all lifts together. */
    const val BAD_FULL = 5.0
    private val STEPS = intArrayOf(480, 720, 1080, 1440, 2160)

    /** lib/ordering/defaults.json, baked in at build time (BuildConfig.ORDER_DEFAULTS). */
    val DEFAULTS: Map<String, Double> by lazy { defaultsOf(com.chitram.app.BuildConfig.ORDER_DEFAULTS) }

    internal fun defaultsOf(text: String): Map<String, Double> {
        val o = runCatching { Json.parseToJsonElement(text) as? JsonObject }.getOrNull() ?: JsonObject(emptyMap())
        val out = LinkedHashMap<String, Double>()
        for ((k, v) in o) (v as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull?.takeIf { it.isFinite() }?.let { out[k] = it }
        return out
    }

    /** Safe weights: a missing or unusable value is the default, the rest is held to 0..10. */
    fun weightsOf(raw: JsonElement?): Map<String, Double> {
        val o = raw as? JsonObject
        return DEFAULTS.mapValues { (k, d) ->
            (o?.get(k) as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull?.takeIf { it.isFinite() }?.coerceIn(0.0, MAX_WEIGHT) ?: d
        }
    }

    /** 0 below 480p or unknown, then one step for each of 480, 720, 1080, 1440, 2160. */
    fun qualityStep(height: Int): Int = STEPS.count { height >= it }

    /** What [row] pays to pass [above]. Being better at something earns nothing back. */
    fun cost(row: Facts, above: Facts, w: Map<String, Double>): Double {
        fun gap(r: Double?, a: Double?, bad: Boolean): Double =
            if (r == null || a == null) 0.0 else maxOf(0.0, if (bad) r - a else a - r)
        return gap(row.bad, above.bad, true) * w.getValue("bad") +
            gap(row.learned, above.learned, false) * w.getValue("learned") +
            gap(row.step, above.step, false) * w.getValue("quality")
    }

    /**
     * Indexes of [items] in their new order. [extra] is a surface cost for row i to
     * pass row j (Telugu tier, HLS, the vaplayer rule), added to [cost]; 0 on the server.
     */
    fun order(items: List<Item>, weights: Map<String, Double>, extra: (Int, Int) -> Double = { _, _ -> 0.0 }): List<Int> {
        val w = if (weights.keys.containsAll(DEFAULTS.keys)) weights else DEFAULTS + weights
        val out = ArrayList<Int>(items.size)
        items.forEachIndexed { i, row ->
            var at = out.size
            while (at > 0) {
                val j = out[at - 1]
                val above = items[j]
                if (above.group != row.group || !(row.lift - above.lift > cost(row.facts, above.facts, w) + extra(i, j) + 1e-9)) break
                at -= 1
            }
            out.add(at, i)
        }
        return out
    }

    /**
     * Admin order as a share of the `admin` weight, by provider id: the first gets 1,
     * the last 1/n, no order none. The server's lib/ordering/lift.js adminLifts
     * divided by the weight (web: web/lib/player/lift.js adminShares).
     */
    fun adminShares(records: Collection<ProviderRecord>): Map<String, Double> {
        val ordered = records.filter { it.order != null }.sortedBy { it.order!! }
        return ordered.mapIndexed { i, r -> r.id to (ordered.size - i).toDouble() / ordered.size }.toMap()
    }

    /** Weights of the live resolve-config `ordering`, else the shipped defaults. Swapped whole. */
    @Volatile var weights: Map<String, Double> = emptyMap()
        get() = field.ifEmpty { DEFAULTS }
        private set

    fun use(w: Map<String, Double>) { weights = w }
}
