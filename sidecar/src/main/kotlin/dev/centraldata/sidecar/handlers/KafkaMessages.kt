package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.optionalNumber
import dev.centraldata.sidecar.optionalText
import dev.centraldata.sidecar.requireNumber
import dev.centraldata.sidecar.requireText
import org.apache.kafka.clients.consumer.Consumer
import org.apache.kafka.clients.consumer.ConsumerRecord
import org.apache.kafka.clients.consumer.OffsetAndTimestamp
import org.apache.kafka.common.TopicPartition
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.time.Duration
import java.util.PriorityQueue

private const val MAX_MESSAGES = 500
private val READ_TIME_LIMIT = Duration.ofSeconds(5)
private val SEARCH_TIME_LIMIT = Duration.ofSeconds(20)
private val POLL_TIME = Duration.ofMillis(250)
private const val WINDOW_GROWTH = 4L
private const val MAX_VALUE_BYTES = 64 * 1024
private const val MAX_KEY_BYTES = 4 * 1024
private const val MAX_HEADERS = 100
private const val HEX_PREVIEW_BYTES = 64

internal enum class StartPosition { LATEST, EARLIEST, OFFSET, TIME }

internal class MessageRequest(
    val topic: String,
    val partition: Int?,
    val from: StartPosition,
    val offset: Long,
    val time: Long,
    val limit: Int,
    val contains: String?,
) {
    companion object {
        fun from(params: JsonNode?): MessageRequest {
            val from = StartPosition.entries.find { it.name.lowercase() == params.requireText("from") }
                ?: throw InvalidParamsException("from must be latest, earliest, offset or time")
            return MessageRequest(
                topic = params.requireText("topic"),
                partition = params.optionalNumber("partition", 0L..Int.MAX_VALUE)?.toInt(),
                from = from,
                offset = if (from == StartPosition.OFFSET) params.requireNumber("offset", 0L..Long.MAX_VALUE) else 0L,
                time = if (from == StartPosition.TIME) params.requireNumber("time", 0L..Long.MAX_VALUE) else 0L,
                limit = params.requireNumber("limit", 1L..MAX_MESSAGES).toInt(),
                contains = params.optionalText("contains"),
            )
        }
    }
}

internal data class KafkaMessage(
    val partition: Int,
    val offset: Long,
    val timestamp: Long?,
    val key: String?,
    val value: String?,
    val headers: List<KafkaHeader>,
    val keyBinary: Boolean,
    val valueBinary: Boolean,
    val truncated: Boolean,
    val keySchema: String? = null,
    val valueSchema: String? = null,
)

internal data class KafkaHeader(val key: String, val value: String?, val binary: Boolean)

/** The page is complete when it has all messages of the partitions that have a leader. */
internal data class MessagePage(val messages: List<KafkaMessage>, val complete: Boolean, val scanned: Int,
    val leaderless: List<Int>, val registryError: String? = null)

internal fun readMessages(
    consumer: Consumer<ByteArray, ByteArray>,
    request: MessageRequest,
    connectTimeout: Duration,
    decoder: MessageDecoder? = null,
    timeLimit: Duration = if (request.contains == null) READ_TIME_LIMIT else SEARCH_TIME_LIMIT,
): MessagePage {
    val known = consumer.partitionsFor(request.topic, connectTimeout).orEmpty()
    if (known.isEmpty()) throw InvalidParamsException("The topic ${request.topic} does not exist")
    val wanted = known.filter { request.partition == null || it.partition() == request.partition }
    if (wanted.isEmpty()) {
        throw InvalidParamsException("The topic ${request.topic} has no partition ${request.partition}")
    }
    val (led, leaderless) = wanted.partition { it.leader().isAvailable() }
    val readable = led.map { TopicPartition(it.topic(), it.partition()) }
    if (readable.isEmpty()) throw RuntimeException("No partition of ${request.topic} that you selected has a leader")

    val begin = consumer.beginningOffsets(readable, connectTimeout)
    val end = consumer.endOffsets(readable, connectTimeout)
    val collector = MessageCollector(request.limit, request.contains, messageOrder(request), decoder)
    // The search for the start offsets has its own timeout, so the time to read starts after it.
    fun reader() = RangeReader(consumer, collector, System.nanoTime() + timeLimit.toNanos())
    val finished = if (request.from == StartPosition.LATEST) {
        reader().readBackward(begin, end)
    } else {
        val start = startOffsets(consumer, request, begin, end, connectTimeout)
        reader().readForward(readable.associateWith { start.getValue(it) until end.getValue(it) })
    }
    return MessagePage(collector.messages(), finished, collector.scanned,
        leaderless.map { it.partition() }.sorted(), decoder?.error)
}

