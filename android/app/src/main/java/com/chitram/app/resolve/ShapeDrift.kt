package com.chitram.app.resolve

/**
 * Self-heal signal (server twin: the canary's "drift"): an on-device resolver got
 * a page it does not parse, such as a new stream field. Never reported as "not
 * listed": an unread stream is a lost language (CLAUDE.md rule 1). The resolve's
 * Outcome carries it ([OnDeviceResolver.Outcome.drift]) for the event reporter.
 *
 * `reason`: what did not match ("unparsed stream field", "orionStreams missing").
 * `fields`: the page keys behind it, names only, no values.
 */
data class ShapeDrift(
    val provider: String,
    val tmdbId: Long,
    val host: String,
    val reason: String,
    val fields: List<String>,
)

/** Thrown by a resolver on a [ShapeDrift]: a failure the Check row shows, never an empty answer. */
class ShapeDriftException(val drift: ShapeDrift) :
    StepException("${drift.provider} page", 0, "page shape changed (${drift.reason}): ${drift.fields.joinToString(",")}")
