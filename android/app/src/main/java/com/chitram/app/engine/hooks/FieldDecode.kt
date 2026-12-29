package com.chitram.app.engine.hooks

/**
 * decode.field (Node jsonSource3.decodeLinks, wave 2 W2): the record's value hook runs once per
 * link on the raw value of the named field (only 'url'). A link whose hook fails, or whose plain
 * text is not a link, loses its value and is dropped later; every tried link failing is an error
 * (the key heal reads it). Generic: no site names.
 */
object FieldDecode {
    /** One link's outcome: the plain text (null when dropped), and why it was dropped. */
    class Out(val values: List<String?>, val notes: List<String>)

    /**
     * [raws]: each link's raw value (null or blank: not tried, kept as is). [resolve] turns plain
     * text into a link (null: not a link). Throws [HookError] when every tried link failed.
     */
    fun run(hook: ValueHook, raws: List<String?>, ctx: HookCtx, resolve: (String) -> String?): Out {
        var tried = 0
        var failed = 0
        var keyFails = 0
        var last = ""
        val notes = ArrayList<String>()
        val out = raws.mapIndexed { i, raw ->
            if (raw.isNullOrBlank()) return@mapIndexed raw
            tried++
            try {
                val v = hook.decode(raw, ctx).trim()
                if (resolve(v) == null) { notes += "link $i decoded value is not a URL, dropped"; null } else v
            } catch (e: Exception) {
                failed++
                if (e is HookError && e.keyError) keyFails++
                last = (e.message ?: e.javaClass.simpleName).take(80)
                notes += "link $i decode failed: $last"
                null
            }
        }
        if (tried > 0 && failed == tried) throw HookError("failed on every link: $last", keyError = keyFails == failed)
        return Out(out, notes)
    }
}