private fun startOffsets(
    consumer: Consumer<ByteArray, ByteArray>,
    request: MessageRequest,
    begin: Map<TopicPartition, Long>,
    end: Map<TopicPartition, Long>,
    timeout: Duration,
): Map<TopicPartition, Long> {
    if (request.from != StartPosition.TIME) return begin.mapValues { maxOf(it.value, request.offset) }
    // Kafka gives a null value for a partition without a message at or after the time.
    val found: Map<TopicPartition, OffsetAndTimestamp?> =
        consumer.offsetsForTimes(begin.keys.associateWith { request.time }, timeout)
    return begin.keys.associateWith { found[it]?.offset() ?: end.getValue(it) }
}

/** The first message in this order is the first message in the result. */
private fun messageOrder(request: MessageRequest): Comparator<KafkaMessage> {
    // Producers can set the timestamps, so only the offset gives the order in one partition.
    val ascending: Comparator<KafkaMessage> =
        if (request.partition != null) compareBy { it.offset }
        else compareBy({ it.timestamp ?: 0 }, { it.offset }, { it.partition })
    return if (request.from == StartPosition.LATEST) ascending.reversed() else ascending
}

private class MessageCollector(
    val limit: Int,
    private val contains: String?,
    private val order: Comparator<KafkaMessage>,
    private val decoder: MessageDecoder?,
) {
    var scanned = 0
        private set
    private val kept = PriorityQueue(order.reversed())
    private val counts = mutableMapOf<TopicPartition, Int>()

    fun add(record: ConsumerRecord<ByteArray, ByteArray>) {
        scanned++
        val key = decoder?.decode(record.key())
        val value = decoder?.decode(record.value())
        if (contains != null && !hasText(record.value(), value, contains) && !hasText(record.key(), key, contains)) return
        counts.merge(TopicPartition(record.topic(), record.partition()), 1, Int::plus)
        kept.add(kafkaMessage(record, key, value))
        if (kept.size > limit) kept.poll()
    }

    fun isFull(partition: TopicPartition): Boolean = (counts[partition] ?: 0) >= limit

    fun messages(): List<KafkaMessage> = kept.sortedWith(order)
}

private fun hasText(bytes: ByteArray?, decoded: SchemaText?, text: String): Boolean =
    (decoded?.text ?: bytes?.let { String(it, Charsets.UTF_8) })?.contains(text, ignoreCase = true) == true

