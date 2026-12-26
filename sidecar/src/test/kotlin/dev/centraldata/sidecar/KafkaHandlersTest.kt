package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import dev.centraldata.sidecar.handlers.KafkaSettings
import dev.centraldata.sidecar.handlers.MessageDecoder
import dev.centraldata.sidecar.handlers.MessageRequest
import dev.centraldata.sidecar.handlers.configRows
import dev.centraldata.sidecar.handlers.groupDetail
import dev.centraldata.sidecar.handlers.kafkaMessage
import dev.centraldata.sidecar.handlers.isCompleteListing
import dev.centraldata.sidecar.handlers.partitionRow
import dev.centraldata.sidecar.handlers.readMessages
import dev.centraldata.sidecar.handlers.registerHandlers
import dev.centraldata.sidecar.handlers.topicRow
import dev.centraldata.sidecar.handlers.totalLag
import org.apache.kafka.clients.admin.Config
import org.apache.kafka.clients.admin.ConfigEntry
import org.apache.kafka.clients.admin.ConsumerGroupDescription
import org.apache.kafka.clients.admin.MemberAssignment
import org.apache.kafka.clients.admin.MemberDescription
import org.apache.kafka.clients.admin.TopicDescription
import org.apache.kafka.clients.consumer.ConsumerRecord
import org.apache.kafka.clients.consumer.ConsumerRecords
import org.apache.kafka.clients.consumer.MockConsumer
import org.apache.kafka.clients.consumer.OffsetAndTimestamp
import org.apache.kafka.clients.consumer.OffsetResetStrategy
import org.apache.kafka.common.ConsumerGroupState
import org.apache.kafka.common.Node
import org.apache.kafka.common.PartitionInfo
import org.apache.kafka.common.TopicPartition
import org.apache.kafka.common.TopicPartitionInfo
import org.apache.kafka.common.config.types.Password
import org.apache.kafka.common.errors.GroupAuthorizationException
import org.apache.kafka.common.errors.TimeoutException
import org.apache.kafka.common.errors.TopicAuthorizationException
import org.apache.kafka.common.header.internals.RecordHeaders
import org.apache.kafka.common.record.TimestampType
import org.apache.kafka.common.security.JaasContext
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTimeout
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertAll
import java.net.InetAddress
import java.net.ServerSocket
import java.time.Duration
import java.util.Optional
import kotlin.concurrent.thread

private const val TOPIC = "orders"
private const val SECRET = "s3cret-value"
private const val FIRST_REQUEST_BYTES = 14

class KafkaHandlersTest {
    private val mapper = ObjectMapper().registerKotlinModule()
    private val dispatcher = Dispatcher(mapper).also { registerHandlers(it, mapper) }
    private val node1 = Node(1, "broker-1", 9092)
    private val node2 = Node(2, "broker-2", 9092)

    private fun call(method: String, vararg params: Pair<String, Any>): JsonNode =
        mapper.readTree(mapper.writeValueAsString(dispatcher.dispatch(mapper.writeValueAsString(
            mapOf("jsonrpc" to "2.0", "id" to 1, "method" to method, "params" to params.toMap())))))

    private fun settings(vararg params: Pair<String, Any>) =
        KafkaSettings.from(mapper.valueToTree(mapOf("bootstrapServers" to "b:9092") + params))

    private fun request(vararg params: Pair<String, Any>) =
        MessageRequest.from(mapper.valueToTree(mapOf("topic" to TOPIC, "limit" to 10) + params))

    @Test
    fun `tls and the SASL mechanism give the security protocol`() {
        fun protocol(vararg params: Pair<String, Any>) = settings(*params).clientProperties()["security.protocol"]
        val login = arrayOf("saslMechanism" to "PLAIN", "username" to "u", "password" to "p")
        assertEquals("PLAINTEXT", protocol())
        assertEquals("SSL", protocol("tls" to true))
        assertEquals("SASL_PLAINTEXT", protocol(*login))
        assertEquals("SASL_SSL", protocol("tls" to true, *login))
    }

