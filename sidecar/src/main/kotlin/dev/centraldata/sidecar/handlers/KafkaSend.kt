package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.optionalNumber
import dev.centraldata.sidecar.requireText
import org.apache.kafka.clients.CommonClientConfigs
import org.apache.kafka.clients.admin.Admin
import org.apache.kafka.clients.producer.KafkaProducer
import org.apache.kafka.clients.producer.Producer
import org.apache.kafka.clients.producer.ProducerConfig
import org.apache.kafka.clients.producer.ProducerRecord
import org.apache.kafka.common.errors.NetworkException
import org.apache.kafka.common.errors.NotEnoughReplicasAfterAppendException
import org.apache.kafka.common.errors.RecordTooLargeException
import org.apache.kafka.common.errors.TimeoutException
import org.apache.kafka.common.errors.TopicAuthorizationException
import org.apache.kafka.common.header.Header
import org.apache.kafka.common.header.internals.RecordHeader
import org.apache.kafka.common.serialization.ByteArraySerializer

private const val UNKNOWN_SEND_RESULT = "Kafka did not confirm the message. " +
    "The app does not know if Kafka stored it. Read the newest messages of the topic before you send it again."

private const val PRODUCER_MEMORY_BYTES = 32 * 1024 * 1024

// This is not a data class, because an array has no useful equals().
internal class OutgoingMessage(
    val topic: String,
    val partition: Int?,
    val key: ByteArray?,
    val value: ByteArray?,
    val headers: List<Header>,
) {
    companion object {
        fun from(params: JsonNode?): OutgoingMessage = OutgoingMessage(
            topic = params.requireText("topic"),
            partition = params.optionalNumber("partition", 0L..Int.MAX_VALUE)?.toInt(),
            key = optionalBytes(params, "key"),
            value = optionalBytes(params, "value"),
            headers = headers(params),
        )

        // An empty text is a valid key or value, and it is not the same as no key or no value.
        private fun optionalBytes(params: JsonNode?, name: String): ByteArray? =
            if (params == null || !params.hasNonNull(name)) null else params.requireText(name).toByteArray()

        private fun headers(params: JsonNode?): List<Header> {
            val rows = params?.get("headers")?.takeIf { !it.isNull } ?: return emptyList()
            if (!rows.isArray) throw InvalidParamsException("headers must be a list")
            return rows.map(::header)
        }

        private fun header(row: JsonNode): Header {
            val key = row.requireText("key").ifEmpty { throw InvalidParamsException("A header needs a key") }
            return RecordHeader(key, row.requireText("value").toByteArray())
        }
    }
}

internal fun KafkaSettings.producerProperties(): Map<String, Any> {
    val timeoutMs = timeout.toMillis().toInt()
    // The producer does not know this setting of the other clients.
    return clientProperties() - CommonClientConfigs.DEFAULT_API_TIMEOUT_MS_CONFIG + mapOf(
        ProducerConfig.KEY_SERIALIZER_CLASS_CONFIG to ByteArraySerializer::class.java,
        ProducerConfig.VALUE_SERIALIZER_CLASS_CONFIG to ByteArraySerializer::class.java,
        ProducerConfig.ACKS_CONFIG to "all",
        // An old cluster needs an extra permission for an idempotent producer.
        ProducerConfig.ENABLE_IDEMPOTENCE_CONFIG to false,
        // Without idempotence, a retry can store the message two times.
        ProducerConfig.RETRIES_CONFIG to 0,
        ProducerConfig.LINGER_MS_CONFIG to 0,
        // A topic can accept more than the default limit of the producer (1 MB). The broker knows the limit of the topic.
        ProducerConfig.MAX_REQUEST_SIZE_CONFIG to PRODUCER_MEMORY_BYTES,
        ProducerConfig.BUFFER_MEMORY_CONFIG to PRODUCER_MEMORY_BYTES.toLong(),
        ProducerConfig.MAX_BLOCK_MS_CONFIG to connectTimeout.toMillis(),
        ProducerConfig.DELIVERY_TIMEOUT_MS_CONFIG to timeoutMs,
    )
}

internal fun <T> KafkaSettings.withProducer(write: (Producer<ByteArray, ByteArray>) -> T): T = connect {
    val producer = KafkaProducer<ByteArray, ByteArray>(producerProperties())
    try {
        write(producer)
    } finally {
        producer.close(CLOSE_TIMEOUT)
    }
}

/** A broker can create an unknown topic when a producer asks for it, so this check comes before the send. */
internal fun requireTarget(admin: Admin, message: OutgoingMessage) {
    val topic = describeTopic(admin, message.topic)
    if (message.partition == null || topic.partitions().any { it.partition() == message.partition }) return
    throw InvalidParamsException("The topic ${message.topic} has no partition ${message.partition}")
}

internal fun sendMessage(producer: Producer<ByteArray, ByteArray>, message: OutgoingMessage): Map<String, Any> {
    val record = ProducerRecord(message.topic, message.partition, message.key, message.value, message.headers)
    val stored = try {
        producer.send(record).await()
    } catch (e: TimeoutException) {
        throw RuntimeException(UNKNOWN_SEND_RESULT)
    } catch (e: NetworkException) {
        // The connection can end after the broker stored the message and before its answer arrives.
        throw RuntimeException(UNKNOWN_SEND_RESULT)
    } catch (e: NotEnoughReplicasAfterAppendException) {
        // The leader stored the message, but too few replicas confirmed it.
        throw RuntimeException(UNKNOWN_SEND_RESULT)
    } catch (e: RecordTooLargeException) {
        throw RuntimeException("The message is too large. ${e.message}")
    } catch (e: TopicAuthorizationException) {
        throw RuntimeException("Kafka does not let this user write to the topic ${message.topic}")
    }
    return mapOf("partition" to stored.partition(), "offset" to stored.offset())
}
