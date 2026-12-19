package com.chitram.app

import com.chitram.app.player.AudioChoice
import com.chitram.app.player.AudioChoice.Track
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** Owner 2026-12-19: Telugu 5.1 over Telugu 2.0 when the device plays 5.1. */
class AudioChannelChoiceTest {
    private val te20 = Track(group = 1, index = 0, channels = 2, selected = true)
    private val te51 = Track(group = 2, index = 0, channels = 6, selected = false)

    @Test fun aDeviceThatPlaysSixChannelsGetsTelugu51EvenWhen20IsSelected() {
        assertEquals(te51, AudioChoice.best(listOf(te20, te51), maxChannels = 8))
    }

    @Test fun aStereoDeviceKeepsTelugu20() {
        assertEquals(te20, AudioChoice.best(listOf(te20, te51), maxChannels = 2))
    }

    @Test fun onlyTelugu51OnAStereoDeviceStillPlaysTelugu() {
        assertEquals(te51, AudioChoice.best(listOf(te51), maxChannels = 2))
    }

    @Test fun equalChannelsKeepTheSelectedTrackThenListOrder() {
        val a = Track(0, 0, 6, selected = false)
        val b = Track(0, 1, 6, selected = true)
        assertEquals(b, AudioChoice.best(listOf(a, b), 8))
        assertEquals(a, AudioChoice.best(listOf(a, b.copy(selected = false)), 8))
    }

    @Test fun unsetChannelCountCountsAsStereo() {
        val unset = Track(0, 0, -1, selected = true)
        assertEquals(te51, AudioChoice.best(listOf(unset, te51), 8))
        assertEquals(unset, AudioChoice.best(listOf(unset, te51), 2))
    }

    @Test fun noTracksNoPick() {
        assertNull(AudioChoice.best(emptyList(), 8))
    }
}
