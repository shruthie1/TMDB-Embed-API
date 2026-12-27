package com.chitram.app.resolve

/**
 * One row from a master whose ONLY language source is its own
 * #EXT-X-MEDIA:TYPE=AUDIO LANGUAGE tags (server twin lib/media/masterRow.js).
 * Used by VIDOUT and HubCloud (MultiMovies servers).
 *
 * - Audio: the first variant's group only. A master that repeats every
 *   rendition in a failover group (Insertunit did) would double the Audio menu.
 * - An untagged rendition stays unknown: its NAME is not kept, so no label is
 *   read back from it (AudioTrack.label falls back to the name).
 * - DEFAULT stays as the master says. The player picks the viewer's language
 *   (setPreferredAudioLanguages), not the DEFAULT=YES Russian track.
 */
object TaggedHls {
    // Moved to engine/parts/MasterRow.kt (2026-12-26); old name kept for callers.
    fun row(text: String, url: String, provider: String, label: String, headers: Map<String, String>): Resolved? =
        com.chitram.app.engine.parts.MasterRow.row(text, url, provider, label, headers)

    fun langsOf(r: Resolved): String = com.chitram.app.engine.parts.MasterRow.langsOf(r)
}
