package dev.centraldata.sidecar.handlers

import org.apache.kafka.clients.admin.Admin
import org.apache.kafka.clients.admin.ConsumerGroupDescription
import org.apache.kafka.clients.admin.ConsumerGroupListing
import org.apache.kafka.clients.admin.ListConsumerGroupOffsetsSpec
import org.apache.kafka.clients.admin.OffsetSpec
import org.apache.kafka.clients.consumer.OffsetAndMetadata
import org.apache.kafka.common.TopicPartition

/** Returns false when a broker did not list its groups. An error of all brokers is an error of the request. */
internal fun isCompleteListing(found: Int, errors: Collection<Throwable>): Boolean {
    if (found == 0) errors.firstOrNull()?.let { throw it }
    return errors.isEmpty()
}

internal fun listGroups(admin: Admin, topic: String?): Map<String, Any> {
    val result = admin.listConsumerGroups()
    val listings = result.valid().await()
    val complete = isCompleteListing(listings.size, result.errors().await())
    return mapOf("groups" to readGroups(admin, listings, topic), "complete" to complete)
}

private fun readGroups(admin: Admin, listings: Collection<ConsumerGroupListing>, topic: String?): List<Map<String, Any?>> {
    val ids = listings.map { it.groupId() }.sorted()
    if (ids.isEmpty()) return emptyList()

    val descriptions = admin.describeConsumerGroups(ids).describedGroups().mapValues { it.value.awaitOrNull() }
    val offsetsResult = admin.listConsumerGroupOffsets(ids.associateWith { ListConsumerGroupOffsetsSpec() })
    val committed = ids.associateWith { id ->
        offsetsResult.partitionsToOffsetAndMetadata(id).awaitOrNull()?.let(::knownOffsets)
            ?.filterKeys { topic == null || it.topic() == topic }
    }
    val states = listings.associate { it.groupId() to it.state().orElse(null) }
    val shown = ids.filter { id ->
        topic == null || !committed[id].isNullOrEmpty() || descriptions[id]?.let { readsTopic(it, topic) } == true
    }
    val end = readEndOffsets(admin, shown.flatMap { committed[it].orEmpty().keys }.toSet())
    return shown.map { id ->
        mapOf(
            "groupId" to id,
            "state" to (descriptions[id]?.state() ?: states[id])?.toString(),
            "members" to descriptions[id]?.members()?.size,
            "lag" to committed[id]?.let { totalLag(it, end) },
        )
    }
}

// Kafka gives a null value for a partition without a committed offset.
private fun knownOffsets(offsets: Map<TopicPartition, OffsetAndMetadata?>): Map<TopicPartition, Long> =
    offsets.mapNotNull { (key, value) -> value?.let { key to it.offset() } }.toMap()

private fun readsTopic(group: ConsumerGroupDescription, topic: String): Boolean =
    group.members().any { member -> member.assignment().topicPartitions().any { it.topic() == topic } }

// Kafka retries an offset request for an unknown topic until the timeout, so only partitions with a leader are read.
private fun readEndOffsets(admin: Admin, partitions: Set<TopicPartition>): Map<TopicPartition, Long> {
    if (partitions.isEmpty()) return emptyMap()
    val available = describeTopics(admin, partitions.map { it.topic() }.distinct()).flatMap(::partitionsWithLeader)
    return readOffsets(admin, available.filter { it in partitions }, OffsetSpec.latest())
}

private fun partitionLag(committed: Long?, end: Long?): Long? =
    if (committed == null || end == null) null else maxOf(0, end - committed)

/** Returns null when the group has no committed offset or when one end offset is unknown. */
internal fun totalLag(committed: Map<TopicPartition, Long>, end: Map<TopicPartition, Long>): Long? {
    if (committed.isEmpty()) return null
    return committed.entries.sumOf { (key, offset) -> partitionLag(offset, end[key]) ?: return null }
}

internal fun readGroup(admin: Admin, groupId: String): Map<String, Any?> {
    val group = admin.describeConsumerGroups(listOf(groupId)).describedGroups().getValue(groupId).await()
    val committed = knownOffsets(admin.listConsumerGroupOffsets(groupId).partitionsToOffsetAndMetadata().await())
    val assigned = group.members().flatMap { it.assignment().topicPartitions() }
    return groupDetail(group, committed, readEndOffsets(admin, committed.keys + assigned))
}

internal fun groupDetail(
    group: ConsumerGroupDescription,
    committed: Map<TopicPartition, Long>,
    end: Map<TopicPartition, Long>,
): Map<String, Any?> {
    val clients = group.members()
        .flatMap { member -> member.assignment().topicPartitions().map { it to member.clientId() } }.toMap()
    val rows = (committed.keys + clients.keys).sortedWith(compareBy({ it.topic() }, { it.partition() })).map {
        mapOf(
            "topic" to it.topic(),
            "partition" to it.partition(),
            "committed" to committed[it],
            "end" to end[it],
            "lag" to partitionLag(committed[it], end[it]),
            "clientId" to clients[it],
        )
    }
    return mapOf(
        "state" to group.state().toString(),
        "coordinator" to group.coordinator()?.takeIf { it.isAvailable() }?.let { "${it.host()}:${it.port()}" },
        "offsets" to rows,
    )
}
