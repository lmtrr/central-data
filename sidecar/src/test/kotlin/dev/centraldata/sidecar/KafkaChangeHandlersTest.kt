package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.handlers.KafkaSettings
import dev.centraldata.sidecar.handlers.OutgoingMessage
import dev.centraldata.sidecar.handlers.ResetRequest
import dev.centraldata.sidecar.handlers.createTopic
import dev.centraldata.sidecar.handlers.deleteTopic
import dev.centraldata.sidecar.handlers.newTopic
import dev.centraldata.sidecar.handlers.producerProperties
import dev.centraldata.sidecar.handlers.requireTarget
import dev.centraldata.sidecar.handlers.resetOffsets
import dev.centraldata.sidecar.handlers.sendMessage
import org.apache.kafka.clients.admin.Admin
import org.apache.kafka.clients.admin.AlterConsumerGroupOffsetsResult
import org.apache.kafka.clients.admin.ConsumerGroupDescription
import org.apache.kafka.clients.admin.CreateTopicsResult
import org.apache.kafka.clients.admin.DeleteTopicsResult
import org.apache.kafka.clients.admin.DescribeConsumerGroupsResult
import org.apache.kafka.clients.admin.DescribeTopicsResult
import org.apache.kafka.clients.admin.ListOffsetsResult
import org.apache.kafka.clients.admin.ListOffsetsResult.ListOffsetsResultInfo
import org.apache.kafka.clients.admin.NewTopic
import org.apache.kafka.clients.admin.OffsetSpec
import org.apache.kafka.clients.admin.TopicDescription
import org.apache.kafka.clients.consumer.OffsetAndMetadata
import org.apache.kafka.clients.producer.MockProducer
import org.apache.kafka.clients.producer.ProducerConfig
import org.apache.kafka.clients.producer.ProducerRecord
import org.apache.kafka.clients.producer.RecordMetadata
import org.apache.kafka.common.ConsumerGroupState
import org.apache.kafka.common.KafkaFuture
import org.apache.kafka.common.Node
import org.apache.kafka.common.TopicPartition
import org.apache.kafka.common.TopicPartitionInfo
import org.apache.kafka.common.errors.InvalidReplicationFactorException
import org.apache.kafka.common.errors.LeaderNotAvailableException
import org.apache.kafka.common.errors.NetworkException
import org.apache.kafka.common.errors.NotEnoughReplicasAfterAppendException
import org.apache.kafka.common.errors.RecordTooLargeException
import org.apache.kafka.common.errors.TimeoutException
import org.apache.kafka.common.errors.TopicAuthorizationException
import org.apache.kafka.common.errors.TopicDeletionDisabledException
import org.apache.kafka.common.errors.TopicExistsException
import org.apache.kafka.common.errors.UnknownTopicOrPartitionException
import org.apache.kafka.common.internals.KafkaFutureImpl
import org.apache.kafka.common.protocol.Errors
import org.apache.kafka.common.serialization.ByteArraySerializer
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.lang.reflect.Proxy
import java.time.Duration
import java.util.Optional
import java.util.concurrent.CompletableFuture
import java.util.concurrent.Future

private const val TOPIC = "orders"
private const val GROUP = "billing"
private const val NO_OFFSET = -1L
private val TIMEOUT = Duration.ofSeconds(15)

class KafkaChangeHandlersTest {
    private val mapper = ObjectMapper()
    private val node = Node(1, "broker-1", 9092)

    private fun message(vararg params: Pair<String, Any?>) =
        OutgoingMessage.from(mapper.valueToTree(mapOf("topic" to TOPIC) + params))

    private fun request(to: String, vararg params: Pair<String, Any>) =
        ResetRequest.from(mapper.valueToTree(mapOf("groupId" to GROUP, "topic" to TOPIC, "to" to to) + params))

    private fun producer() = MockProducer(true, ByteArraySerializer(), ByteArraySerializer())

    private fun failingProducer(error: Exception) =
        object : MockProducer<ByteArray, ByteArray>(true, ByteArraySerializer(), ByteArraySerializer()) {
            override fun send(record: ProducerRecord<ByteArray, ByteArray>): Future<RecordMetadata> =
                CompletableFuture.failedFuture(error)
        }

    private fun sent(vararg params: Pair<String, Any?>): ProducerRecord<ByteArray, ByteArray> {
        val producer = producer()
        sendMessage(producer, message(*params))
        return producer.history().single()
    }

    private fun <T> failed(error: Throwable): KafkaFuture<T> =
        KafkaFutureImpl<T>().apply { completeExceptionally(error) }

