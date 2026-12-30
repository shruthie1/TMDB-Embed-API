package com.chitram.app

import com.chitram.app.resolve.ResolveConfig
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

/** Test helper: the strings served at field [f] of section [id] (a list or one value), or null when not served. */
fun ResolveConfig.served(id: String, f: String): List<String>? = when (val v = sections[id]?.get(f)) {
    is JsonArray -> v.mapNotNull { (it as? JsonPrimitive)?.contentOrNull }
    is JsonPrimitive -> listOfNotNull(v.contentOrNull)
    else -> null
}
