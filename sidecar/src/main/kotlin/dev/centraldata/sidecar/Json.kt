package dev.centraldata.sidecar

import com.fasterxml.jackson.core.JsonFactory
import com.fasterxml.jackson.core.StreamReadConstraints
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule

/** A Zeppelin result or a Kafka message can be longer than the default limit of Jackson (20 million characters). */
private const val MAX_TEXT_CHARS = 100_000_000

internal fun jsonFactory(): JsonFactory = JsonFactory.builder()
    .streamReadConstraints(StreamReadConstraints.builder().maxStringLength(MAX_TEXT_CHARS).build())
    .build()

internal fun sidecarMapper(): ObjectMapper = ObjectMapper(jsonFactory()).registerKotlinModule()