    /** Kafka has no public mock of Admin. This one knows only the calls of the change actions. */
    private inner class FakeCluster(
        val state: ConsumerGroupState = ConsumerGroupState.EMPTY,
        val leaders: Map<Int, Node?> = mapOf(0 to node, 1 to node),
        val offsets: (TopicPartition, OffsetSpec) -> KafkaFuture<ListOffsetsResultInfo> = { _, _ -> offset(0) },
        val alterErrors: Map<Int, Errors> = emptyMap(),
        val internal: Boolean = false,
        val topicChangeError: Exception? = null,
    ) {
        var changed: Map<Int, Long>? = null
            private set
        var created: NewTopic? = null
            private set
        var deleted: String? = null
            private set

        val admin = Proxy.newProxyInstance(Admin::class.java.classLoader, arrayOf(Admin::class.java)) { _, method, args ->
            when (method.name) {
                "describeTopics" -> topics((args[0] as Collection<*>).single() as String)
                "describeConsumerGroups" -> DescribeConsumerGroupsResult(mapOf(GROUP to KafkaFuture.completedFuture(
                    ConsumerGroupDescription(GROUP, false, emptyList(), "", state, node))))
                "listOffsets" -> ListOffsetsResult(typed<TopicPartition, OffsetSpec>(args[0])
                    .mapValues { (key, spec) -> offsets(key, spec) })
                "alterConsumerGroupOffsets" -> alter(typed(args[1]))
                "createTopics" -> create((args[0] as Collection<*>).single() as NewTopic)
                "deleteTopics" -> delete((args[0] as Collection<*>).single() as String)
                else -> throw UnsupportedOperationException(method.name)
            }
        } as Admin

        @Suppress("UNCHECKED_CAST")
        private fun <K, V> typed(map: Any): Map<K, V> = map as Map<K, V>

        private fun topics(name: String): DescribeTopicsResult {
            val partitions = leaders.map { (id, leader) -> TopicPartitionInfo(id, leader, listOf(node), listOf(node)) }
            val topic: KafkaFuture<TopicDescription> =
                if (name == TOPIC) KafkaFuture.completedFuture(TopicDescription(TOPIC, internal, partitions))
                else failed(UnknownTopicOrPartitionException())
            return object : DescribeTopicsResult(null, mapOf(name to topic)) {}
        }

        private fun <T> topicChange(): KafkaFuture<T> = topicChangeError?.let { failed(it) } ?: KafkaFuture.completedFuture(null)

        private fun create(topic: NewTopic): CreateTopicsResult {
            created = topic
            return object : CreateTopicsResult(mapOf(topic.name() to topicChange())) {}
        }

        private fun delete(name: String): DeleteTopicsResult {
            deleted = name
            return object : DeleteTopicsResult(null, mapOf(name to topicChange())) {}
        }

        private fun alter(offsets: Map<TopicPartition, OffsetAndMetadata>): AlterConsumerGroupOffsetsResult {
            changed = offsets.entries.associate { it.key.partition() to it.value.offset() }
            val results = offsets.keys.associateWith { alterErrors[it.partition()] ?: Errors.NONE }
            val constructor = AlterConsumerGroupOffsetsResult::class.java.getDeclaredConstructor(KafkaFuture::class.java)
            constructor.isAccessible = true
            return constructor.newInstance(KafkaFuture.completedFuture(results))
        }
    }

    private fun offset(value: Long): KafkaFuture<ListOffsetsResultInfo> =
        KafkaFuture.completedFuture(ListOffsetsResultInfo(value, 0, Optional.empty()))

    private fun resetError(cluster: FakeCluster, to: String = "latest"): String =
        assertThrows(Exception::class.java) { resetOffsets(cluster.admin, request(to), TIMEOUT) }.message!!

    @Test
    fun `a message is sent as UTF-8 text with its headers, and the result has its position`() {
        val producer = producer()
        val result = sendMessage(producer, message("partition" to 0, "key" to "Hué", "value" to "grüße",
            "headers" to listOf(mapOf("key" to "source", "value" to "é"), mapOf("key" to "source", "value" to ""))))
        val record = producer.history().single()
        assertEquals(mapOf<String, Any>("partition" to 0, "offset" to 0L), result)
        assertArrayEquals("Hué".toByteArray(), record.key())
        assertArrayEquals("grüße".toByteArray(), record.value())
        assertEquals(listOf("source" to "é", "source" to ""), record.headers().map { it.key() to String(it.value()) })
    }

    @Test
    fun `an empty text is not the same as no key and no value`() {
        val empty = sent("key" to "", "value" to "")
        assertEquals(0, empty.key().size)
        assertEquals(0, empty.value().size)
        for (record in listOf(sent(), sent("key" to null, "value" to null))) {
            assertNull(record.key())
            assertNull(record.value())
        }
    }

