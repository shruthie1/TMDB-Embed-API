package com.chitram.app.player

import com.chitram.app.data.Source

/**
 * A row whose first segment its origin refused (403/404/410) is kept, marked
 * bytesRefused: it sinks inside its language and is logged. No row or language
 * is dropped. The start race (RowRace) took over the 1.2.83 background scout.
 */
object PreCheck {
    /** [rows] with [ids] marked bytesRefused: same rows, same order, same languages. */
    fun mark(rows: List<Source>, ids: Set<String>): List<Source> =
        if (ids.isEmpty()) rows else rows.map { if (it.id in ids && !it.bytesRefused) it.copy(bytesRefused = true) else it }
}
