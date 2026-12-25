package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.core.JsonProcessingException
import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.Dispatcher
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.RpcHandler
import dev.centraldata.sidecar.requireText
import org.apache.hadoop.hive.metastore.api.ClientCapabilities
import org.apache.hadoop.hive.metastore.api.ClientCapability
import org.apache.hadoop.hive.metastore.api.FieldSchema
import org.apache.hadoop.hive.metastore.api.GetTableRequest
import org.apache.hadoop.hive.metastore.api.MetaException
import org.apache.hadoop.hive.metastore.api.NoSuchObjectException
import org.apache.hadoop.hive.metastore.api.Table
import org.apache.hadoop.hive.metastore.api.ThriftHiveMetastore
import org.apache.thrift.TApplicationException
import org.apache.thrift.TConfiguration
import org.apache.thrift.TException
import org.apache.thrift.protocol.TBinaryProtocol
import org.apache.thrift.protocol.TField
import org.apache.thrift.protocol.TMessage
import org.apache.thrift.protocol.TMessageType
import org.apache.thrift.protocol.TProtocol
import org.apache.thrift.protocol.TProtocolException
import org.apache.thrift.protocol.TProtocolUtil
import org.apache.thrift.protocol.TStruct
import org.apache.thrift.protocol.TType
import org.apache.thrift.transport.TSocket
import org.apache.thrift.transport.TTransportException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.util.Locale

private const val MAX_PARTITIONS = 10_000
private const val NO_LIMIT: Short = -1
private const val NO_FILTER = ""
// The names of more partitions can fill the memory, and that stops the sidecar.
private const val MAX_LISTED_PARTITIONS = 500_000
private const val MAX_TIMEOUT_SECONDS = 24 * 60 * 60L
private const val MILLIS_PER_SECOND = 1000L
private const val MIN_CONNECT_TIMEOUT_MS = 1000
private const val ASCENDING = 1

internal fun registerHive(dispatcher: Dispatcher, mapper: ObjectMapper) {
    fun register(method: String, read: (HiveMetastore, JsonNode?) -> Any) =
        dispatcher.register(method, RpcHandler { params -> mapper.valueToTree(withMetastore(params) { read(it, params) }) })

    register("hive.databases") { metastore, _ -> metastore.databases() }
    register("hive.tables") { metastore, params -> metastore.tables(params.requireText("database")) }
    register("hive.table") { metastore, params ->
        describeTable(metastore.table(params.requireText("database"), params.requireText("table")), mapper)
    }
    register("hive.partitions") { metastore, params ->
        readPartitions(metastore, params.requireText("database"), params.requireText("table"), params)
    }
}

data class HivePartitions(val names: List<String>, val total: Int)

data class HiveColumn(val name: String, val type: String?, val comment: String?)

data class HiveParameter(val name: String, val value: String?)

data class HiveTableInfo(
    val name: String,
    val database: String,
    val type: String?,
    val owner: String?,
    val createdAt: Long?,
    val location: String?,
    val format: String?,
    val inputFormat: String?,
    val outputFormat: String?,
    val serde: String?,
    val serdeParameters: List<HiveParameter>,
    val columns: List<HiveColumn>,
    val partitionKeys: List<HiveColumn>,
    val bucketColumns: List<String>,
    val bucketCount: Int?,
    val sortColumns: List<String>,
    val parameters: List<HiveParameter>,
    val viewText: String?
)

private fun partitionLimit(params: JsonNode?): Int =
    params?.get("limit")?.takeIf { it.isNumber }?.asInt()?.coerceIn(1, MAX_PARTITIONS) ?: MAX_PARTITIONS

private fun readPartitions(metastore: HiveMetastore, database: String, table: String, params: JsonNode?): HivePartitions {
    if (metastore.table(database, table).partitionKeys.isNullOrEmpty()) return HivePartitions(emptyList(), 0)
    metastore.partitionCount(database, table)?.let(::checkPartitionCount)
    // A limit in the request gives the oldest names, for example the first days. The newest names are more useful.
    val names = metastore.partitionNames(database, table)
    return newestPartitions(names, params)
}

