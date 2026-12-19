package com.chitram.app
import com.chitram.app.data.*
import com.chitram.app.player.*
import org.junit.Assert.*
import org.junit.Test

class TeluguMenuOrderTest {
    private fun row(id:String,height:Int,languages:List<String>,progressive:Boolean=false,unsupported:Boolean=false):Source =
        Ranking.toSource(RawStream(url="https://fixture/$id.${if(progressive)"mp4" else "m3u8"}",provider=id,quality="${height}p",languages=languages,selectableAudio=true),0,CodecSupport{_,_->true})!!.copy(id=id,unsupported=unsupported)
    @Test fun teluguThenQualityBeforeFormatAndUnsupportedLast(){
        val rows=listOf(row("hi4k",2160,listOf("Hindi")),row("te480",480,listOf("te")),row("te1080",1080,listOf("tel")),row("te4k",2160,listOf("Telugu"),true),row("bad",4320,listOf("Telugu"),unsupported=true))
        val ids=rows.map{it.id}
        assertEquals(listOf("te4k","te1080","te480","hi4k","bad"),Ranking.menuOrder(rows).map{it.id});assertEquals(ids,rows.map{it.id})
    }
    @Test fun teluguVisibleBeforeSummaryTruncation(){
        val source=row("netmirror",1080,listOf("English","Hindi","Kannada","Malayalam","Tamil","Telugu"))
        assertEquals(listOf("Telugu","English","Hindi"),MenuPresentation.languages(listOf(source)).take(3));assertEquals("English",source.languages.first())
    }
    @Test fun newOnDemandTeluguReordersProviderGroups(){
        val hi=row("HindiServer",2160,listOf("Hindi"));val te=row("NetMirror",720,listOf("Telugu"));val fresh=row("MultiMovies",2160,listOf("Telugu"))
        assertEquals(listOf("NetMirror","HindiServer"),MenuPresentation.providers(listOf(hi,te)).map{it.first().provider})
        assertEquals(listOf("MultiMovies","NetMirror","HindiServer"),MenuPresentation.providers(listOf(hi,te,fresh)).map{it.first().provider})
    }
    @Test fun catalogueOnlyTeluguIsNotPromoted(){
        val catalog=row("catalog",2160,listOf("Hindi")).copy(catalogLanguages=listOf("Telugu"));val te=row("real",480,listOf("Telugu"))
        assertEquals(listOf("Hindi"),AudioChoice.languages(catalog));assertEquals("real",Ranking.menuOrder(listOf(catalog,te)).first().id)
    }
    @Test fun teluguAudioSectionFirstPreservesTrackKeysSelectionAndMeaning(){
        val hi=MenuItem("trk:0:0","Hindi",selected=true,group="In this stream");val ta=MenuItem("lang:Tamil","Tamil",group="Other servers");val te=MenuItem("lang:Telugu","Telugu",group="Other servers")
        val out=MenuPresentation.audioRows(listOf(hi,ta,te))
        assertEquals(listOf("lang:Telugu","lang:Tamil","trk:0:0"),out.map{it.key});assertTrue(out.last().selected);assertEquals("Other servers",out.first().group)
    }
    @Test fun noTeluguOrdersQualityAndKeepsEqualQualityStable(){
        assertEquals(listOf("a","b","low"),Ranking.menuOrder(listOf(row("low",480,listOf("Hindi")),row("a",1080,listOf("Tamil")),row("b",1080,listOf("English")))).map{it.id})
    }
    @Test fun providerSummaryDoesNotPromiseUnsupportedTeluguButItsRowRetainsTheLanguage(){
        val hi=row("same",1080,listOf("Hindi"));val te=row("same",2160,listOf("Telugu"),unsupported=true)
        assertEquals(listOf("Hindi"),MenuPresentation.summaryLanguages(listOf(hi,te)))
        assertTrue(MenuPresentation.summaryLanguages(listOf(te)).isEmpty())
        assertEquals(listOf("Telugu"),MenuPresentation.languages(listOf(te)))
    }

}