    @Test
    fun `a message with a wrong type, a wrong partition or a header without a key is an invalid param`() {
        val invalid = listOf("value" to 5, "partition" to -1, "partition" to 1.5, "headers" to "a",
            "headers" to listOf(mapOf("key" to "", "value" to "v")), "headers" to listOf(mapOf("key" to "k")))
        for (param in invalid) {
            assertThrows(InvalidParamsException::class.java, { message(param) }, param.toString())
        }
    }

    @Test
    fun `an unknown topic or partition is refused before the send`() {
        val admin = FakeCluster().admin
        fun error(vararg params: Pair<String, Any?>) =
            assertThrows(InvalidParamsException::class.java) { requireTarget(admin, message(*params)) }.message
        assertEquals("The topic other does not exist", error("topic" to "other"))
        assertEquals("The topic $TOPIC has no partition 7", error("partition" to 7))
        requireTarget(admin, message("partition" to 1))
        requireTarget(admin, message())
    }

    @Test
    fun `the producer sends a message only one time and accepts its settings`() {
        val properties = KafkaSettings.from(mapper.valueToTree(mapOf("bootstrapServers" to "b:9092", "timeoutSec" to 300)))
            .producerProperties()
        // The constructor refuses settings that do not fit together, for example the timeouts.
        val config = ProducerConfig(properties)
        assertEquals(0, config.getInt(ProducerConfig.RETRIES_CONFIG))
        assertEquals("-1", config.getString(ProducerConfig.ACKS_CONFIG))
        assertEquals(false, config.getBoolean(ProducerConfig.ENABLE_IDEMPOTENCE_CONFIG))
        assertTrue(config.unused().none { it == "default.api.timeout.ms" })
    }

    @Test
    fun `a send without an answer tells that the result is not known`() {
        for (error in listOf(TimeoutException("expired"), NetworkException("disconnected"),
            NotEnoughReplicasAfterAppendException("stored on too few replicas"))) {
            val message = assertThrows(RuntimeException::class.java) { sendMessage(failingProducer(error), message()) }.message!!
            assertTrue(message.contains("does not know if Kafka stored it"), message)
        }
    }

    @Test
    fun `a message that Kafka refuses gives the reason`() {
        fun error(cause: Exception) =
            assertThrows(RuntimeException::class.java) { sendMessage(failingProducer(cause), message()) }.message
        assertEquals("The message is too large. limit 5", error(RecordTooLargeException("limit 5")))
        assertEquals("Kafka does not let this user write to the topic $TOPIC", error(TopicAuthorizationException(setOf(TOPIC))))
    }

    @Test
    fun `earliest and latest move all partitions, and the result is in the order of the partitions`() {
        val leaders = mapOf(1 to node, 0 to node)
        for ((to, spec) in listOf("earliest" to OffsetSpec.EarliestSpec::class, "latest" to OffsetSpec.LatestSpec::class)) {
            val cluster = FakeCluster(leaders = leaders, offsets = { key, asked ->
                offset(if (spec.isInstance(asked)) 10L + key.partition() else 99)
            })
            val rows = (0..1).map { mapOf("partition" to it, "offset" to 10L + it) }
            assertEquals(mapOf("offsets" to rows), resetOffsets(cluster.admin, request(to), TIMEOUT))
            assertEquals(mapOf(0 to 10L, 1 to 11L), cluster.changed)
        }
    }

    @Test
    fun `a time uses the end of a partition without a message after it`() {
        val cluster = FakeCluster(offsets = { key, spec ->
            when {
                spec is OffsetSpec.LatestSpec -> offset(50)
                key.partition() == 0 -> offset(7)
                else -> offset(NO_OFFSET)
            }
        })
        resetOffsets(cluster.admin, request("time", "time" to 1000), TIMEOUT)
        assertEquals(mapOf(0 to 7L, 1 to 50L), cluster.changed)
        assertThrows(InvalidParamsException::class.java) { request("time") }
    }

    @Test
    fun `only a group without members is changed`() {
        val active = FakeCluster(state = ConsumerGroupState.STABLE)
        assertEquals("The group $GROUP is active (Stable). Stop its consumers, then try again.", resetError(active))
        val unknown = FakeCluster(state = ConsumerGroupState.DEAD)
        assertEquals("The group $GROUP does not exist", resetError(unknown))
        assertNull(active.changed)
        assertNull(unknown.changed)
    }

    @Test
    fun `a partition without a leader or without a readable offset stops the change`() {
        val leaderless = FakeCluster(leaders = mapOf(0 to node, 1 to null))
        assertEquals("These partitions of $TOPIC have no leader: 1. No offset changed.", resetError(leaderless))
        val unreadable = FakeCluster(offsets = { key, _ ->
            if (key.partition() == 1) failed(LeaderNotAvailableException("election")) else offset(3)
        })
        assertEquals("Kafka did not give the offsets of these partitions: 1 (election). No offset changed.", resetError(unreadable))
        assertNull(leaderless.changed)
        assertNull(unreadable.changed)
    }

