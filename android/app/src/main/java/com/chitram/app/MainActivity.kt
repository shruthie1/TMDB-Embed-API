package com.chitram.app

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.remember
import com.chitram.app.ui.common.Nav
import com.chitram.app.ui.common.Screen
import com.chitram.app.ui.phone.PhoneApp
import com.chitram.app.ui.tv.TvApp

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val app = application as App
        applyLaunchExtras(intent)
        // The app is always dark: light status and navigation bar icons on any
        // system theme (the default follows the system and drew dark icons).
        if (!app.isTv) enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.dark(0xFF06070C.toInt()), // 3-button nav otherwise got a light scrim
        )
        setContent {
            // No first-run language picker: a new install starts with every
            // language (Telugu first) and opens Home. Languages tab changes them.
            val nav = remember { app.prefs.seedDefault(); Nav(Screen.Home) }
            if (app.isTv) TvApp(nav) else PhoneApp(nav)
        }
        // Cold start: a check when due (UpdatePolicy.checkDue), off the main thread; the bar never shows over the player.
        app.updater.checkIfDue(coldStart = true)
    }

    override fun onResume() {
        super.onResume()
        // Back from "install unknown apps" or the installer, then a check if the cooldown has passed.
        (application as App).updater.onForeground()
    }

    override fun onPause() {
        // A finished download waits as Ready: the installer never starts with the app in the back.
        (application as App).updater.onBackground()
        super.onPause()
    }

    override fun onNewIntent(intent: android.content.Intent) {
        super.onNewIntent(intent)
        applyLaunchExtras(intent)
    }

    /** `am start -n com.chitram.app/.MainActivity --ez vmDown true`: mark the VM paused (VmHealth.forceDown). */
    private fun applyLaunchExtras(intent: android.content.Intent?) {
        if (intent?.getBooleanExtra(EXTRA_VM_DOWN, false) == true) (application as App).api.forceVmDown()
    }

    companion object {
        const val EXTRA_VM_DOWN = "vmDown"
    }
}