internal fun checkPartitionCount(count: Int) = check(count <= MAX_LISTED_PARTITIONS) {
    "This table has ${"%,d".format(Locale.ROOT, count)} partitions or more. " +
        "The app can list the partitions of a table with a maximum of ${"%,d".format(Locale.ROOT, MAX_LISTED_PARTITIONS)}."
}

internal fun newestPartitions(names: List<String>, params: JsonNode?): HivePartitions {
    val filter = params.optionalText("filter")?.trim().orEmpty()
    val matches = names.filter { it.contains(filter, ignoreCase = true) }
    return HivePartitions(matches.sortedWith(PartitionNameOrder.reversed()).take(partitionLimit(params)), matches.size)
}

// ---------- connection ----------

private data class MetastoreAddress(val host: String, val port: Int) {
    override fun toString() = "thrift://$host:$port"
}

// java.net.URI gives no host for a name with an underscore, and Docker networks use such names.
private val METASTORE_URI = Regex("""thrift://(\[[0-9a-fA-F:.]+]|[^\s:/@\[\]]+):(\d{1,5})/?""", RegexOption.IGNORE_CASE)
private val PORTS = 1..65535

private fun parseAddresses(uri: String): List<MetastoreAddress> =
    uri.split(',').map { it.trim() }.filter { it.isNotEmpty() }.map(::parseAddress)
        .ifEmpty { throw InvalidParamsException("The metastore URI is empty. Use thrift://host:port") }

private fun parseAddress(uri: String): MetastoreAddress {
    val (host, port) = METASTORE_URI.matchEntire(uri)?.destructured ?: throw invalidUri(uri)
    if (port.toInt() !in PORTS) throw invalidUri(uri)
    return MetastoreAddress(host, port.toInt())
}

private fun invalidUri(uri: String) = InvalidParamsException("Invalid metastore URI: $uri. Use thrift://host:port")

private fun <T> withMetastore(params: JsonNode?, read: (HiveMetastore) -> T): T {
    val addresses = parseAddresses(params.requireText("uri"))
    val timeoutSec = HttpGetHandler.timeoutSec(params).coerceAtMost(MAX_TIMEOUT_SECONDS)
    val (address, socket) = connect(addresses, (timeoutSec * MILLIS_PER_SECOND).toInt())
    return socket.use {
        try {
            val metastore = HiveMetastore(TBinaryProtocol(socket))
            metastore.sendUser()
            read(metastore)
        } catch (e: TTransportException) {
            throw RuntimeException(transportFailure(e, address, timeoutSec), e)
        } catch (e: TProtocolException) {
            throw RuntimeException("The server at $address did not answer as a Hive Metastore: ${e.message}", e)
        }
    }
}

// One attempt for each address. All attempts together stay in the timeout.
private fun connect(addresses: List<MetastoreAddress>, timeoutMs: Int): Pair<MetastoreAddress, TSocket> {
    val connectTimeoutMs = (timeoutMs / addresses.size).coerceAtLeast(MIN_CONNECT_TIMEOUT_MS)
    val failures = addresses.map { address ->
        val socket = TSocket(TConfiguration(), address.host, address.port, timeoutMs, connectTimeoutMs)
        try {
            socket.open()
            return address to socket
        } catch (e: TTransportException) {
            socket.close()
            "$address (${connectFailure(e, connectTimeoutMs)})"
        }
    }
    throw RuntimeException("Cannot connect to the Hive Metastore at ${failures.joinToString(", ")}")
}

private fun connectFailure(e: TTransportException, timeoutMs: Int): String = when (val cause = e.cause) {
    is UnknownHostException -> "unknown host"
    is SocketTimeoutException -> "no connection after ${timeoutMs / MILLIS_PER_SECOND} s"
    else -> cause?.message ?: e.message ?: "connection failed"
}

private fun transportFailure(e: TTransportException, address: MetastoreAddress, timeoutSec: Long): String {
    if (e.type == TTransportException.TIMED_OUT || e.cause is SocketTimeoutException) {
        return "The Hive Metastore at $address did not answer in $timeoutSec s"
    }
    val reason = (e.cause ?: e).message?.trimEnd('.') ?: "connection closed"
    return "The connection to the Hive Metastore at $address failed: $reason. " +
        "A server that requires Kerberos or TLS is not supported"
}