    @Test
    fun `the JAAS parser reads back a user name and a password with special characters`() {
        val username = """do"main\user"""
        val password = "a\"b\\c;\n d='e'\\\""
        val jaas = settings("saslMechanism" to "SCRAM-SHA-512", "username" to username, "password" to password)
            .clientProperties().getValue("sasl.jaas.config") as String
        val entry = JaasContext.loadClientContext(mapOf("sasl.jaas.config" to Password(jaas)))
            .configurationEntries().single()
        assertEquals("org.apache.kafka.common.security.scram.ScramLoginModule", entry.loginModuleName)
        assertEquals(username, entry.options["username"])
        assertEquals(password, entry.options["password"])
    }

    @Test
    fun `an incomplete SASL login is an invalid param and the error has no secret`() {
        val noUser = call("kafka.topics", "bootstrapServers" to "b:9092", "saslMechanism" to "PLAIN", "password" to SECRET)
        val noPassword = call("kafka.topics", "bootstrapServers" to "b:9092", "saslMechanism" to "PLAIN", "username" to "u")
        val unknown = call("kafka.topics", "bootstrapServers" to "b:9092", "saslMechanism" to "GSSAPI", "password" to SECRET)
        for (response in listOf(noUser, noPassword, unknown)) {
            assertEquals(RpcErrorCodes.INVALID_PARAMS, response["error"]["code"].asInt(), response.toString())
            assertFalse(response.toString().contains(SECRET))
        }
    }

    @Test
    fun `a refused connection gives its error before the time limit`() {
        val port = ServerSocket(0, 1, InetAddress.getLoopbackAddress()).use { it.localPort }
        assertTimeout(Duration.ofSeconds(3)) {
            val response = call("kafka.topics", "bootstrapServers" to "127.0.0.1:$port,localhost:$port", "timeoutSec" to 30)
            assertEquals("Cannot connect to Kafka at 127.0.0.1:$port,localhost:$port (Connection refused)", response["error"]["message"].asText())
        }
    }

    @Test
    fun `a server that is not Kafka gives its error before the time limit`() {
        val answers = mapOf(
            "HTTP/1.1 400 Bad Request\r\n\r\n" to "is a web server, not Kafka. Check the port of the connection.",
            "\u0015\u0003\u0003\u0000\u0002\u0002\u0046" to "uses TLS. Enable TLS in the connection.",
            "SSH-2.0-OpenSSH_9.9\r\n" to "is not Kafka. Check the port of the connection.",
        )
        for ((answer, message) in answers) answeringServer(answer.toByteArray(Charsets.ISO_8859_1)).use { server ->
            val address = "127.0.0.1:${server.localPort}"
            assertTimeout(Duration.ofSeconds(3)) {
                val response = call("kafka.topics", "bootstrapServers" to address, "timeoutSec" to 30)
                assertEquals("$address $message", response["error"]["message"].asText())
            }
        }
    }

    @Test
    fun `a server without TLS gives its error before the time limit`() {
        // A Kafka broker without TLS closes the connection.
        for (answer in listOf("", "HTTP/1.1 400 Bad Request\r\n\r\n")) answeringServer(answer.toByteArray()).use { server ->
            val address = "127.0.0.1:${server.localPort}"
            assertTimeout(Duration.ofSeconds(3)) {
                val response = call("kafka.topics", "bootstrapServers" to address, "tls" to true, "timeoutSec" to 30)
                assertEquals("$address does not accept a TLS connection. Check the port, or disable TLS in the connection.",
                    response["error"]["message"].asText())
            }
        }
    }

    /** Sends the same bytes after the first bytes of each client, and closes the connection. */
    private fun answeringServer(answer: ByteArray) = ServerSocket(0, 5, InetAddress.getLoopbackAddress()).also { server ->
        thread(isDaemon = true) {
            while (!server.isClosed) runCatching {
                server.accept().use { client ->
                    client.getInputStream().readNBytes(FIRST_REQUEST_BYTES)
                    client.getOutputStream().write(answer)
                    client.shutdownOutput()
                    client.getInputStream().readAllBytes()
                }
            }
        }
    }

    @Test
    fun `an empty item in the server list does not hide a refused connection`() {
        val port = ServerSocket(0, 1, InetAddress.getLoopbackAddress()).use { it.localPort }
        for (servers in listOf("127.0.0.1:$port,", "127.0.0.1:$port, ,localhost:$port")) {
            val message = call("kafka.topics", "bootstrapServers" to servers, "timeoutSec" to 1)["error"]["message"].asText()
            assertEquals("Cannot connect to Kafka at $servers (Connection refused)", message)
        }
    }

