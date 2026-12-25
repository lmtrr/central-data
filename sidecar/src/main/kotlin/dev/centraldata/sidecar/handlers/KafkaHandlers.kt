package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.Dispatcher
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.RpcHandler
import dev.centraldata.sidecar.requireText
import org.apache.kafka.clients.CommonClientConfigs
import org.apache.kafka.clients.admin.Admin
import org.apache.kafka.clients.admin.Config
import org.apache.kafka.clients.admin.ConfigEntry
import org.apache.kafka.clients.admin.ConsumerGroupDescription
import org.apache.kafka.clients.admin.ConsumerGroupListing
import org.apache.kafka.clients.admin.DescribeClusterOptions
import org.apache.kafka.clients.admin.ListConsumerGroupOffsetsSpec
import org.apache.kafka.clients.admin.ListTopicsOptions
import org.apache.kafka.clients.admin.OffsetSpec
import org.apache.kafka.clients.admin.TopicDescription
import org.apache.kafka.clients.consumer.Consumer
import org.apache.kafka.clients.consumer.ConsumerConfig
import org.apache.kafka.clients.consumer.ConsumerRecord
import org.apache.kafka.clients.consumer.KafkaConsumer
import org.apache.kafka.clients.consumer.OffsetAndMetadata
import org.apache.kafka.clients.consumer.OffsetAndTimestamp
import org.apache.kafka.common.KafkaException
import org.apache.kafka.common.KafkaFuture
import org.apache.kafka.common.Node
import org.apache.kafka.common.TopicPartition
import org.apache.kafka.common.TopicPartitionInfo
import org.apache.kafka.common.config.ConfigException
import org.apache.kafka.common.config.ConfigResource
import org.apache.kafka.common.config.SaslConfigs
import org.apache.kafka.common.errors.ApiException
import org.apache.kafka.common.errors.InvalidTopicException
import org.apache.kafka.common.errors.SaslAuthenticationException
import org.apache.kafka.common.errors.SslAuthenticationException
import org.apache.kafka.common.errors.TimeoutException
import org.apache.kafka.common.errors.TopicAuthorizationException
import org.apache.kafka.common.errors.UnknownTopicOrPartitionException
import org.apache.kafka.common.serialization.ByteArrayDeserializer
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.time.Duration
import java.util.PriorityQueue
import java.util.concurrent.ExecutionException
import java.util.concurrent.Future

private const val PLAIN_MODULE = "org.apache.kafka.common.security.plain.PlainLoginModule"
private const val SCRAM_MODULE = "org.apache.kafka.common.security.scram.ScramLoginModule"
private val LOGIN_MODULES = mapOf(
    "PLAIN" to PLAIN_MODULE,
    "SCRAM-SHA-256" to SCRAM_MODULE,
    "SCRAM-SHA-512" to SCRAM_MODULE,
)

private const val MAX_TIMEOUT_SECONDS = 3600L
private val CONNECT_TIMEOUT = Duration.ofSeconds(20)
internal val CLOSE_TIMEOUT = Duration.ofSeconds(1)
private const val HIDDEN_VALUE = "[hidden]"

private const val MAX_MESSAGES = 500
private val READ_TIME_LIMIT = Duration.ofSeconds(5)
private val SEARCH_TIME_LIMIT = Duration.ofSeconds(20)
private val POLL_TIME = Duration.ofMillis(250)
private const val FETCH_MAX_BYTES = 16 * 1024 * 1024
private const val WINDOW_GROWTH = 4L
// close() waits for the open prefetch, so the default of 500 ms makes each read slower.
private const val FETCH_MAX_WAIT_MS = 100

private const val MAX_VALUE_BYTES = 64 * 1024
private const val MAX_KEY_BYTES = 4 * 1024
private const val MAX_HEADERS = 100
private const val HEX_PREVIEW_BYTES = 64

