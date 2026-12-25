package com.chitram.app

import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * PlayerScreen runs `LaunchedEffect(req) { vm.start(req) }` with the request it was
 * opened with. After Next episode the VM plays episode 2 while that req is still
 * episode 1, so the effect must never run again for the same screen. Two facts keep
 * it from running (traced 2026-12-25); this pins both:
 * 1. Rotation, screen size and uiMode changes do not recreate the activity (manifest
 *    configChanges), so the composition and the effect survive them.
 * 2. Any real recreation (locale, font scale, process restore) builds a new nav that
 *    starts at Home: the stack is a plain `remember`, never saved, so no Player screen
 *    comes back with the old req.
 */
class PlayerRestartGuardTest {
    private fun read(p: String) = listOf(File("src/main/$p"), File("app/src/main/$p")).first { it.exists() }.readText()

    @Test fun configChangesKeepThePlayerComposition() {
        val m = read("AndroidManifest.xml")
        val changes = Regex("""android:configChanges="([^"]+)"""").find(m)!!.groupValues[1].split('|')
        for (c in listOf("orientation", "screenSize", "screenLayout", "smallestScreenSize", "uiMode", "keyboardHidden"))
            assertTrue("configChanges keeps $c", c in changes)
    }

    @Test fun aRecreatedActivityStartsAtHomeNotTheOldPlayer() {
        val main = read("java/com/chitram/app/MainActivity.kt")
        assertTrue("nav is not restored across recreation", "val nav = remember { app.prefs.seedDefault(); Nav(Screen.Home) }" in main)
        assertTrue("never saved", "rememberSaveable" !in main)
    }

    @Test fun theStartEffectIsKeyedOnTheOpeningRequestOnly() {
        val screen = read("java/com/chitram/app/ui/common/PlayerScreen.kt")
        assertTrue("LaunchedEffect(req) { vm.start(req) }" in screen)
    }
}