    @Test
    fun `a server list with only empty items is not a refused connection`() {
        val message = call("kafka.topics", "bootstrapServers" to " , ", "timeoutSec" to 1)["error"]["message"].asText()
        assertFalse(message.contains("Connection refused"), message)
    }

    @Test
    fun `a missing permission to read gives a text without the words of the Kafka client`() {
        val settings = KafkaSettings("127.0.0.1:1", tls = false, sasl = null, timeoutSec = 1)
        fun error(cause: Exception) =
            assertThrows(RuntimeException::class.java) { settings.translateErrors { throw cause } }.message
        assertEquals("Kafka does not let this user read this group", error(GroupAuthorizationException("FindCoordinator failed")))
        assertEquals("Kafka does not let this user read this topic", error(TopicAuthorizationException("Topic authorization failed.")))
        assertEquals("Kafka does not let this user read this topic", error(TopicAuthorizationException(setOf("secret"))))
    }

    @Test
    fun `a server that is not Kafka or does not answer gets the time limit error`() {
        ServerSocket(0, 5, InetAddress.getLoopbackAddress()).use { silent ->
            val refused = ServerSocket(0, 1, InetAddress.getLoopbackAddress()).use { it.localPort }
            val servers = "127.0.0.1:$refused,127.0.0.1:${silent.localPort}"
            val message = call("kafka.topics", "bootstrapServers" to servers, "timeoutSec" to 1)["error"]["message"].asText()
            assertTrue(message.startsWith("Kafka at $servers did not answer in time."), message)
        }
    }

    @Test
    fun `an unknown host is reported with its name`() {
        val message = call("kafka.topics", "bootstrapServers" to "kafka.invalid:9092")["error"]["message"].asText()
        assertEquals("Cannot find the host of Kafka at kafka.invalid:9092. Check the name and the network, for example the VPN.", message)
    }

    @Test
    fun `a list with an unknown host is not a refused connection`() {
        val port = ServerSocket(0, 1, InetAddress.getLoopbackAddress()).use { it.localPort }
        val servers = "127.0.0.1:$port,kafka.invalid:9092"
        val message = call("kafka.topics", "bootstrapServers" to servers, "timeoutSec" to 1)["error"]["message"].asText()
        assertTrue(message.startsWith("Kafka at $servers did not answer in time."), message)
    }

    @Test
    fun `a refused connection to an IPv6 address gives its error`() {
        val port = ServerSocket(0, 1, InetAddress.getLoopbackAddress()).use { it.localPort }
        val message = call("kafka.topics", "bootstrapServers" to "[::1]:$port", "timeoutSec" to 1)["error"]["message"].asText()
        assertEquals("Cannot connect to Kafka at [::1]:$port (Connection refused)", message)
    }

    @Test
    fun `a broker that is down gives one clear error for each method`() {
        val port = ServerSocket(0, 1, InetAddress.getLoopbackAddress()).use { it.localPort }
        val connection = arrayOf<Pair<String, Any>>(
            "bootstrapServers" to "127.0.0.1:$port", "timeoutSec" to 1,
            "saslMechanism" to "PLAIN", "username" to "u", "password" to SECRET)
        assertAll(listOf("kafka.topics", "kafka.topic", "kafka.groups", "kafka.group", "kafka.messages",
            "kafka.produce", "kafka.group.resetOffsets", "kafka.topic.create", "kafka.topic.delete",
            "kafka.topic.setConfig", "kafka.topic.addPartitions", "kafka.group.delete").map { method ->
            {
                assertTimeout(Duration.ofSeconds(10)) {
                    val response = call(method, *connection,
                        "topic" to TOPIC, "groupId" to "g", "from" to "latest", "limit" to 1, "to" to "latest",
                        "name" to "retention.ms", "partitions" to 3)
                    val message = response["error"]["message"].asText()
                    assertEquals("Cannot connect to Kafka at 127.0.0.1:$port (Connection refused)", message, method)
                    assertFalse(response.toString().contains(SECRET))
                }
            }
        })
    }

