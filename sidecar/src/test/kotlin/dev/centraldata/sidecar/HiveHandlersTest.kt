package dev.centraldata.sidecar

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import dev.centraldata.sidecar.handlers.registerHandlers
import org.apache.hadoop.hive.metastore.api.FieldSchema
import org.apache.hadoop.hive.metastore.api.GetTableRequest
import org.apache.hadoop.hive.metastore.api.GetTableResult
import org.apache.hadoop.hive.metastore.api.NoSuchObjectException
import org.apache.hadoop.hive.metastore.api.Order
import org.apache.hadoop.hive.metastore.api.SerDeInfo
import org.apache.hadoop.hive.metastore.api.SkewedInfo
import org.apache.hadoop.hive.metastore.api.StorageDescriptor
import org.apache.hadoop.hive.metastore.api.Table
import org.apache.hadoop.hive.metastore.api.ThriftHiveMetastore
import org.apache.thrift.TApplicationException
import org.apache.thrift.TProcessor
import org.apache.thrift.protocol.TField
import org.apache.thrift.protocol.TMessage
import org.apache.thrift.protocol.TMessageType
import org.apache.thrift.protocol.TProtocol
import org.apache.thrift.protocol.TProtocolDecorator
import org.apache.thrift.protocol.TProtocolUtil
import org.apache.thrift.protocol.TStruct
import org.apache.thrift.protocol.TType
import org.apache.thrift.server.TServer
import org.apache.thrift.server.TThreadPoolServer
import org.apache.thrift.transport.TServerSocket
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.ByteArrayOutputStream
import java.io.PrintStream
import java.lang.reflect.Proxy
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.util.Base64
import kotlin.concurrent.thread

private const val TEXT_FORMAT = "org.apache.hadoop.mapred.TextInputFormat"
private const val SEQUENCE_FORMAT = "org.apache.hadoop.mapred.SequenceFileInputFormat"
private const val LAZY_SERDE = "org.apache.hadoop.hive.serde2.lazy.LazySimpleSerDe"

class HiveHandlersTest {
    private val mapper = ObjectMapper().registerKotlinModule()
    private val dispatcher = Dispatcher(mapper).also { registerHandlers(it, mapper) }
    private val servers = mutableListOf<TServer>()
    private val calls = java.util.concurrent.CopyOnWriteArrayList<String>()

    @AfterEach
    fun stop() = servers.forEach { it.stop() }

    private fun call(method: String, uri: String, vararg params: Pair<String, Any>): JsonNode =
        mapper.readTree(mapper.writeValueAsString(dispatcher.dispatch(mapper.writeValueAsString(mapOf(
            "jsonrpc" to "2.0", "id" to 1, "method" to method, "params" to mapOf("uri" to uri) + params)))))

    private fun result(method: String, uri: String, vararg params: Pair<String, Any>): JsonNode {
        val response = call(method, uri, *params)
        return response.get("result") ?: error(response.toString())
    }

    private fun failure(method: String, uri: String, vararg params: Pair<String, Any>): JsonNode {
        val response = call(method, uri, *params)
        return response.get("error") ?: error(response.toString())
    }

    private fun texts(node: JsonNode) = node.map { it.asText() }

    /** A metastore that knows only the given methods, as an older server does. */
    private fun metastore(methods: Map<String, (Array<Any?>) -> Any?>, processor: (TProcessor) -> TProcessor = { it }): String {
        val stub = Proxy.newProxyInstance(javaClass.classLoader, arrayOf(ThriftHiveMetastore.Iface::class.java)) { _, method, args ->
            calls += method.name
            val answer = methods[method.name]
                ?: throw TApplicationException(TApplicationException.UNKNOWN_METHOD, "Invalid method name: '${method.name}'")
            answer(args ?: emptyArray())
        } as ThriftHiveMetastore.Iface
        val socket = TServerSocket(InetSocketAddress(InetAddress.getLoopbackAddress(), 0))
        val server = TThreadPoolServer(TThreadPoolServer.Args(socket).processor(processor(ThriftHiveMetastore.Processor(stub))))
        servers += server
        thread(isDaemon = true) { server.serve() }
        return "thrift://127.0.0.1:${socket.serverSocket.localPort}"
    }

