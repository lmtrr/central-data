package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.optionalNumber
import dev.centraldata.sidecar.requireNumber
import dev.centraldata.sidecar.requireText
import org.apache.kafka.clients.CommonClientConfigs
import org.apache.kafka.clients.admin.Admin
import org.apache.kafka.clients.admin.AlterConfigOp
import org.apache.kafka.clients.admin.AlterConsumerGroupOffsetsOptions
import org.apache.kafka.clients.admin.ConfigEntry
import org.apache.kafka.clients.admin.NewPartitions
import org.apache.kafka.clients.admin.NewTopic
import org.apache.kafka.clients.admin.OffsetSpec
import org.apache.kafka.clients.admin.TopicDescription
import org.apache.kafka.clients.consumer.OffsetAndMetadata
import org.apache.kafka.clients.producer.KafkaProducer
import org.apache.kafka.clients.producer.Producer
import org.apache.kafka.clients.producer.ProducerConfig
import org.apache.kafka.clients.producer.ProducerRecord
import org.apache.kafka.common.ConsumerGroupState
import org.apache.kafka.common.KafkaFuture
import org.apache.kafka.common.TopicPartition
import org.apache.kafka.common.config.ConfigResource
import org.apache.kafka.common.errors.ApiException
import org.apache.kafka.common.errors.GroupAuthorizationException
import org.apache.kafka.common.errors.GroupIdNotFoundException
import org.apache.kafka.common.errors.GroupNotEmptyException
import org.apache.kafka.common.errors.NetworkException
import org.apache.kafka.common.errors.NotEnoughReplicasAfterAppendException
import org.apache.kafka.common.errors.RecordTooLargeException
import org.apache.kafka.common.errors.TimeoutException
import org.apache.kafka.common.errors.TopicAuthorizationException
import org.apache.kafka.common.errors.TopicDeletionDisabledException
import org.apache.kafka.common.errors.TopicExistsException
import org.apache.kafka.common.errors.UnknownMemberIdException
import org.apache.kafka.common.header.Header
import org.apache.kafka.common.header.internals.RecordHeader
import org.apache.kafka.common.serialization.ByteArraySerializer
import java.time.Duration
import java.util.Optional

private const val UNKNOWN_SEND_RESULT = "Kafka did not confirm the message. " +
    "The app does not know if Kafka stored it. Read the newest messages of the topic before you send it again."

private const val MAX_PARTITIONS = 10_000L
private const val MAX_REPLICATION = Short.MAX_VALUE.toLong()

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
                time = if (to == ResetPosition.TIME) params.requireNumber("time", 0L..Long.MAX_VALUE) else 0,
                offset = if (to == ResetPosition.OFFSET) params.requireNumber("offset", 0L..Long.MAX_VALUE) else 0,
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

private fun unknownGroup(groupId: String) = InvalidParamsException("The group $groupId does not exist")

private fun activeGroup(status: String) =
    RuntimeException("The group $status. Stop its consumers, then try again.")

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

/** An absent number of partitions or replicas means the default value of the broker. */
internal fun newTopic(params: JsonNode?): NewTopic {
    val partitions = params.optionalNumber("partitions", 1L..MAX_PARTITIONS)?.toInt()
    val replication = params.optionalNumber("replication", 1L..MAX_REPLICATION)?.toShort()
    return NewTopic(params.requireText("topic"), Optional.ofNullable(partitions), Optional.ofNullable(replication))
        .configs(topicConfigs(params))
}

private fun topicConfigs(params: JsonNode?): Map<String, String> {
    val configs = params?.get("configs")?.takeIf { !it.isNull } ?: return emptyMap()
    if (!configs.isObject) throw InvalidParamsException("configs must be an object")
    return configs.fieldNames().asSequence().associateWith { name ->
        if (name.isEmpty()) throw InvalidParamsException("A setting needs a name")
        configs.requireText(name)
    }
}

internal fun createTopic(admin: Admin, topic: NewTopic): Map<String, Any> {
    try {
        admin.createTopics(listOf(topic)).values().getValue(topic.name()).await()
    } catch (e: TopicExistsException) {
        throw RuntimeException("The topic ${topic.name()} exists already")
    } catch (e: TopicAuthorizationException) {
        throw RuntimeException("Kafka does not let this user create the topic ${topic.name()}")
    }
    return emptyMap()
}

private fun requireOwnTopic(admin: Admin, name: String): TopicDescription {
    val topic = describeTopic(admin, name)
    if (topic.isInternal) throw InvalidParamsException("The topic $name is internal, and Kafka needs it")
    return topic
}

internal fun deleteTopic(admin: Admin, name: String): Map<String, Any> {
    requireOwnTopic(admin, name)
    try {
        admin.deleteTopics(listOf(name)).topicNameValues().getValue(name).await()
    } catch (e: TopicDeletionDisabledException) {
        throw RuntimeException("The Kafka brokers do not allow the deletion of topics (delete.topic.enable is false)")
    } catch (e: TopicAuthorizationException) {
        throw RuntimeException("Kafka does not let this user delete the topic $name")
    }
    return emptyMap()
}

/** A null [value] resets the setting to its default. */
internal class TopicSetting(val topic: String, val name: String, val value: String?) {
    companion object {
        fun from(params: JsonNode?): TopicSetting = TopicSetting(
            topic = params.requireText("topic"),
            name = params.requireText("name").ifEmpty { throw InvalidParamsException("A setting needs a name") },
            // An empty text is a valid value for some settings.
            value = if (params == null || !params.hasNonNull("value")) null else params.requireText("value"),
        )
    }
}

internal fun setTopicConfig(admin: Admin, setting: TopicSetting): Map<String, Any> {
    requireOwnTopic(admin, setting.topic)
    val resource = ConfigResource(ConfigResource.Type.TOPIC, setting.topic)
    val type = if (setting.value == null) AlterConfigOp.OpType.DELETE else AlterConfigOp.OpType.SET
    val operation = AlterConfigOp(ConfigEntry(setting.name, setting.value), type)
    try {
        admin.incrementalAlterConfigs(mapOf(resource to listOf(operation))).values().getValue(resource).await()
    } catch (e: TopicAuthorizationException) {
        throw RuntimeException("Kafka does not let this user change the settings of the topic ${setting.topic}")
    }
    return emptyMap()
}

internal fun newTotal(params: JsonNode?): Int = params.requireNumber("partitions", 1L..MAX_PARTITIONS).toInt()

internal fun addPartitions(admin: Admin, name: String, total: Int): Map<String, Any> {
    val present = requireOwnTopic(admin, name).partitions().size
    if (total <= present) {
        throw InvalidParamsException("The new number of partitions of $name must be more than $present, " +
            "because Kafka cannot remove partitions.")
    }
    try {
        admin.createPartitions(mapOf(name to NewPartitions.increaseTo(total))).values().getValue(name).await()
    } catch (e: TopicAuthorizationException) {
        throw RuntimeException("Kafka does not let this user add partitions to the topic $name")
    }
    return emptyMap()
}

internal fun deleteGroup(admin: Admin, groupId: String): Map<String, Any> {
    try {
        admin.deleteConsumerGroups(listOf(groupId)).deletedGroups().getValue(groupId).await()
    } catch (e: GroupNotEmptyException) {
        throw activeGroup("$groupId is active")
    } catch (e: GroupIdNotFoundException) {
        throw unknownGroup(groupId)
    } catch (e: GroupAuthorizationException) {
        throw RuntimeException("Kafka does not let this user delete the group $groupId")
    }
    return emptyMap()
}
