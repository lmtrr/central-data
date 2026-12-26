package dev.centraldata.sidecar

import com.fasterxml.jackson.core.JsonFactory
import com.fasterxml.jackson.core.StreamReadConstraints
import com.fasterxml.jackson.core.StreamWriteConstraints
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule

/** A Zeppelin result or a Kafka message can be longer than the default limit of Jackson (20 million characters). */
private const val MAX_TEXT_CHARS = 100_000_000

/** The shell reads a maximum of 128 levels. */
private const val MAX_LEVELS = 120

internal fun jsonFactory(): JsonFactory = JsonFactory.builder()
    .streamReadConstraints(StreamReadConstraints.builder().maxStringLength(MAX_TEXT_CHARS).build())
    .streamWriteConstraints(StreamWriteConstraints.builder().maxNestingDepth(MAX_LEVELS).build())
    .build()

internal fun sidecarMapper(): ObjectMapper = ObjectMapper(jsonFactory()).registerKotlinModule()