/**
 * Reads the metastore with the generated thrift client.
 * HiveMetaStoreClient puts a catalog prefix in the database names, and servers before Hive 3 do not know the prefix.
 */
private class HiveMetastore(private val protocol: TProtocol) {
    private val client = ThriftHiveMetastore.Client(protocol)

    fun sendUser() {
        val user = System.getenv("HADOOP_USER_NAME") ?: System.getProperty("user.name")
        try {
            client.set_ugi(user, emptyList())
        } catch (_: TApplicationException) {
            // The user name is optional. The Hive client also continues after this error.
        } catch (_: MetaException) {
        }
    }

    fun databases(): List<String> = client.get_all_databases().sorted()

    fun tables(database: String): List<String> = client.get_all_tables(database).sorted()

    /** Gives null for an old server that cannot count. */
    fun partitionCount(database: String, table: String): Int? = try {
        client.get_num_partitions_by_filter(database, table, NO_FILTER)
    } catch (_: TApplicationException) {
        null
    } catch (_: MetaException) {
        null
    }

    fun partitionNames(database: String, table: String): List<String> =
        client.get_partition_names(database, table, NO_LIMIT)

    fun table(database: String, table: String): Table {
        val request = GetTableRequest(database, table)
        request.capabilities = ClientCapabilities(listOf(ClientCapability.INSERT_ONLY_TABLES))
        return try {
            client.get_table_req(request).table
        } catch (e: TApplicationException) {
            if (e.type != TApplicationException.UNKNOWN_METHOD) throw e
            oldGetTable(database, table)
        }
    }

    // Servers before Hive 2.3 have only get_table, and the Hive 4 client does not contain this call.
    private fun oldGetTable(database: String, table: String): Table {
        protocol.writeMessageBegin(TMessage("get_table", TMessageType.CALL, 0))
        protocol.writeStructBegin(TStruct("get_table_args"))
        writeText("dbname", 1, database)
        writeText("tbl_name", 2, table)
        protocol.writeFieldStop()
        protocol.writeStructEnd()
        protocol.writeMessageEnd()
        protocol.transport.flush()
        return readOldTable()
    }

    private fun writeText(name: String, id: Short, value: String) {
        protocol.writeFieldBegin(TField(name, TType.STRING, id))
        protocol.writeString(value)
        protocol.writeFieldEnd()
    }

    // Reads the full reply, because the next call uses the same connection.
    private fun readOldTable(): Table {
        if (protocol.readMessageBegin().type == TMessageType.EXCEPTION) throw TApplicationException.readFrom(protocol)
        var table: Table? = null
        var failure: TException? = null
        protocol.readStructBegin()
        while (true) {
            val field = protocol.readFieldBegin()
            if (field.type == TType.STOP) break
            when (field.id.toInt()) {
                0 -> table = Table().also { it.read(protocol) }
                1 -> failure = MetaException().also { it.read(protocol) }
                2 -> failure = NoSuchObjectException().also { it.read(protocol) }
                else -> TProtocolUtil.skip(protocol, field.type)
            }
            protocol.readFieldEnd()
        }
        protocol.readStructEnd()
        protocol.readMessageEnd()
        return table ?: throw failure
            ?: TApplicationException(TApplicationException.MISSING_RESULT, "The metastore gave no table")
    }
}

// ---------- table description ----------

private const val SPARK_PROVIDER = "spark.sql.sources.provider"
private const val SPARK_PATH = "path"
private const val SPARK_SCHEMA = "spark.sql.sources.schema"
private const val HIVE_PROVIDER = "hive"
private const val VIRTUAL_VIEW = "VIRTUAL_VIEW"

