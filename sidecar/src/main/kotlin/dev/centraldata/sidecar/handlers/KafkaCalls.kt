package dev.centraldata.sidecar.handlers

import org.apache.kafka.common.KafkaFuture
import org.apache.kafka.common.errors.ApiException
import java.util.concurrent.ExecutionException
import java.util.concurrent.Future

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