private class RangeReader(
    private val consumer: Consumer<ByteArray, ByteArray>,
    private val collector: MessageCollector,
    private val deadline: Long,
) {
    fun readForward(ranges: Map<TopicPartition, LongRange>): Boolean = read(ranges, stopWhenFull = true)

    /**
     * Reads the end of each partition. Compaction and transactions leave gaps in the offsets.
     * Thus a range can have too few messages, and then an older and larger range is read.
     */
    fun readBackward(begin: Map<TopicPartition, Long>, end: Map<TopicPartition, Long>): Boolean {
        var window = collector.limit.toLong()
        var upper = end
        while (true) {
            val open = upper.filter { (key, offset) -> offset > begin.getValue(key) && !collector.isFull(key) }
            if (open.isEmpty()) return true
            val ranges = open.mapValues { (key, offset) -> maxOf(begin.getValue(key), offset - window) until offset }
            if (!read(ranges, stopWhenFull = false)) return false
            upper = ranges.mapValues { it.value.first }
            window *= WINDOW_GROWTH
        }
    }

    private fun read(ranges: Map<TopicPartition, LongRange>, stopWhenFull: Boolean): Boolean {
        val pending = ranges.filterValues { !it.isEmpty() }.toMutableMap()
        consumer.assign(pending.keys)
        pending.forEach { (key, range) -> consumer.seek(key, range.first) }
        while (pending.isNotEmpty()) {
            val left = Duration.ofNanos(deadline - System.nanoTime())
            if (left.isNegative || left.isZero) return false
            for (record in consumer.poll(minOf(left, POLL_TIME))) {
                // The schema of a record can need a slow request to the registry.
                if (System.nanoTime() > deadline) return false
                val key = TopicPartition(record.topic(), record.partition())
                val inRange = pending[key]?.contains(record.offset()) == true
                if (inRange && !(stopWhenFull && collector.isFull(key))) collector.add(record)
            }
            val finished = pending.filter { (key, range) ->
                consumer.position(key) > range.last || (stopWhenFull && collector.isFull(key))
            }
            if (finished.isEmpty()) continue
            pending -= finished.keys
            consumer.assign(pending.keys)
        }
        return true
    }
}

internal fun kafkaMessage(
    record: ConsumerRecord<ByteArray, ByteArray>,
    keyText: SchemaText? = null,
    valueText: SchemaText? = null,
): KafkaMessage {
    val key = decode(keyText?.text?.toByteArray() ?: record.key(), MAX_KEY_BYTES)
    val value = decode(valueText?.text?.toByteArray() ?: record.value(), MAX_VALUE_BYTES)
    val allHeaders = record.headers().toArray()
    val headers = allHeaders.take(MAX_HEADERS).map { it.key() to decode(it.value(), MAX_KEY_BYTES) }
    return KafkaMessage(
        partition = record.partition(),
        offset = record.offset(),
        timestamp = record.timestamp().takeIf { it != ConsumerRecord.NO_TIMESTAMP },
        key = key.text,
        value = value.text,
        headers = headers.map { (name, content) -> KafkaHeader(name, content.text, content.binary) },
        keyBinary = key.binary,
        valueBinary = value.binary,
        truncated = key.truncated || value.truncated || headers.any { it.second.truncated } ||
            allHeaders.size > MAX_HEADERS,
        keySchema = keyText?.schema,
        valueSchema = valueText?.schema,
    )
}

private class Decoded(val text: String?, val binary: Boolean, val truncated: Boolean)

private fun decode(bytes: ByteArray?, maxBytes: Int): Decoded {
    if (bytes == null) return Decoded(null, binary = false, truncated = false)
    val truncated = bytes.size > maxBytes
    val head = if (truncated) bytes.copyOf(maxBytes) else bytes
    val length = if (truncated) head.size - incompleteUtf8Tail(head) else head.size
    val text = strictUtf8(head, length)
    if (text != null) return Decoded(text, binary = false, truncated = truncated)
    val preview = bytes.take(HEX_PREVIEW_BYTES).joinToString(" ") { "%02x".format(it) }
    return Decoded(preview, binary = true, truncated = bytes.size > HEX_PREVIEW_BYTES)
}

// A zero byte is valid UTF-8, but it shows a binary format, for example an Avro message with a schema ID.
internal fun strictUtf8(bytes: ByteArray, length: Int = bytes.size): String? = try {
    Charsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes, 0, length)).toString().takeIf { '\u0000' !in it }
} catch (e: CharacterCodingException) {
    null
}