internal fun registerKafka(dispatcher: Dispatcher, mapper: ObjectMapper) {
    fun register(method: String, call: (KafkaSettings, JsonNode?) -> Any) =
        dispatcher.register(method, RpcHandler { params -> mapper.valueToTree(call(KafkaSettings.from(params), params)) })

    val registry = SchemaRegistry(mapper)
    register("kafka.topics") { settings, _ -> settings.withAdmin(::listTopics) }
    register("kafka.topic") { settings, params ->
        val topic = params.requireText("topic")
        settings.withAdmin { readTopic(it, topic) }
    }
    register("kafka.groups") { settings, params ->
        val topic = params.optionalText("topic")
        settings.withAdmin { listGroups(it, topic) }
    }
    register("kafka.group") { settings, params ->
        val groupId = params.requireText("groupId")
        settings.withAdmin { readGroup(it, groupId) }
    }
    register("kafka.messages") { settings, params ->
        val request = MessageRequest.from(params)
        val decoder = params.optionalText(REGISTRY_URL)?.let { MessageDecoder(mapper) { path -> registry.get(params, path) } }
        settings.withConsumer { readMessages(it, request, settings.connectTimeout, decoder) }
    }
    register("kafka.produce") { settings, params ->
        val message = OutgoingMessage.from(params)
        settings.withAdmin { requireTarget(it, message) }
        settings.withProducer { sendMessage(it, message) }
    }
    register("kafka.group.resetOffsets") { settings, params ->
        val request = ResetRequest.from(params)
        settings.withAdmin { resetOffsets(it, request, settings.timeout) }
    }
    register("kafka.topic.create") { settings, params ->
        val topic = newTopic(params)
        settings.withAdmin { createTopic(it, topic) }
    }
    register("kafka.topic.delete") { settings, params ->
        val topic = params.requireText("topic")
        settings.withAdmin { deleteTopic(it, topic) }
    }
    register("kafka.topic.setConfig") { settings, params ->
        val setting = TopicSetting.from(params)
        settings.withAdmin { setTopicConfig(it, setting) }
    }
    register("kafka.topic.addPartitions") { settings, params ->
        val topic = params.requireText("topic")
        val total = newTotal(params)
        settings.withAdmin { addPartitions(it, topic, total) }
    }
    register("kafka.group.delete") { settings, params ->
        val groupId = params.requireText("groupId")
        settings.withAdmin { deleteGroup(it, groupId) }
    }
    dispatcher.register("kafka.subjects", registry)
    dispatcher.register("kafka.schema", RpcHandler { params -> mapper.valueToTree(registry.schema(params)) })
}

internal fun JsonNode?.optionalText(name: String): String? =
    this?.get(name)?.takeIf { it.isTextual }?.asText()?.takeIf { it.isNotEmpty() }

// This is not a data class, because toString() must not show the password.
internal class KafkaSettings(
    val bootstrapServers: String,
    private val tls: Boolean,
    private val sasl: Sasl?,
    timeoutSec: Long,
) {
    class Sasl(val mechanism: String, val username: String, val password: String)

    val timeout: Duration = Duration.ofSeconds(timeoutSec.coerceIn(1, MAX_TIMEOUT_SECONDS))
    val connectTimeout: Duration = minOf(timeout, CONNECT_TIMEOUT)

    fun clientProperties(): Map<String, Any> {
        val timeoutMs = timeout.toMillis().toInt()
        val common = mapOf(
            CommonClientConfigs.BOOTSTRAP_SERVERS_CONFIG to bootstrapServers,
            CommonClientConfigs.SECURITY_PROTOCOL_CONFIG to securityProtocol(),
            CommonClientConfigs.REQUEST_TIMEOUT_MS_CONFIG to timeoutMs,
            CommonClientConfigs.DEFAULT_API_TIMEOUT_MS_CONFIG to timeoutMs,
        )
        if (sasl == null) return common
        return common + mapOf(
            SaslConfigs.SASL_MECHANISM to sasl.mechanism,
            SaslConfigs.SASL_JAAS_CONFIG to "${LOGIN_MODULES.getValue(sasl.mechanism)} required " +
                "username=${jaasQuote(sasl.username)} password=${jaasQuote(sasl.password)};",
        )
    }

    fun consumerProperties(): Map<String, Any> = clientProperties() + mapOf(
        ConsumerConfig.KEY_DESERIALIZER_CLASS_CONFIG to ByteArrayDeserializer::class.java,
        ConsumerConfig.VALUE_DESERIALIZER_CLASS_CONFIG to ByteArrayDeserializer::class.java,
        ConsumerConfig.ENABLE_AUTO_COMMIT_CONFIG to false,
        ConsumerConfig.ISOLATION_LEVEL_CONFIG to "read_uncommitted",
        ConsumerConfig.AUTO_OFFSET_RESET_CONFIG to "earliest",
        // A read of an unknown topic must not create the topic.
        ConsumerConfig.ALLOW_AUTO_CREATE_TOPICS_CONFIG to false,
        ConsumerConfig.FETCH_MAX_BYTES_CONFIG to FETCH_MAX_BYTES,
        ConsumerConfig.FETCH_MAX_WAIT_MS_CONFIG to FETCH_MAX_WAIT_MS,
    )

    fun <T> withAdmin(read: (Admin) -> T): T = connect {
        val admin = Admin.create(clientProperties())
        try {
            val options = DescribeClusterOptions().timeoutMs(connectTimeout.toMillis().toInt())
            admin.describeCluster(options).nodes().await()
            read(admin)
        } finally {
            admin.close(CLOSE_TIMEOUT)
        }
    }

    fun <T> withConsumer(read: (Consumer<ByteArray, ByteArray>) -> T): T = connect {
        val consumer = KafkaConsumer<ByteArray, ByteArray>(consumerProperties())
        try {
            read(consumer)
        } finally {
            consumer.close(CLOSE_TIMEOUT)
        }
    }

    private fun securityProtocol(): String = when {
        sasl != null -> if (tls) "SASL_SSL" else "SASL_PLAINTEXT"
        else -> if (tls) "SSL" else "PLAINTEXT"
    }

    /** Runs [call], which starts a Kafka client. */
    fun <T> connect(call: () -> T): T {
        requireOpenPort(bootstrapServers)
        return translateErrors(call)
    }

    fun <T> translateErrors(call: () -> T): T = try {
        call()
    } catch (e: TimeoutException) {
        throw RuntimeException(
            "Kafka at $bootstrapServers did not answer in time. " +
                "Check the address, the port, and the TLS and SASL settings of the connection.")
    } catch (e: SaslAuthenticationException) {
        throw RuntimeException("Kafka refused the SASL login: ${e.message}")
    } catch (e: SslAuthenticationException) {
        throw RuntimeException("The TLS connection to Kafka failed: ${e.cause?.message ?: e.message}")
    } catch (e: KafkaException) {
        val configError = generateSequence<Throwable>(e) { it.cause }.firstOrNull { it is ConfigException }
        if (configError != null) throw InvalidParamsException(configError.message ?: "Invalid Kafka settings")
        throw RuntimeException(e.message ?: e.javaClass.simpleName)
    }

    companion object {
        fun from(params: JsonNode?): KafkaSettings = KafkaSettings(
            bootstrapServers = params.requireText("bootstrapServers"),
            tls = params?.get("tls")?.asBoolean() == true,
            sasl = sasl(params),
            timeoutSec = HttpGetHandler.timeoutSec(params),
        )

        private fun sasl(params: JsonNode?): Sasl? {
            val mechanism = params.optionalText("saslMechanism") ?: return null
            if (mechanism !in LOGIN_MODULES) {
                throw InvalidParamsException("saslMechanism must be one of ${LOGIN_MODULES.keys.joinToString()}")
            }
            val username = params.optionalText("username")
            val password = params.optionalText("password")
            if (username == null || password == null) {
                throw InvalidParamsException("SASL $mechanism needs a user name and a password")
            }
            return Sasl(mechanism, username, password)
        }
    }
}

