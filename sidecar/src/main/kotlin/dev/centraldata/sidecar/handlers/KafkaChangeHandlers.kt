package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.optionalNumber
import dev.centraldata.sidecar.requireNumber
import dev.centraldata.sidecar.requireText
import org.apache.kafka.clients.admin.Admin
import org.apache.kafka.clients.admin.AlterConfigOp
import org.apache.kafka.clients.admin.ConfigEntry
import org.apache.kafka.clients.admin.NewPartitions
import org.apache.kafka.clients.admin.NewTopic
import org.apache.kafka.clients.admin.TopicDescription
import org.apache.kafka.common.config.ConfigResource
import org.apache.kafka.common.errors.GroupAuthorizationException
import org.apache.kafka.common.errors.GroupIdNotFoundException
import org.apache.kafka.common.errors.GroupNotEmptyException
import org.apache.kafka.common.errors.TopicAuthorizationException
import org.apache.kafka.common.errors.TopicDeletionDisabledException
import org.apache.kafka.common.errors.TopicExistsException
import org.apache.kafka.common.errors.UnsupportedVersionException
import java.util.Optional

private const val MAX_PARTITIONS = 10_000L
private const val MAX_REPLICATION = Short.MAX_VALUE.toLong()

internal fun unknownGroup(groupId: String) = InvalidParamsException("The group $groupId does not exist")

internal fun activeGroup(status: String) =
    RuntimeException("The group $status. Stop its consumers, then try again.")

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
        throw RuntimeException("The topic ${topic.name()} already exists.")
    } catch (e: TopicAuthorizationException) {
        throw RuntimeException("Kafka does not let this user create the topic ${topic.name()}")
    } catch (e: UnsupportedVersionException) {
        throw RuntimeException("These brokers are older than Kafka 2.4 and have no default numbers. " +
            "Enter the partitions and the replication factor.")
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
    } catch (e: UnsupportedVersionException) {
        throw RuntimeException("A change of a topic setting needs Kafka 2.3 or later.")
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
    } catch (e: UnsupportedVersionException) {
        throw RuntimeException("More partitions for a topic need Kafka 1.0 or later.")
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
    } catch (e: UnsupportedVersionException) {
        throw RuntimeException("The deletion of a group needs Kafka 1.1 or later.")
    }
    return emptyMap()
}