    @Test
    fun `a consumer that joins during the change gives the same advice`() {
        for (error in listOf(Errors.UNKNOWN_MEMBER_ID, Errors.NON_EMPTY_GROUP)) {
            assertEquals("The group $GROUP is active. Stop its consumers, then try again.",
                resetError(FakeCluster(alterErrors = mapOf(0 to error, 1 to error))))
        }
    }

    @Test
    fun `a reset that is late does not change the offsets`() {
        val slow = FakeCluster(offsets = { _, _ -> Thread.sleep(20); offset(3) })
        val message = assertThrows(RuntimeException::class.java) {
            resetOffsets(slow.admin, request("latest"), Duration.ofMillis(10))
        }.message!!
        assertTrue(message.endsWith("No offset changed."), message)
        assertNull(slow.changed)
    }

    @Test
    fun `a change that fails for one partition names this partition`() {
        val message = resetError(FakeCluster(alterErrors = mapOf(1 to Errors.TOPIC_AUTHORIZATION_FAILED)))
        assertTrue(message.startsWith("Kafka did not confirm the new offsets of these partitions: 1 ("), message)
    }

    private val settings = KafkaSettings.from(mapper.valueToTree(mapOf("bootstrapServers" to "b:9092")))

    private fun topicParams(vararg params: Pair<String, Any?>): NewTopic =
        newTopic(mapper.valueToTree(mapOf("topic" to TOPIC) + params))

    private fun createError(error: Exception): String? = assertThrows(RuntimeException::class.java) {
        settings.translateErrors { createTopic(FakeCluster(topicChangeError = error).admin, topicParams()) }
    }.message

    private fun deleteError(cluster: FakeCluster, name: String = TOPIC): String? =
        assertThrows(Exception::class.java) { deleteTopic(cluster.admin, name) }.message

    @Test
    fun `a topic is created with its settings, and an absent number uses the default of the broker`() {
        val cluster = FakeCluster()
        val configs = mapOf("retention.ms" to "1000")
        assertEquals(emptyMap<String, Any>(),
            createTopic(cluster.admin, topicParams("partitions" to 3, "replication" to 2, "configs" to configs)))
        assertEquals(NewTopic(TOPIC, 3, 2.toShort()).configs(configs), cluster.created)
        createTopic(cluster.admin, topicParams())
        assertEquals(NewTopic(TOPIC, Optional.empty(), Optional.empty()).configs(emptyMap()), cluster.created)
    }

    @Test
    fun `a new topic with a number out of range or a setting without a text is an invalid param`() {
        val invalid = listOf("partitions" to 0, "partitions" to 10_001, "partitions" to 1.5, "replication" to 0,
            "replication" to 32_768, "configs" to "a", "configs" to mapOf("retention.ms" to 5), "configs" to mapOf("" to "v"))
        for (param in invalid) {
            assertThrows(InvalidParamsException::class.java, { topicParams(param) }, param.toString())
        }
    }

    @Test
    fun `a topic that Kafka does not create gives the reason`() {
        assertEquals("The topic $TOPIC exists already", createError(TopicExistsException("exists")))
        assertEquals("Kafka does not let this user create the topic $TOPIC", createError(TopicAuthorizationException(setOf(TOPIC))))
        assertEquals("Only 1 broker is registered.", createError(InvalidReplicationFactorException("Only 1 broker is registered.")))
    }

    @Test
    fun `only a topic that exists and is not internal is deleted`() {
        val cluster = FakeCluster()
        assertEquals("The topic other does not exist", deleteError(cluster, "other"))
        assertNull(cluster.deleted)
        assertEquals(emptyMap<String, Any>(), deleteTopic(cluster.admin, TOPIC))
        assertEquals(TOPIC, cluster.deleted)
        val internal = FakeCluster(internal = true)
        assertEquals("The topic $TOPIC is internal, and Kafka needs it", deleteError(internal))
        assertNull(internal.deleted)
    }

    @Test
    fun `a topic that Kafka does not delete gives the reason`() {
        assertEquals("The Kafka brokers do not allow the deletion of topics (delete.topic.enable is false)",
            deleteError(FakeCluster(topicChangeError = TopicDeletionDisabledException("disabled"))))
        assertEquals("Kafka does not let this user delete the topic $TOPIC",
            deleteError(FakeCluster(topicChangeError = TopicAuthorizationException(setOf(TOPIC)))))
    }
}