    @Test
    fun `a new total of partitions that is absent or out of range is an invalid param`() {
        for (params in listOf(emptyArray(), arrayOf("partitions" to 0), arrayOf("partitions" to 10_001))) {
            val response = call("kafka.topic.addPartitions", "bootstrapServers" to "b:9092", "topic" to TOPIC, *params)
            assertEquals(RpcErrorCodes.INVALID_PARAMS, response["error"]["code"].asInt(), response.toString())
        }
    }

    @Test
    fun `an open fetch does not delay the end of a read for long`() {
        assertEquals(100, settings().consumerProperties()["fetch.max.wait.ms"])
    }

    @Test
    fun `an invalid server address is an invalid param`() {
        val response = call("kafka.topics", "bootstrapServers" to "no-port")
        assertEquals(RpcErrorCodes.INVALID_PARAMS, response["error"]["code"].asInt(), response.toString())
        assertTrue(response["error"]["message"].asText().contains("no-port"))
    }

    @Test
    fun `a topic row counts the partitions with replicas that are not in sync, and those without a leader`() {
        val topic = TopicDescription(TOPIC, false, listOf(
            TopicPartitionInfo(0, node1, listOf(node1, node2), listOf(node1, node2)),
            TopicPartitionInfo(1, node1, listOf(node1, node2), listOf(node1)),
            TopicPartitionInfo(2, null, listOf(node1, node2), emptyList())))
        assertEquals(
            mapOf("name" to TOPIC, "partitions" to 3, "replication" to 2, "internal" to false,
                "underReplicated" to 2, "leaderless" to 1),
            topicRow(topic))
    }

    @Test
    fun `a partition without a leader has null values`() {
        val row = partitionRow(TopicPartitionInfo(3, null, listOf(node1, node2), emptyList()), null, null)
        assertEquals(
            mapOf("partition" to 3, "leader" to null, "replicas" to listOf(1, 2), "isr" to emptyList<Int>(),
                "beginOffset" to null, "endOffset" to null),
            row)
    }

    @Test
    fun `the configs have no default values and hide sensitive values`() {
        fun entry(name: String, value: String, source: ConfigEntry.ConfigSource, sensitive: Boolean = false) =
            ConfigEntry(name, value, source, sensitive, false, emptyList(), ConfigEntry.ConfigType.STRING, null)
        val rows = configRows(Config(listOf(
            entry("secret.key", SECRET, ConfigEntry.ConfigSource.DYNAMIC_TOPIC_CONFIG, sensitive = true),
            entry("cleanup.policy", "compact", ConfigEntry.ConfigSource.DYNAMIC_TOPIC_CONFIG),
            entry("max.message.bytes", "9", ConfigEntry.ConfigSource.STATIC_BROKER_CONFIG),
            entry("retention.ms", "1", ConfigEntry.ConfigSource.DEFAULT_CONFIG))))
        assertEquals(
            listOf(mapOf("name" to "cleanup.policy", "value" to "compact", "ofTopic" to true),
                mapOf("name" to "max.message.bytes", "value" to "9", "ofTopic" to false),
                mapOf("name" to "secret.key", "value" to "[hidden]", "ofTopic" to true)),
            rows)
    }

    @Test
    fun `a group list without the groups of one broker is not complete`() {
        val down = TimeoutException("broker 2")
        assertTrue(isCompleteListing(3, emptyList()))
        assertFalse(isCompleteListing(3, listOf(down)))
        assertThrows(TimeoutException::class.java) { isCompleteListing(0, listOf(down)) }
    }

    @Test
    fun `the total lag is null when an end offset is unknown`() {
        val p0 = TopicPartition(TOPIC, 0)
        val p1 = TopicPartition(TOPIC, 1)
        assertEquals(7, totalLag(mapOf(p0 to 5L, p1 to 8L), mapOf(p0 to 10L, p1 to 10L)))
        assertNull(totalLag(mapOf(p0 to 5L, p1 to 8L), mapOf(p0 to 10L)))
    }