    private fun metastoreWith(vararg tables: Table, partitions: List<String> = emptyList()): String = metastore(mapOf(
        "set_ugi" to { _ -> emptyList<String>() },
        "get_table_req" to { args ->
            val request = args[0] as GetTableRequest
            GetTableResult(tables.find { it.dbName == request.dbName && it.tableName == request.tblName }
                ?: throw NoSuchObjectException("${request.dbName}.${request.tblName} table not found"))
        },
        "get_partition_names" to { args -> (args[2] as Short).toInt().let { if (it < 0) partitions else partitions.take(it) } }))

    private fun table(
        name: String, columns: List<FieldSchema>, input: String = TEXT_FORMAT, serde: String = LAZY_SERDE,
        parameters: Map<String, String> = emptyMap(), partitionKeys: List<FieldSchema> = emptyList()
    ) = Table().apply {
        dbName = "sales"
        tableName = name
        tableType = "MANAGED_TABLE"
        this.parameters = parameters
        this.partitionKeys = partitionKeys
        sd = StorageDescriptor().apply {
            cols = columns
            inputFormat = input
            serdeInfo = SerDeInfo("s", serde, emptyMap())
        }
    }

    private val id = FieldSchema("id", "bigint", "key")
    private val day = FieldSchema("day", "date", null)
    private val placeholder = listOf(FieldSchema("col", "array<string>", "from deserializer"))

    @Test
    fun `lists databases and tables in name order`() {
        val uri = metastore(mapOf(
            "get_all_databases" to { _ -> listOf("sales", "default") },
            "get_all_tables" to { args -> listOf("${args[0]}_b", "${args[0]}_a") }))
        assertEquals(listOf("default", "sales"), texts(result("hive.databases", uri)))
        assertEquals(listOf("sales_a", "sales_b"), texts(result("hive.tables", uri, "database" to "sales")))
    }

    @Test
    fun `describes a table`() {
        val orders = table("orders", listOf(id), "org.apache.hadoop.hive.ql.io.parquet.MapredParquetInputFormat",
            "parquet-serde", mapOf("b" to "2", "a" to "1"), listOf(day)).apply {
            owner = "ann"
            createTime = 1_700_000_000
            sd.location = "hdfs://nn/sales/orders"
            sd.outputFormat = "parquet-output"
            sd.bucketCols = listOf("id")
            sd.numBuckets = 8
            sd.serdeInfo.parameters = mapOf("serialization.format" to "1")
            sd.sortCols = listOf(Order("id", 1), Order("day", 0))
            sd.skewedInfo = SkewedInfo(listOf("id"), listOf(listOf("7")), emptyMap())
        }
        val expected = """{"name":"orders","database":"sales","type":"MANAGED_TABLE","owner":"ann","createdAt":1700000000000,
            "location":"hdfs://nn/sales/orders","format":"Parquet",
            "inputFormat":"org.apache.hadoop.hive.ql.io.parquet.MapredParquetInputFormat","outputFormat":"parquet-output",
            "serde":"parquet-serde","columns":[{"name":"id","type":"bigint","comment":"key"}],
            "partitionKeys":[{"name":"day","type":"date","comment":null}],"bucketColumns":["id"],"bucketCount":8,"serdeParameters":[{"name":"serialization.format","value":"1"}],
            "sortColumns":["id ASC","day DESC"],"skewedColumns":["id"],"parameters":[{"name":"a","value":"1"},{"name":"b","value":"2"}],"viewText":null}"""
        val actual = result("hive.table", metastoreWith(orders), "database" to "sales", "table" to "orders")
        assertEquals(mapper.readTree(expected), actual)
    }

    @Test
    fun `gives the SQL of a view and no storage format`() {
        val view = table("v", listOf(id)).apply {
            tableType = "VIRTUAL_VIEW"
            viewOriginalText = "SELECT id FROM orders"
        }
        val info = result("hive.table", metastoreWith(view), "database" to "sales", "table" to "v")
        assertEquals("SELECT id FROM orders", info.get("viewText").asText())
        assertTrue(info.get("format").isNull)
        assertTrue(info.get("createdAt").isNull)
    }