internal fun describeTable(table: Table, mapper: ObjectMapper): HiveTableInfo {
    val storage = table.sd
    val parameters = table.parameters.orEmpty()
    val view = trinoView(table, mapper)
    val (columns, partitionKeys) = readColumns(table, view, mapper)
    return HiveTableInfo(
        name = table.tableName,
        database = table.dbName,
        type = table.tableType,
        owner = table.owner,
        createdAt = table.createTime.takeIf { it > 0 }?.let { it * MILLIS_PER_SECOND },
        location = sparkPath(table) ?: storage?.location?.ifBlank { null },
        format = formatName(table),
        inputFormat = storage?.inputFormat,
        outputFormat = storage?.outputFormat,
        serde = storage?.serdeInfo?.serializationLib,
        serdeParameters = sortedParameters(storage?.serdeInfo?.parameters),
        columns = columns,
        partitionKeys = partitionKeys,
        bucketColumns = storage?.bucketCols.orEmpty(),
        bucketCount = storage?.numBuckets?.takeIf { it > 0 },
        sortColumns = storage?.sortCols.orEmpty().map { "${it.col} ${if (it.order == ASCENDING) "ASC" else "DESC"}" },
        parameters = sortedParameters(parameters),
        viewText = view?.sql ?: table.viewOriginalText?.ifBlank { null } ?: table.viewExpandedText?.ifBlank { null }
    )
}

private fun sparkProvider(table: Table): String? =
    table.parameters.orEmpty()[SPARK_PROVIDER]?.lowercase()?.takeIf { it != HIVE_PROVIDER }

// The location of a Spark data source table can be a placeholder. Spark keeps the real one in this parameter.
private fun sparkPath(table: Table): String? {
    if (sparkProvider(table) == null) return null
    return table.sd?.serdeInfo?.parameters.orEmpty()[SPARK_PATH]?.ifBlank { null }
}

private fun sortedParameters(parameters: Map<String, String?>?): List<HiveParameter> =
    parameters.orEmpty().toSortedMap().map { (name, value) -> HiveParameter(name, value) }

private val PROVIDER_FORMATS = mapOf(
    "parquet" to "Parquet", "orc" to "ORC", "avro" to "Avro", "csv" to "CSV", "json" to "JSON", "text" to "Text",
    "delta" to "Delta", "iceberg" to "Iceberg", "hudi" to "Hudi")

private val STORAGE_HANDLER_FORMATS = mapOf(
    "org.apache.iceberg.mr.hive.HiveIcebergStorageHandler" to "Iceberg",
    "io.delta.hive.DeltaStorageHandler" to "Delta",
    "org.apache.hadoop.hive.hbase.HBaseStorageHandler" to "HBase",
    "org.apache.hadoop.hive.kafka.KafkaStorageHandler" to "Kafka",
    "org.apache.hive.storage.jdbc.JdbcStorageHandler" to "JDBC")

private val INPUT_FORMATS = mapOf(
    "org.apache.hadoop.hive.ql.io.parquet.MapredParquetInputFormat" to "Parquet",
    "parquet.hive.DeprecatedParquetInputFormat" to "Parquet",
    "org.apache.hadoop.hive.ql.io.orc.OrcInputFormat" to "ORC",
    "org.apache.hadoop.hive.ql.io.avro.AvroContainerInputFormat" to "Avro",
    "org.apache.hadoop.hive.ql.io.RCFileInputFormat" to "RCFile",
    "org.apache.hadoop.mapred.SequenceFileInputFormat" to "SequenceFile",
    "org.apache.hudi.hadoop.HoodieParquetInputFormat" to "Hudi",
    "org.apache.hudi.hadoop.realtime.HoodieParquetRealtimeInputFormat" to "Hudi")

private const val TEXT_INPUT_FORMAT = "org.apache.hadoop.mapred.TextInputFormat"
private val TEXT_SERDE_FORMATS = mapOf(
    "org.apache.hadoop.hive.serde2.lazy.LazySimpleSerDe" to "Text",
    "org.apache.hadoop.hive.serde2.OpenCSVSerde" to "CSV",
    "org.apache.hadoop.hive.serde2.JsonSerDe" to "JSON",
    "org.apache.hive.hcatalog.data.JsonSerDe" to "JSON",
    "org.openx.data.jsonserde.JsonSerDe" to "JSON")

private fun formatName(table: Table): String? {
    if (table.tableType == VIRTUAL_VIEW) return null
    val parameters = table.parameters.orEmpty()
    if (parameters["table_type"].equals("iceberg", ignoreCase = true)) return "Iceberg"
    parameters["storage_handler"]?.let { return STORAGE_HANDLER_FORMATS[it] }
    // The storage descriptor of a Spark data source table can be a placeholder. Only the provider is certain.
    sparkProvider(table)?.let { return PROVIDER_FORMATS[it] }
    val inputFormat = table.sd?.inputFormat
    if (inputFormat == TEXT_INPUT_FORMAT) return TEXT_SERDE_FORMATS[table.sd.serdeInfo?.serializationLib]
    return INPUT_FORMATS[inputFormat]
}