    @Test
    fun `the group detail joins the committed offsets and the assigned partitions`() {
        val p0 = TopicPartition(TOPIC, 0)
        val p1 = TopicPartition(TOPIC, 1)
        val gone = TopicPartition("deleted", 0)
        val member = MemberDescription("m", Optional.empty(), "client-1", "/h", MemberAssignment(setOf(p0, p1)))
        val group = ConsumerGroupDescription("g", false, listOf(member), "range", ConsumerGroupState.STABLE, node1)
        val detail = groupDetail(group, mapOf(p0 to 4L, gone to 2L), mapOf(p0 to 10L, p1 to 3L))
        fun row(key: TopicPartition, committed: Long?, end: Long?, lag: Long?, client: String?) = mapOf(
            "topic" to key.topic(), "partition" to key.partition(),
            "committed" to committed, "end" to end, "lag" to lag, "clientId" to client)
        assertEquals("Stable", detail["state"])
        assertEquals("broker-1:9092", detail["coordinator"])
        assertEquals(
            listOf(row(gone, 2, null, null, null), row(p0, 4, 10, 6, "client-1"), row(p1, null, 3, null, "client-1")),
            detail["offsets"])
    }

    private fun record(partition: Int, offset: Long, value: ByteArray?, key: ByteArray? = null, time: Long = offset) =
        ConsumerRecord<ByteArray, ByteArray>(TOPIC, partition, offset, time, TimestampType.CREATE_TIME, 0, 0, key, value,
            RecordHeaders(), Optional.empty())

    /** Gives a consumer that returns the records of the assigned partitions, from the current position. */
    private fun consumer(end: Map<Int, Long>, records: List<ConsumerRecord<ByteArray, ByteArray>>) =
        object : MockConsumer<ByteArray, ByteArray>(OffsetResetStrategy.EARLIEST) {
            override fun poll(timeout: Duration): ConsumerRecords<ByteArray, ByteArray> {
                val found = records.filter {
                    val key = TopicPartition(it.topic(), it.partition())
                    key in assignment() && it.offset() >= position(key)
                }
                assignment().forEach { seek(it, end.getValue(it.partition())) }
                return ConsumerRecords(
                    found.groupBy { TopicPartition(it.topic(), it.partition()) })
            }

            override fun offsetsForTimes(times: Map<TopicPartition, Long>, timeout: Duration) =
                times.mapValues { (key, time) ->
                    records.filter { it.partition() == key.partition() && it.timestamp() >= time }
                        .minByOrNull { it.offset() }?.let { OffsetAndTimestamp(it.offset(), it.timestamp()) }
                }
        }.apply {
            val keys = end.mapKeys { TopicPartition(TOPIC, it.key) }
            updatePartitions(TOPIC, end.keys.map { PartitionInfo(TOPIC, it, node1, arrayOf(node1), arrayOf(node1)) })
            updateBeginningOffsets(keys.mapValues { 0L })
            updateEndOffsets(keys)
        }

    private fun read(consumer: MockConsumer<ByteArray, ByteArray>, vararg params: Pair<String, Any>) =
        readMessages(consumer, request(*params), Duration.ofSeconds(1))

    private fun texts(partition: Int, offsets: LongRange, time: (Long) -> Long = { it }) =
        offsets.map { record(partition, it, "$partition-$it".toByteArray(), time = time(it)) }

    @Test
    fun `latest gives the newest messages of all partitions first`() {
        val records = texts(0, 0L..9L) { it * 10 } + texts(1, 0L..9L) { it * 10 + 5 }
        val page = read(consumer(mapOf(0 to 10L, 1 to 10L), records), "from" to "latest", "limit" to 3)
        assertEquals(listOf("1-9", "0-9", "1-8"), page.messages.map { it.value })
        assertTrue(page.complete)
    }

    @Test
    fun `latest reads older offsets when the end of a partition has gaps`() {
        val page = read(consumer(mapOf(0 to 100L), texts(0, 0L..4L)), "from" to "latest", "limit" to 2)
        assertEquals(listOf(4L, 3L), page.messages.map { it.offset })
        assertTrue(page.complete)
    }

    @Test
    fun `earliest and offset give the oldest messages first from the start position`() {
        val records = texts(0, 0L..9L)
        val earliest = read(consumer(mapOf(0 to 10L), records), "from" to "earliest", "limit" to 2)
        assertEquals(listOf(0L, 1L), earliest.messages.map { it.offset })
        val offset = read(consumer(mapOf(0 to 10L), records), "from" to "offset", "offset" to 8, "partition" to 0)
        assertEquals(listOf(8L, 9L), offset.messages.map { it.offset })
        val pastEnd = read(consumer(mapOf(0 to 10L), records), "from" to "offset", "offset" to 99, "partition" to 0)
        assertEquals(emptyList<Long>(), pastEnd.messages.map { it.offset })
        assertTrue(pastEnd.complete)
    }