    @Test
    fun `a view of Hive keeps the quotes around its names`() {
        val view = table("v", listOf(id)).apply {
            tableType = "VIRTUAL_VIEW"
            viewOriginalText = "select odd name from orders"
            viewExpandedText = "select `orders`.`odd name` from `sales`.`orders`"
        }
        val info = result("hive.table", metastoreWith(view), "database" to "sales", "table" to "v")
        assertEquals("select `orders`.`odd name` from `sales`.`orders`", info["viewText"].asText())
    }

    @Test
    fun `gives the SQL and the columns of a view from Trino`() {
        fun encoded(kind: String, json: String) =
            "/* Presto $kind: ${Base64.getEncoder().encodeToString(json.toByteArray())} */"
        fun trinoView(name: String, text: String) = table(name, listOf(FieldSchema("dummy", "string", null))).apply {
            tableType = "VIRTUAL_VIEW"
            viewOriginalText = text
            viewExpandedText = "/* Presto View */"
        }
        val json = """{"originalSql":"SELECT id FROM orders","columns":[{"name":"id","type":"bigint","comment":"key"}]}"""
        val uri = metastoreWith(
            trinoView("v", encoded("View", json)),
            trinoView("m", encoded("Materialized View", json)),
            trinoView("odd", encoded("View", "no JSON")))
        fun info(name: String) = result("hive.table", uri, "database" to "sales", "table" to name)

        for (name in listOf("v", "m")) {
            assertEquals("SELECT id FROM orders", info(name)["viewText"].asText())
            assertEquals("""[{"name":"id","type":"bigint","comment":"key"}]""", info(name)["columns"].toString())
        }
        assertEquals(encoded("View", "no JSON"), info("odd")["viewText"].asText())
        assertEquals("dummy", info("odd")["columns"][0]["name"].asText())
    }

    @Test
    fun `gives a format name only when it is certain`() {
        val provider = "spark.sql.sources.provider"
        val expected = listOf(
            table("text", listOf(id)) to "Text",
            table("json", listOf(id), serde = "org.apache.hadoop.hive.serde2.JsonSerDe") to "JSON",
            table("regex", listOf(id), serde = "org.apache.hadoop.hive.serde2.RegexSerDe") to null,
            table("orc", listOf(id), "org.apache.hadoop.hive.ql.io.orc.OrcInputFormat") to "ORC",
            table("avro", listOf(id), "org.apache.hadoop.hive.ql.io.avro.AvroContainerInputFormat") to "Avro",
            table("iceberg", listOf(id), "org.apache.hadoop.mapred.FileInputFormat", parameters = mapOf("table_type" to "ICEBERG")) to "Iceberg",
            table("delta", placeholder, SEQUENCE_FORMAT, parameters = mapOf(provider to "DELTA")) to "Delta",
            table("custom", placeholder, SEQUENCE_FORMAT, parameters = mapOf(provider to "com.example.Source")) to null,
            table("hive", listOf(id), SEQUENCE_FORMAT, parameters = mapOf(provider to "hive")) to "SequenceFile")
        val uri = metastoreWith(*expected.map { it.first }.toTypedArray())
        for ((table, format) in expected) {
            val info = result("hive.table", uri, "database" to "sales", "table" to table.tableName)
            assertEquals(format, info.get("format").textValue(), table.tableName)
        }
    }

    @Test
    fun `reads a split Spark schema when the metastore columns are a placeholder`() {
        val schema = """{"type":"struct","fields":[
            {"name":"Id","type":"long","nullable":true,"metadata":{"comment":"key"}},
            {"name":"code","type":"string","nullable":true,"metadata":{"__CHAR_VARCHAR_TYPE_STRING":"varchar(8)"}},
            {"name":"tags","type":{"type":"map","keyType":"string","valueType":{"type":"array","elementType":"integer"}},"metadata":{}},
            {"name":"point","type":{"type":"struct","fields":[{"name":"x","type":"short"},{"name":"y","type":"decimal(10,2)"}]},"metadata":{}},
            {"name":"day","type":"date","nullable":true,"metadata":{}}]}"""
        val parameters = mapOf(
            "spark.sql.sources.schema.numParts" to "2",
            "spark.sql.sources.schema.part.0" to schema.take(100),
            "spark.sql.sources.schema.part.1" to schema.drop(100),
            "spark.sql.sources.schema.numPartCols" to "1",
            "spark.sql.sources.schema.partCol.0" to "day")
        val uri = metastoreWith(table("spark", placeholder, parameters = parameters), table("plain", listOf(id), parameters = parameters))

        val info = result("hive.table", uri, "database" to "sales", "table" to "spark")
        assertEquals(
            listOf("Id bigint key", "code varchar(8) null", "tags map<string,array<int>> null",
                "point struct<x:smallint,y:decimal(10,2)> null"),
            info.get("columns").map { "${it.get("name").asText()} ${it.get("type").asText()} ${it.get("comment").textValue()}" })
        assertEquals(listOf("day"), info.get("partitionKeys").map { it.get("name").asText() })

        val plain = result("hive.table", uri, "database" to "sales", "table" to "plain")
        assertEquals(listOf("id"), plain.get("columns").map { it.get("name").asText() })
    }

