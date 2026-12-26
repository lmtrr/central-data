package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.JsonNode

fun JsonNode?.requireText(name: String): String =
    this?.get(name)?.takeIf { it.isTextual }?.asText()
        ?: throw InvalidParamsException("Missing or invalid param: $name")

fun JsonNode.requireNode(name: String): JsonNode =
    this.get(name)?.takeIf { !it.isNull }
        ?: throw InvalidParamsException("Missing or invalid param: $name")

/** The exact text, or null when it is empty. */
internal fun JsonNode?.optionalText(name: String): String? =
    this?.get(name)?.takeIf { it.isTextual }?.asText()?.takeIf { it.isNotEmpty() }

/** The text without the spaces around it, or null when only spaces remain. Do not use it for a password. */
internal fun JsonNode?.optionalName(name: String): String? = optionalText(name)?.trim()?.takeIf { it.isNotEmpty() }

internal fun JsonNode?.optionalNumber(name: String, range: LongRange): Long? =
    if (this == null || !hasNonNull(name)) null else requireNumber(name, range)

internal fun JsonNode?.requireNumber(name: String, range: LongRange): Long =
    this?.get(name)?.takeIf { it.isIntegralNumber && it.canConvertToLong() }?.asLong()?.takeIf { it in range }
        ?: throw InvalidParamsException("$name must be a whole number from ${range.first} to ${range.last}")
