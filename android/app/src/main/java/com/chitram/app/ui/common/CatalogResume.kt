package com.chitram.app.ui.common

import androidx.compose.runtime.Composable
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import androidx.lifecycle.compose.LifecycleResumeEffect

/** Refresh expired catalog rows/private signals on return without changing focus. */
@Composable
fun CatalogResume(onResume: () -> Unit) {
    val current = rememberUpdatedState(onResume)
    LifecycleResumeEffect(Unit) {
        current.value()
        onPauseOrDispose { }
    }
}

/**
 * While Home is on screen (resumed), ask for the hero again when it expires
 * ([delayMs]: HomeVm.heroRefreshInMs, never under the contract floor). Paused
 * or left: no requests; the next resume runs [CatalogResume] first. Web twin:
 * the hero refresh effect in app/page.jsx.
 */
@Composable
fun HeroRefresh(delayMs: suspend () -> Long, refresh: suspend () -> Unit) {
    val scope = rememberCoroutineScope()
    val wait = rememberUpdatedState(delayMs)
    val run = rememberUpdatedState(refresh)
    LifecycleResumeEffect(Unit) {
        val job = scope.launch { heroRefreshLoop({ wait.value() }, { run.value() }) }
        onPauseOrDispose { job.cancel() }
    }
}

/** The [HeroRefresh] loop, apart from Compose so a test can run it on virtual time. */
internal suspend fun heroRefreshLoop(delayMs: suspend () -> Long, refresh: suspend () -> Unit) {
    while (kotlin.coroutines.coroutineContext.isActive) { delay(delayMs()); refresh() }
}