    // The metastore changes all column names to lower case.
    @Test
    fun `shows the names of a Spark table with their letter case`() {
        val schema = """{"type":"struct","fields":[{"name":"Id","type":"long","metadata":{}},{"name":"Day","type":"date","metadata":{}}]}"""
        fun sparkTable(name: String, type: String, provider: String?) = table(name, listOf(FieldSchema("id", type, null)),
            parameters = listOfNotNull("spark.sql.sources.schema" to schema, provider?.let { "spark.sql.sources.provider" to it }).toMap(),
            partitionKeys = listOf(FieldSchema("day", "date", null)))
        val uri = metastoreWith(sparkTable("source", "bigint", "parquet"), sparkTable("serde", "bigint", null),
            sparkTable("changed", "string", null))
        fun names(table: String): List<String> = result("hive.table", uri, "database" to "sales", "table" to table)
            .let { it["columns"] + it["partitionKeys"] }.map { "${it["name"].asText()} ${it["type"].asText()}" }

        assertEquals(listOf("Id bigint", "Day date"), names("source"))
        assertEquals(listOf("Id bigint", "Day date"), names("serde"))
        // Hive changed the column after Spark wrote its schema.
        assertEquals(listOf("id string", "day date"), names("changed"))
    }

    // Spark writes a dummy location when Hive cannot read the table.
    @Test
    fun `gives the path of a Spark data source table as its location`() {
        fun located(name: String, provider: String) =
            table(name, placeholder, parameters = mapOf("spark.sql.sources.provider" to provider)).apply {
                tableType = "EXTERNAL_TABLE"
                sd.location = "hdfs://nn/sales/$name-__PLACEHOLDER__"
                sd.serdeInfo.parameters = mapOf("path" to "s3a://bucket/$name")
            }
        val withoutPath = located("other", "json").apply { sd.serdeInfo.parameters = emptyMap() }
        val uri = metastoreWith(located("events", "json"), located("hive", "hive"), withoutPath)
        val location = { name: String ->
            result("hive.table", uri, "database" to "sales", "table" to name).get("location").asText()
        }
        assertEquals("s3a://bucket/events", location("events"))
        assertEquals("hdfs://nn/sales/hive-__PLACEHOLDER__", location("hive"))
        assertEquals("hdfs://nn/sales/other-__PLACEHOLDER__", location("other"))
    }

    @Test
    fun `gives the newest partition names first and the number of all partitions`() {
        val orders = table("orders", listOf(id), partitionKeys = listOf(day))
        val uri = metastoreWith(orders, partitions = (1..12000).map { "day=%05d".format(it) })
        val read = { limit: Int -> result("hive.partitions", uri, "database" to "sales", "table" to "orders", "limit" to limit) }

        assertEquals("""{"names":["day=12000","day=11999"],"total":12000}""", read(2).toString())
        assertEquals(10000, read(50000).get("names").size())
    }

    @Test
    fun `the order of partition names uses the value of their numbers`() {
        val orders = table("orders", listOf(id), partitionKeys = listOf(day))
        val newestFirst = listOf(
            "day=__HIVE_DEFAULT_PARTITION__",
            "day=1${"0".repeat(40)}",
            "day=${"9".repeat(40)}",
            "day=12000",
            "day=2026-01-10/hour=9",
            "day=2026-01-05/hour=10",
            "day=2026-01-05/hour=9",
            "day=2",
            "day=02",
            "day=1/hour=5",
            "day=1")
        val uri = metastoreWith(orders, partitions = newestFirst.shuffled())
        val partitions = result("hive.partitions", uri, "database" to "sales", "table" to "orders")
        assertEquals(newestFirst, texts(partitions.get("names")))
    }

