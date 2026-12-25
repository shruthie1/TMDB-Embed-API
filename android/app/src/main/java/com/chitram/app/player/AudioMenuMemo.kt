package com.chitram.app.player

import com.chitram.app.data.Source

/**
 * The Audio sheet for the last inputs (PlayerVm.audioItems). The controls' top chip asks on
 * every recomposition, twice a second while they show (the position tick). Fire TV 1.2.99
 * (Leo, 113 rows): each ask rebuilt the sheet and Main waited 1372 ms on the GC inside it.
 * The same objects in give the same list out; any new input builds it again. Main thread only.
 */
class AudioMenuMemo {
    private var tracks: Any? = null
    private var sources: List<Source>? = null
    private var current: Source? = null
    private var unnamed: String? = null
    private var curLang: String? = null
    private var items: List<MenuItem>? = null

    fun get(tracks: Any, sources: List<Source>, current: Source?, unnamed: String?, curLang: String?, build: () -> List<MenuItem>): List<MenuItem> {
        val last = items
        if (last != null && tracks === this.tracks && sources === this.sources && current === this.current && unnamed == this.unnamed && curLang == this.curLang) return last
        return build().also {
            this.tracks = tracks; this.sources = sources; this.current = current; this.unnamed = unnamed; this.curLang = curLang; items = it
        }
    }
}