private data class TableColumns(val columns: List<HiveColumn>, val partitionKeys: List<HiveColumn>)

private fun readColumns(table: Table, view: TrinoView?, mapper: ObjectMapper): TableColumns {
    val columns = table.sd?.cols.orEmpty()
    val stored = TableColumns(columns.map(::toColumn), table.partitionKeys.orEmpty().map(::toColumn))
    if (view != null && view.columns.isNotEmpty() && isViewPlaceholder(columns)) return TableColumns(view.columns, emptyList())
    if (!isPlaceholder(columns)) return stored
    val schema = sparkSchema(table.parameters.orEmpty(), mapper) ?: return stored
    val keyNames = (stored.partitionKeys.map { it.name } + sparkPartitionColumns(table.parameters)).map { it.lowercase() }
    val (keys, others) = schema.partition { it.name.lowercase() in keyNames }
    return TableColumns(others, stored.partitionKeys.ifEmpty { keys })
}

private fun toColumn(field: FieldSchema) = HiveColumn(field.name, field.type, field.comment?.ifBlank { null })

// Spark stores the column "col array<string>" when Hive cannot read the table.
private fun isPlaceholder(columns: List<FieldSchema>): Boolean =
    columns.isEmpty() || columns.singleOrNull()?.let { it.name == "col" && it.type == "array<string>" } == true

// Trino stores this column for each view. Athena stores the real columns.
private fun isViewPlaceholder(columns: List<FieldSchema>): Boolean =
    columns.isEmpty() || columns.singleOrNull()?.let { it.name == "dummy" && it.type == "string" } == true

// Spark splits a long schema into parts, because the metastore limits the length of a parameter.
private fun sparkSchema(parameters: Map<String, String>, mapper: ObjectMapper): List<HiveColumn>? {
    val json = parameters[SPARK_SCHEMA] ?: joinParts(parameters) ?: return null
    val fields = try {
        mapper.readTree(json)?.get("fields")
    } catch (_: JsonProcessingException) {
        null
    }
    return fields?.map(::sparkColumn)?.ifEmpty { null }
}

private fun joinParts(parameters: Map<String, String>): String? {
    val count = parameters["$SPARK_SCHEMA.numParts"]?.toIntOrNull() ?: return null
    val parts = (0 until count).map { parameters["$SPARK_SCHEMA.part.$it"] ?: return null }
    return parts.joinToString("")
}

private fun sparkPartitionColumns(parameters: Map<String, String>): List<String> {
    val count = parameters["$SPARK_SCHEMA.numPartCols"]?.toIntOrNull() ?: return emptyList()
    return (0 until count).mapNotNull { parameters["$SPARK_SCHEMA.partCol.$it"] }
}

private fun sparkColumn(field: JsonNode): HiveColumn {
    val metadata = field.path("metadata")
    // Spark writes "string" as the type of a char or varchar column and keeps the declared type in the metadata.
    val type = metadata.path("__CHAR_VARCHAR_TYPE_STRING").textValue() ?: sparkType(field.path("type"))
    return HiveColumn(field.path("name").asText(), type, metadata.path("comment").textValue()?.ifBlank { null })
}

private val SPARK_TYPE_NAMES = mapOf("byte" to "tinyint", "short" to "smallint", "integer" to "int", "long" to "bigint")

private fun sparkType(type: JsonNode): String {
    if (type.isTextual) return SPARK_TYPE_NAMES[type.asText()] ?: type.asText()
    return when (val name = type.path("type").asText()) {
        "array" -> "array<${sparkType(type.path("elementType"))}>"
        "map" -> "map<${sparkType(type.path("keyType"))},${sparkType(type.path("valueType"))}>"
        "struct" -> type.path("fields").joinToString(",", "struct<", ">") {
            "${it.path("name").asText()}:${sparkType(it.path("type"))}"
        }
        "udt" -> sparkType(type.path("sqlType"))
        else -> name
    }
}