    @Test
    fun `a filter applies before the limit and to the total`() {
        val orders = table("orders", listOf(id), partitionKeys = listOf(day))
        val uri = metastoreWith(orders, partitions = listOf("country=DE/day=1", "country=DE/day=2", "country=vn/day=3"))
        val read = { filter: String ->
            result("hive.partitions", uri, "database" to "sales", "table" to "orders", "limit" to 1, "filter" to filter).toString()
        }
        assertEquals("""{"names":["country=DE/day=2"],"total":2}""", read(" =de/ "))
        assertEquals("""{"names":["country=vn/day=3"],"total":3}""", read(" "))
        assertEquals("""{"names":[],"total":0}""", read("fr"))
    }

    @Test
    fun `does not ask for the partition names of a table with too many partitions`() {
        val orders = table("orders", listOf(id), partitionKeys = listOf(day))
        val uri = metastore(mapOf(
            "get_table_req" to { _ -> GetTableResult(orders) },
            "get_num_partitions_by_filter" to { _ -> 2_000_000 }))
        val error = failure("hive.partitions", uri, "database" to "sales", "table" to "orders", "limit" to 1)
        assertTrue("2,000,000 partitions" in error.get("message").asText(), error.toString())
        assertTrue("get_partition_names" !in calls, calls.toString())
    }

    @Test
    fun `gives no partitions for a table without partition keys`() {
        val uri = metastoreWith(table("flat", listOf(id)))
        val partitions = result("hive.partitions", uri, "database" to "sales", "table" to "flat")
        assertEquals("""{"names":[],"total":0}""", partitions.toString())
        assertTrue("get_partition_names" !in calls, calls.toString())
    }

    @Test
    fun `reports the error text of the metastore`() {
        val error = failure("hive.table", metastoreWith(), "database" to "sales", "table" to "gone")
        assertEquals("sales.gone table not found", error.get("message").asText())
    }

    @Test
    fun `uses the old get_table call when the server does not have get_table_req`() {
        val orders = table("orders", listOf(id), partitionKeys = listOf(day))
        val uri = metastore(mapOf("get_partition_names" to { _ -> listOf("day=1") })) { OldServerProcessor(it, orders) }
        val info = result("hive.table", uri, "database" to "sales", "table" to "orders")
        assertEquals("orders", info.get("name").asText())
        val partitions = result("hive.partitions", uri, "database" to "sales", "table" to "orders")
        assertEquals(listOf("day=1"), texts(partitions.get("names")))
        val error = failure("hive.table", uri, "database" to "sales", "table" to "gone")
        assertEquals("sales.gone table not found", error.get("message").asText())
    }

    @Test
    fun `continues with the next address when the first does not answer`() {
        val uri = metastore(mapOf("get_all_databases" to { _ -> listOf("default") }))
        assertEquals(listOf("default"), texts(result("hive.databases", "thrift://127.0.0.1:${closedPort()}, $uri")))
    }

    @Test
    fun `an unreachable metastore gives one error that names the address`() {
        val uri = "thrift://127.0.0.1:${closedPort()}"
        val started = System.nanoTime()
        val message = failure("hive.databases", uri).get("message").asText()
        // The JDK gives a longer reason on Linux than on macOS.
        assertTrue(message.startsWith("Cannot connect to the Hive Metastore at $uri (Connection refused"), message)
        assertTrue(System.nanoTime() - started < 5_000_000_000)
    }

    @Test
    fun `a metastore that does not answer fails after timeoutSec`() {
        ServerSocket(0, 5, InetAddress.getLoopbackAddress()).use { silent ->
            val uri = "thrift://127.0.0.1:${silent.localPort}"
            val message = failure("hive.databases", uri, "timeoutSec" to 1).get("message").asText()
            assertEquals("The Hive Metastore at $uri did not answer in 1 s", message)
        }
    }