    @Test
    fun `a start time skips older messages and partitions without newer messages`() {
        val records = texts(0, 0L..9L) { it * 10 } + texts(1, 0L..9L)
        val page = read(consumer(mapOf(0 to 10L, 1 to 10L), records), "from" to "time", "time" to 75)
        assertEquals(listOf("0-8", "0-9"), page.messages.map { it.value })
        assertTrue(page.complete)
        assertThrows(InvalidParamsException::class.java) { request("from" to "time") }
    }

    @Test
    fun `a slow search for the start time does not use the time to read`() {
        val slow = object : MockConsumer<ByteArray, ByteArray>(OffsetResetStrategy.EARLIEST) {
            override fun offsetsForTimes(times: Map<TopicPartition, Long>, timeout: Duration): Map<TopicPartition, OffsetAndTimestamp> {
                Thread.sleep(300)
                return times.mapValues { OffsetAndTimestamp(0, 0) }
            }
        }.apply {
            val key = TopicPartition(TOPIC, 0)
            updatePartitions(TOPIC, listOf(PartitionInfo(TOPIC, 0, node1, arrayOf(node1), arrayOf(node1))))
            updateBeginningOffsets(mapOf(key to 0L))
            updateEndOffsets(mapOf(key to 1L))
            schedulePollTask { addRecord(record(0, 0, "a".toByteArray())) }
        }
        val page = readMessages(slow, request("from" to "time", "time" to 0), Duration.ofSeconds(1),
            timeLimit = Duration.ofMillis(200))
        assertEquals(listOf("a"), page.messages.map { it.value })
        assertTrue(page.complete)
    }

    @Test
    fun `a search gives the messages with the text in the key or the value and counts the messages that it read`() {
        val records = listOf(
            record(0, 0, "Order A-7 paid".toByteArray()),
            record(0, 1, "other".toByteArray(), key = "a-7".toByteArray()),
            record(0, 2, null),
        ) + texts(0, 3L..99L)
        fun search(from: String) = read(consumer(mapOf(0 to 100L), records), "from" to from, "limit" to 2, "contains" to "a-7")
        assertEquals(listOf(0L, 1L), search("earliest").messages.map { it.offset })
        assertEquals(listOf(1L, 0L), search("latest").messages.map { it.offset })
        assertEquals(100, search("latest").scanned)
    }

    @Test
    fun `a read names the partitions without a leader and reads the others`() {
        val mock = consumer(mapOf(0 to 1L), listOf(record(0, 0, "a".toByteArray())))
        mock.updatePartitions(TOPIC, listOf(
            PartitionInfo(TOPIC, 0, node1, arrayOf(node1), arrayOf(node1)),
            PartitionInfo(TOPIC, 2, null, arrayOf(node2), emptyArray()),
            PartitionInfo(TOPIC, 1, Node.noNode(), arrayOf(node2), emptyArray())))
        val page = read(mock, "from" to "latest")
        assertEquals(listOf(1, 2), page.leaderless)
        assertEquals(1, page.messages.size)
        assertTrue(page.complete)
    }

    @Test
    fun `a read that reaches the time limit ends and is not complete`() {
        val silent = object : MockConsumer<ByteArray, ByteArray>(OffsetResetStrategy.EARLIEST) {}.apply {
            val key = TopicPartition(TOPIC, 0)
            updatePartitions(TOPIC, listOf(PartitionInfo(TOPIC, 0, node1, arrayOf(node1), arrayOf(node1))))
            updateBeginningOffsets(mapOf(key to 0L))
            updateEndOffsets(mapOf(key to 5L))
        }
        val page = readMessages(silent, request("from" to "latest"), Duration.ofSeconds(1), timeLimit = Duration.ofMillis(50))
        assertFalse(page.complete)
        assertEquals(0, page.messages.size)
    }

