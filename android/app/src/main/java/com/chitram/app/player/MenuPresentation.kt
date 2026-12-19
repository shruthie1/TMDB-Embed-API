package com.chitram.app.player

import com.chitram.app.data.ProviderFamilies
import com.chitram.app.data.Ranking
import com.chitram.app.data.Source

/** Presentation only: does not change playback rank, IDs, selections or audio evidence. */
internal object MenuPresentation {
    private fun telugu(value: String) = Ranking.sameLanguage(value,"Telugu")
    fun languages(sources: List<Source>): List<String> = sources.flatMap(AudioChoice::languages)
        .distinctBy { it.lowercase() }.sortedBy { if(telugu(it)) 0 else 1 }
    fun summaryLanguages(sources: List<Source>): List<String> = languages(sources.filterNot { it.unsupported })
    fun providers(sources: List<Source>): List<List<Source>> = Ranking.menuOrder(sources)
        .groupBy { ProviderFamilies.group(it).lowercase() }.values.toList()
    fun audioRows(items: List<MenuItem>): List<MenuItem> = items.groupBy { it.group }.values
        .sortedBy { rows -> if(rows.any { telugu(it.label) }) 0 else 1 }
        .flatMap { rows -> rows.sortedBy { if(telugu(it.label)) 0 else 1 } }
}
