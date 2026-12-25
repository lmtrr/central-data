package dev.centraldata.sidecar.handlers

import dev.centraldata.sidecar.InvalidParamsException
import org.apache.kafka.clients.admin.Admin
import org.apache.kafka.clients.admin.Config
import org.apache.kafka.clients.admin.ConfigEntry
import org.apache.kafka.clients.admin.ListTopicsOptions
import org.apache.kafka.clients.admin.OffsetSpec
import org.apache.kafka.clients.admin.TopicDescription
import org.apache.kafka.common.Node
import org.apache.kafka.common.TopicPartition
import org.apache.kafka.common.TopicPartitionInfo
import org.apache.kafka.common.config.ConfigResource
import org.apache.kafka.common.errors.ApiException
import org.apache.kafka.common.errors.InvalidTopicException
import org.apache.kafka.common.errors.TopicAuthorizationException
import org.apache.kafka.common.errors.UnknownTopicOrPartitionException

private const val HIDDEN_VALUE = "[hidden]"

internal fun Node?.isAvailable(): Boolean = this != null && !isEmpty

internal fun listTopics(admin: Admin): List<Map<String, Any>> {
    val names = admin.listTopics(ListTopicsOptions().listInternal(true)).names().await()
    return describeTopics(admin, names).sortedBy { it.name() }.map(::topicRow)
}

/** Leaves out the topics that do not exist and the topics that the user cannot read. */
internal fun describeTopics(admin: Admin, names: Collection<String>): List<TopicDescription> =
    admin.describeTopics(names).topicNameValues().values.mapNotNull {
        try {
            it.await()
        } catch (e: UnknownTopicOrPartitionException) {
            null
        } catch (e: InvalidTopicException) {
            null
        } catch (e: TopicAuthorizationException) {
            null
        }
    }

internal fun topicRow(topic: TopicDescription): Map<String, Any> = mapOf(
    "name" to topic.name(),
    "partitions" to topic.partitions().size,
    "replication" to (topic.partitions().maxOfOrNull { it.replicas().size } ?: 0),
    "internal" to topic.isInternal,
    "underReplicated" to topic.partitions().count { it.isr().size < it.replicas().size },
    "leaderless" to topic.partitions().count { !it.leader().isAvailable() },
)

internal fun describeTopic(admin: Admin, name: String): TopicDescription = try {
    admin.describeTopics(listOf(name)).topicNameValues().getValue(name).await()
} catch (e: UnknownTopicOrPartitionException) {
    throw InvalidParamsException("The topic $name does not exist")
}

internal fun readTopic(admin: Admin, name: String): Map<String, Any?> {
    val topic = describeTopic(admin, name)
    val partitions = partitionsWithLeader(topic)
    val begin = readOffsets(admin, partitions, OffsetSpec.earliest())
    val end = readOffsets(admin, partitions, OffsetSpec.latest())
    val rows = topic.partitions().map {
        val key = TopicPartition(name, it.partition())
        partitionRow(it, begin[key], end[key])
    }
    return mapOf("partitions" to rows) + readConfigs(admin, name)
}

internal fun partitionsWithLeader(topic: TopicDescription): List<TopicPartition> =
    topic.partitions().filter { it.leader().isAvailable() }.map { TopicPartition(topic.name(), it.partition()) }

internal fun readOffsets(admin: Admin, partitions: List<TopicPartition>, spec: OffsetSpec): Map<TopicPartition, Long> {
    if (partitions.isEmpty()) return emptyMap()
    val result = admin.listOffsets(partitions.associateWith { spec })
    return partitions.mapNotNull { key -> result.partitionResult(key).awaitOrNull()?.let { key to it.offset() } }.toMap()
}

internal fun partitionRow(partition: TopicPartitionInfo, begin: Long?, end: Long?): Map<String, Any?> = mapOf(
    "partition" to partition.partition(),
    "leader" to partition.leader()?.takeIf { it.isAvailable() }?.id(),
    "replicas" to partition.replicas().map { it.id() },
    "isr" to partition.isr().map { it.id() },
    "beginOffset" to begin,
    "endOffset" to end,
)

private fun readConfigs(admin: Admin, topic: String): Map<String, Any> {
    val resource = ConfigResource(ConfigResource.Type.TOPIC, topic)
    return try {
        mapOf("configs" to configRows(admin.describeConfigs(listOf(resource)).values().getValue(resource).await()))
    } catch (e: ApiException) {
        mapOf("configs" to emptyList<Any>(), "configError" to (e.message ?: e.javaClass.simpleName))
    }
}

internal fun configRows(config: Config): List<Map<String, Any?>> =
    config.entries().filter { !it.isDefault }.sortedBy { it.name() }.map {
        mapOf(
            "name" to it.name(),
            "value" to if (it.isSensitive) HIDDEN_VALUE else it.value(),
            "ofTopic" to (it.source() == ConfigEntry.ConfigSource.DYNAMIC_TOPIC_CONFIG),
        )
    }
