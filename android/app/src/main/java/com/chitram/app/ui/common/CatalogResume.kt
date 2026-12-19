package com.chitram.app.ui.common

import androidx.compose.runtime.Composable
import androidx.compose.runtime.rememberUpdatedState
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