    @Test
    fun `a connection that the server closes gives the reason without a Java class name`() {
        // With a linger time of zero, the close sends a reset.
        for ((resets, reason) in listOf(true to "Connection reset", false to "Socket is closed by peer")) {
            ServerSocket(0, 5, InetAddress.getLoopbackAddress()).use { server ->
                thread(isDaemon = true) {
                    server.accept().use {
                        if (resets) it.setSoLinger(true, 0) else it.shutdownOutput()
                        it.getInputStream().read()
                    }
                }
                val address = "thrift://127.0.0.1:${server.localPort}"
                assertEquals("The connection to the Hive Metastore at $address failed: $reason. " +
                    "A server that requires Kerberos or TLS is not supported", failure("hive.databases", address).get("message").asText())
            }
        }
    }

    @Test
    fun `a server of a different type gives the advice to check the port`() {
        val tlsAlert = byteArrayOf(0x15, 3, 3, 0, 2, 2, 70)
        for (greeting in listOf("SSH-2.0-OpenSSH_9.0\r\n".toByteArray(), "HTTP/1.1 400 Bad Request\r\n\r\n".toByteArray(), tlsAlert)) {
            ServerSocket(0, 5, InetAddress.getLoopbackAddress()).use { server ->
                thread(isDaemon = true) {
                    server.accept().use {
                        it.getOutputStream().write(greeting)
                        it.getInputStream().readAllBytes()
                    }
                }
                val address = "thrift://127.0.0.1:${server.localPort}"
                assertEquals("The server at $address did not answer as a Hive Metastore. Check the port. " +
                    "A server that requires Kerberos or TLS is not supported", failure("hive.databases", address).get("message").asText())
            }
        }
    }

    @Test
    fun `refuses an invalid address`() {
        for (uri in listOf("", "localhost:9083", "http://localhost:9083", "thrift://localhost", "thrift://localhost:70000", "thrift://a:1,b:2")) {
            val error = failure("hive.databases", uri)
            assertEquals(RpcErrorCodes.INVALID_PARAMS, error.get("code").asInt(), uri)
        }
    }

    @Test
    fun `writes nothing to stdout`() {
        val uri = metastoreWith(table("orders", listOf(id)))
        val original = System.out
        val captured = ByteArrayOutputStream()
        System.setOut(PrintStream(captured, true))
        try {
            result("hive.table", uri, "database" to "sales", "table" to "orders")
            failure("hive.databases", "thrift://127.0.0.1:${closedPort()}")
        } finally {
            System.setOut(original)
        }
        assertEquals("", captured.toString())
    }

    private fun closedPort(): Int = ServerSocket(0, 1, InetAddress.getLoopbackAddress()).use { it.localPort }
}

/** Answers get_table, which the Hive 4 thrift classes do not contain, and refuses get_table_req. */
private class OldServerProcessor(private val delegate: TProcessor, private val table: Table) : TProcessor {
    override fun process(input: TProtocol, output: TProtocol) {
        val message = input.readMessageBegin()
        when (message.name) {
            "get_table_req" -> refuse(message, input, output)
            "get_table" -> answer(message, input, output)
            else -> delegate.process(object : TProtocolDecorator(input) {
                override fun readMessageBegin() = message
            }, output)
        }
    }

    private fun refuse(message: TMessage, input: TProtocol, output: TProtocol) {
        TProtocolUtil.skip(input, TType.STRUCT)
        output.writeMessageBegin(TMessage(message.name, TMessageType.EXCEPTION, message.seqid))
        TApplicationException(TApplicationException.UNKNOWN_METHOD, "Invalid method name: '${message.name}'").write(output)
        output.transport.flush()
    }

    private fun answer(message: TMessage, input: TProtocol, output: TProtocol) {
        input.readFieldBegin()
        val database = input.readString()
        input.readFieldBegin()
        val name = input.readString()
        input.readFieldBegin()
        output.writeMessageBegin(TMessage(message.name, TMessageType.REPLY, message.seqid))
        output.writeStructBegin(TStruct("get_table_result"))
        if (name == table.tableName) {
            output.writeFieldBegin(TField("success", TType.STRUCT, 0))
            table.write(output)
        } else {
            output.writeFieldBegin(TField("o2", TType.STRUCT, 2))
            NoSuchObjectException("$database.$name table not found").write(output)
        }
        output.writeFieldStop()
        output.transport.flush()
    }
}
