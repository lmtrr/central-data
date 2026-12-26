package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.optionalNumber
import dev.centraldata.sidecar.requireNumber
import dev.centraldata.sidecar.requireText
import org.apache.kafka.clients.admin.Admin
import org.apache.kafka.clients.admin.AlterConsumerGroupOffsetsOptions
import org.apache.kafka.clients.admin.OffsetSpec
import org.apache.kafka.clients.consumer.OffsetAndMetadata
import org.apache.kafka.common.ConsumerGroupState
import org.apache.kafka.common.KafkaFuture
import org.apache.kafka.common.TopicPartition
import org.apache.kafka.common.errors.ApiException
import org.apache.kafka.common.errors.GroupNotEmptyException
import org.apache.kafka.common.errors.UnknownMemberIdException
import java.time.Duration

internal enum class ResetPosition { EARLIEST, LATEST, TIME, OFFSET }

internal class ResetRequest(
    val groupId: String,
    val topic: String,
    /** Null for all partitions. */
    val partition: Int?,
    val to: ResetPosition,
    val time: Long,
    val offset: Long,
) {
    companion object {
        fun from(params: JsonNode?): ResetRequest {
            val to = ResetPosition.entries.find { it.name.lowercase() == params.requireText("to") }
                ?: throw InvalidParamsException("to must be earliest, latest, time or offset")
            val partition = params.optionalNumber("partition", 0L..Int.MAX_VALUE)?.toInt()
            if (to == ResetPosition.OFFSET && partition == null) {
                throw InvalidParamsException("A reset to an offset needs a partition")
            }
            return ResetRequest(
                groupId = params.requireText("groupId"),
                topic = params.requireText("topic"),
                partition = partition,
                to = to,
                time = if (to == ResetPosition.TIME) params.requireNumber("time", 0L..Long.MAX_VALUE) else 0L,
                offset = if (to == ResetPosition.OFFSET) params.requireNumber("offset", 0L..Long.MAX_VALUE) else 0L,
            )
        }
    }
}

/** Starts no change after [timeout], because the Rust shell then tells the user that the reset failed. */
internal fun resetOffsets(admin: Admin, request: ResetRequest, timeout: Duration): Map<String, Any> {
    val deadline = System.nanoTime() + timeout.toNanos()
    requireEmptyGroup(admin, request.groupId)
    val offsets = targetOffsets(admin, request)
    val remaining = Duration.ofNanos(deadline - System.nanoTime())
    if (!remaining.isPositive) {
        throw RuntimeException("Kafka took too long to answer (more than ${timeout.seconds} s). No offset changed.")
    }
    changeOffsets(admin, request, offsets, remaining)
    val rows = offsets.entries.sortedBy { it.key.partition() }
        .map { (key, offset) -> mapOf("partition" to key.partition(), "offset" to offset) }
    return mapOf("offsets" to rows)
}

private fun requireEmptyGroup(admin: Admin, groupId: String) {
    val state = admin.describeConsumerGroups(listOf(groupId)).describedGroups().getValue(groupId).await().state()
    if (state == ConsumerGroupState.EMPTY) return
    // Kafka gives this state for a group that it does not know.
    if (state == ConsumerGroupState.DEAD) throw unknownGroup(groupId)
    throw activeGroup("$groupId is active ($state)")
}

private fun targetOffsets(admin: Admin, request: ResetRequest): Map<TopicPartition, Long> {
    val partitions = readablePartitions(admin, request.topic, request.partition)
    return when (request.to) {
        ResetPosition.EARLIEST -> requireOffsets(admin, partitions, OffsetSpec.earliest())
        ResetPosition.LATEST -> requireOffsets(admin, partitions, OffsetSpec.latest())
        ResetPosition.TIME -> offsetsAtTime(admin, partitions, request.time)
        ResetPosition.OFFSET -> existingOffset(admin, partitions, request.offset)
    }
}

private fun readablePartitions(admin: Admin, topic: String, chosen: Int?): List<TopicPartition> {
    val wanted = describeTopic(admin, topic).partitions().filter { chosen == null || it.partition() == chosen }
    if (wanted.isEmpty()) throw InvalidParamsException("The topic $topic has no partition $chosen")
    val (available, leaderless) = wanted.partition { it.leader().isAvailable() }
    if (leaderless.isEmpty()) return available.map { TopicPartition(topic, it.partition()) }
    val numbers = leaderless.map { it.partition() }.sorted().joinToString()
    throw RuntimeException("These partitions of $topic have no leader: $numbers. No offset changed.")
}

private fun offsetsAtTime(admin: Admin, partitions: List<TopicPartition>, time: Long): Map<TopicPartition, Long> {
    // The end comes first. If it came last, the group could skip a message that arrives between the two requests.
    val end = requireOffsets(admin, partitions, OffsetSpec.latest())
    val found = requireOffsets(admin, partitions, OffsetSpec.forTimestamp(time))
    // Kafka gives a negative offset for a partition without a message at or after the time.
    return found.mapValues { (key, offset) -> if (offset < 0) end.getValue(key) else offset }
}

/** Kafka also stores an offset that the partition does not have. The consumers then go to their default position. */
private fun existingOffset(admin: Admin, partitions: List<TopicPartition>, offset: Long): Map<TopicPartition, Long> {
    val start = requireOffsets(admin, partitions, OffsetSpec.earliest())
    val end = requireOffsets(admin, partitions, OffsetSpec.latest())
    for (key in partitions) {
        val range = start.getValue(key)..end.getValue(key)
        if (offset !in range) {
            throw InvalidParamsException("Partition ${key.partition()} has offsets from ${range.first} to ${range.last}. No offset changed.")
        }
    }
    return partitions.associateWith { offset }
}

private fun requireOffsets(admin: Admin, partitions: List<TopicPartition>, spec: OffsetSpec): Map<TopicPartition, Long> {
    val result = admin.listOffsets(partitions.associateWith { spec })
    val failures = failures(partitions) { result.partitionResult(it) }
    if (failures.isNotEmpty()) {
        throw RuntimeException("Kafka did not give the offsets of these partitions: ${describe(failures)}. No offset changed.")
    }
    return partitions.associateWith { result.partitionResult(it).await().offset() }
}

private fun changeOffsets(admin: Admin, request: ResetRequest, offsets: Map<TopicPartition, Long>, timeout: Duration) {
    val options = AlterConsumerGroupOffsetsOptions().timeoutMs(timeout.toMillis().toInt().coerceAtLeast(1))
    val result = admin.alterConsumerGroupOffsets(
        request.groupId, offsets.mapValues { OffsetAndMetadata(it.value) }, options)
    val failures = failures(offsets.keys) { result.partitionResult(it) }
    if (failures.isEmpty()) return
    // A consumer can join the group after the check of its state.
    if (failures.values.any { it is GroupNotEmptyException || it is UnknownMemberIdException }) {
        throw activeGroup("${request.groupId} is active")
    }
    throw RuntimeException("Kafka did not confirm the new offsets of these partitions: ${describe(failures)}")
}

private fun failures(
    partitions: Collection<TopicPartition>,
    result: (TopicPartition) -> KafkaFuture<*>,
): Map<TopicPartition, ApiException> = partitions.mapNotNull { key ->
    try {
        result(key).await()
        null
    } catch (e: ApiException) {
        key to e
    }
}.toMap()

private fun describe(failures: Map<TopicPartition, ApiException>): String =
    failures.entries.sortedBy { it.key.partition() }
        .joinToString("; ") { (key, error) -> "${key.partition()} (${error.message ?: error.javaClass.simpleName})" }
