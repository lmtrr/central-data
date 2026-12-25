package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import dev.centraldata.sidecar.InvalidParamsException
import org.apache.kafka.common.KafkaFuture
import org.apache.kafka.common.errors.ApiException
import java.util.concurrent.ExecutionException
import java.util.concurrent.Future

internal fun JsonNode?.optionalText(name: String): String? =
    this?.get(name)?.takeIf { it.isTextual }?.asText()?.takeIf { it.isNotEmpty() }

internal fun JsonNode?.optionalNumber(name: String, range: LongRange): Long? =
    if (this == null || !hasNonNull(name)) null else requireNumber(name, range)

internal fun JsonNode?.requireNumber(name: String, range: LongRange): Long =
    this?.get(name)?.takeIf { it.isIntegralNumber && it.canConvertToLong() }?.asLong()?.takeIf { it in range }
        ?: throw InvalidParamsException("$name must be a whole number from ${range.first} to ${range.last}")

internal fun <T> Future<T>.await(): T = try {
    get()
} catch (e: ExecutionException) {
    throw e.cause ?: e
}

internal fun <T> KafkaFuture<T>.awaitOrNull(): T? = try {
    await()
} catch (e: ApiException) {
    null
}