// The JAAS parser ends a quoted text at a line break, so a line break needs an escape too.
private fun jaasQuote(text: String): String {
    val escaped = text.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", "\\n").replace("\r", "\\r")
    return "\"$escaped\""
}

internal fun <T> Future<T>.await(): T = try {
    get()
} catch (e: ExecutionException) {
    throw e.cause ?: e
}

private fun <T> KafkaFuture<T>.awaitOrNull(): T? = try {
    await()
} catch (e: ApiException) {
    null
}

internal fun Node?.isAvailable(): Boolean = this != null && !isEmpty

private fun listTopics(admin: Admin): List<Map<String, Any>> {
    val names = admin.listTopics(ListTopicsOptions().listInternal(true)).names().await()
    return describeTopics(admin, names).sortedBy { it.name() }.map(::topicRow)
}

/** Leaves out the topics that do not exist and the topics that the user cannot read. */
private fun describeTopics(admin: Admin, names: Collection<String>): List<TopicDescription> =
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

private fun readTopic(admin: Admin, name: String): Map<String, Any?> {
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

private fun partitionsWithLeader(topic: TopicDescription): List<TopicPartition> =
    topic.partitions().filter { it.leader().isAvailable() }.map { TopicPartition(topic.name(), it.partition()) }

private fun readOffsets(admin: Admin, partitions: List<TopicPartition>, spec: OffsetSpec): Map<TopicPartition, Long> {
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

/** Returns false when a broker did not list its groups. An error of all brokers is an error of the request. */
internal fun isCompleteListing(found: Int, errors: Collection<Throwable>): Boolean {
    if (found == 0) errors.firstOrNull()?.let { throw it }
    return errors.isEmpty()
}

private fun listGroups(admin: Admin, topic: String?): Map<String, Any> {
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

private fun readGroup(admin: Admin, groupId: String): Map<String, Any?> {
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

internal fun JsonNode?.optionalNumber(name: String, range: LongRange): Long? =
    if (this == null || !hasNonNull(name)) null else requireNumber(name, range)

internal fun JsonNode?.requireNumber(name: String, range: LongRange): Long =
    this?.get(name)?.takeIf { it.isIntegralNumber && it.canConvertToLong() }?.asLong()?.takeIf { it in range }
        ?: throw InvalidParamsException("$name must be a whole number from ${range.first} to ${range.last}")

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
                offset = if (from == StartPosition.OFFSET) params.requireNumber("offset", 0L..Long.MAX_VALUE) else 0,
                time = if (from == StartPosition.TIME) params.requireNumber("time", 0L..Long.MAX_VALUE) else 0,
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