    @Test
    fun `an unknown topic, an unknown partition and a limit out of range are invalid params`() {
        val consumer = consumer(mapOf(0 to 1L), emptyList())
        assertThrows(InvalidParamsException::class.java) { read(consumer, "topic" to "other", "from" to "latest") }
        assertThrows(InvalidParamsException::class.java) { read(consumer, "partition" to 7, "from" to "latest") }
        assertThrows(InvalidParamsException::class.java) { request("from" to "latest", "limit" to 501) }
        assertThrows(InvalidParamsException::class.java) { request("from" to "offset") }
    }

    @Test
    fun `text stays text and other bytes become a hex preview`() {
        val text = kafkaMessage(record(0, 0, "grüße".toByteArray(), key = byteArrayOf(0xC3.toByte(), 0x28)))
        assertEquals("grüße", text.value)
        assertFalse(text.valueBinary)
        assertEquals("c3 28", text.key)
        assertTrue(text.keyBinary)
        val avro = kafkaMessage(record(0, 0, byteArrayOf(0, 0, 0, 0, 5, 65)))
        assertEquals("00 00 00 00 05 41", avro.value)
        assertTrue(avro.valueBinary)
    }

    @Test
    fun `a message with a schema ID is decoded and the search reads the decoded text`() {
        val schema = """{"type":"record","name":"Order","fields":[{"name":"city","type":"string"}]}"""
        val decoder = MessageDecoder(mapper) { mapper.valueToTree(mapOf("schema" to schema)) }
        val city = byteArrayOf(0, 0, 0, 0, 5, 8) + "Hué".toByteArray()
        val records = listOf(record(0, 0, city, key = "k".toByteArray()), record(0, 1, "plain".toByteArray()))
        val page = readMessages(consumer(mapOf(0 to 2L), records), request("from" to "earliest", "contains" to "\"city\""),
            Duration.ofSeconds(1), decoder)
        val message = page.messages.single()
        assertEquals("""{"city":"Hué"}""", message.value)
        assertEquals("Avro, ID 5", message.valueSchema)
        assertNull(message.keySchema)
        assertFalse(message.valueBinary)
    }

    @Test
    fun `a slow registry stops the read at the time limit and keeps the messages`() {
        val decoder = MessageDecoder(mapper) {
            Thread.sleep(100)
            mapper.valueToTree(mapOf("schema" to "{}", "schemaType" to "JSON"))
        }
        val records = (0L..9L).map { record(0, it, byteArrayOf(0, 0, 0, 0, it.toByte(), 49)) }
        val page = readMessages(consumer(mapOf(0 to 10L), records), request("from" to "earliest"), Duration.ofSeconds(1), decoder,
            timeLimit = Duration.ofMillis(150))
        assertFalse(page.complete)
        assertTrue(page.messages.size in 1..3, page.messages.size.toString())
    }

    @Test
    fun `a tombstone has a null value and no binary mark`() {
        val message = kafkaMessage(record(0, 0, null, key = "k".toByteArray()))
        assertNull(message.value)
        assertFalse(message.valueBinary)
    }

    @Test
    fun `a long value is cut at a character boundary and marked`() {
        val message = kafkaMessage(record(0, 0, ("a" + "é".repeat(40_000)).toByteArray()))
        assertEquals("a" + "é".repeat(32_767), message.value)
        assertTrue(message.truncated)
        assertFalse(message.valueBinary)
    }

    @Test
    fun `one partition keeps the order of its offsets when a producer sets an older time`() {
        val records = texts(0, 0L..3L) { 100 - it }
        val page = read(consumer(mapOf(0 to 4L), records), "from" to "latest", "partition" to 0)
        assertEquals(listOf(3L, 2L, 1L, 0L), page.messages.map { it.offset })
    }

    @Test
    fun `a message without a time has a null time`() {
        assertEquals(5L, kafkaMessage(record(0, 0, null, time = 5)).timestamp)
        assertNull(kafkaMessage(record(0, 0, null, time = ConsumerRecord.NO_TIMESTAMP)).timestamp)
    }

    @Test
    fun `a message with more headers than the limit is marked`() {
        fun messageWith(headers: Int) = kafkaMessage(record(0, 0, null).also { record ->
            repeat(headers) { record.headers().add("h$it", "v$it".toByteArray()) }
        })
        assertFalse(messageWith(100).truncated)
        val cut = messageWith(101)
        assertTrue(cut.truncated)
        assertEquals("h99" to "v99", cut.headers.last().let { it.key to it.value })
    }
}
