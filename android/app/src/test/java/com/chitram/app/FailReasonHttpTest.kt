package com.chitram.app

import com.chitram.app.player.FailPolicy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** 2026-12-21: the failure reason names the HTTP status, so the VM can sink a dead host. */
class FailReasonHttpTest {
    @Test fun statusIsAppended() {
        assertEquals("ERROR_CODE_IO_BAD_HTTP_STATUS http 403", FailPolicy.errorName("ERROR_CODE_IO_BAD_HTTP_STATUS", 403))
    }

    @Test fun noStatusNoSuffix() {
        assertEquals("ERROR_CODE_IO_NETWORK_CONNECTION_FAILED", FailPolicy.errorName("ERROR_CODE_IO_NETWORK_CONNECTION_FAILED", null))
        assertEquals("ERROR_CODE_DECODING_FAILED", FailPolicy.errorName("ERROR_CODE_DECODING_FAILED", 0))
    }

    /** The server's reason cap is 60 chars (lib/events/schema.js maskUrls): the status must fit. */
    @Test fun statusFitsTheServerCap() {
        val reason = "multimovies: " + FailPolicy.errorName("ERROR_CODE_IO_BAD_HTTP_STATUS", 403)
        assertTrue(reason.length <= 60)
        assertTrue(Regex("""\bhttp (403|404|410)\b""").containsMatchIn(reason))
    }
}
