package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.core.JsonProcessingException
import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.Dispatcher
import dev.centraldata.sidecar.RpcHandler
import dev.centraldata.sidecar.requireText
import org.apache.hadoop.hive.metastore.api.FieldSchema
import org.apache.hadoop.hive.metastore.api.Order
import org.apache.hadoop.hive.metastore.api.SerDeInfo
import software.amazon.awssdk.services.glue.GlueClient
import software.amazon.awssdk.services.glue.model.Column
import software.amazon.awssdk.services.glue.model.StorageDescriptor
import software.amazon.awssdk.services.glue.model.Table
import java.time.Duration
import java.util.Base64
import org.apache.hadoop.hive.metastore.api.StorageDescriptor as HiveStorage
import org.apache.hadoop.hive.metastore.api.Table as HiveTable

private const val PARTITION_PAGE = 1000
private val ALL_PARTITIONS_LIMIT = Duration.ofMinutes(2)

/** The results have the same form as the results of the `hive` methods. */
internal fun registerGlue(dispatcher: Dispatcher, mapper: ObjectMapper) {
    fun register(method: String, read: (GlueClient, JsonNode) -> Any) = dispatcher.register(method, RpcHandler { params ->
        requireNotNull(params) { "params are required" }
        mapper.valueToTree(withGlue(params) { read(it, params) })
    })

    register("glue.databases") { glue, _ ->
        glue.getDatabasesPaginator {}.flatMap { it.databaseList() }.map { it.name() }.sorted()
    }
    register("glue.tables") { glue, params ->
        val database = params.requireText("database")
        glue.getTablesPaginator { it.databaseName(database) }.flatMap { it.tableList() }.map { it.name() }.sorted()
    }
    register("glue.table") { glue, params -> describeTable(asHiveTable(table(glue, params), mapper), mapper) }
    register("glue.partitions") { glue, params -> partitions(glue, params) }
}

private fun <T> withGlue(params: JsonNode, action: (GlueClient) -> T): T {
    val limit = Duration.ofSeconds(HttpGetHandler.timeoutSec(params))
    return withAws(params, "Glue", limit) { aws ->
        val builder = GlueClient.builder().region(aws.region).credentialsProvider(aws.credentials)
            .overrideConfiguration { it.apiCallTimeout(limit).addExecutionInterceptor(WebPageCheck(aws.address)) }
        aws.endpoint?.let { builder.endpointOverride(it) }
        aws.httpClient()?.let { builder.httpClientBuilder(it) }
        builder.build().use(action)
    }
}

private fun table(glue: GlueClient, params: JsonNode): Table {
    val database = params.requireText("database")
    val name = params.requireText("table")
    return glue.getTable { it.databaseName(database).name(name) }.table() ?: throw UnreadableAnswerException()
}

private fun partitions(glue: GlueClient, params: JsonNode): HivePartitions {
    val table = table(glue, params)
    val keys = table.partitionKeys().map { it.name() }
    if (keys.isEmpty()) return HivePartitions(emptyList(), 0)
    val end = System.nanoTime() + ALL_PARTITIONS_LIMIT.toNanos()
    val pages = glue.getPartitionsPaginator {
        it.databaseName(table.databaseName()).tableName(table.name()).excludeColumnSchema(true).maxResults(PARTITION_PAGE)
    }
    val names = mutableListOf<String>()
    for (page in pages) {
        page.partitions().mapTo(names) { partition -> keys.zip(partition.values()).joinToString("/") { (k, v) -> "$k=$v" } }
        checkPartitionCount(names.size)
        // Glue gives no order, so a part of the partitions cannot show the newest ones.
        check(System.nanoTime() < end) {
            "Glue did not send all partitions in ${ALL_PARTITIONS_LIMIT.toMinutes()} minutes. It sent ${names.size} partitions."
        }
    }
    return newestPartitions(names, params)
}

private fun asHiveTable(table: Table, mapper: ObjectMapper) = HiveTable().apply {
    tableName = table.name()
    dbName = table.databaseName()
    tableType = table.tableType()
    owner = table.owner()
    createTime = table.createTime()?.epochSecond?.toInt() ?: 0
    parameters = table.parameters()
    partitionKeys = table.partitionKeys().map(::asHiveColumn)
    sd = table.storageDescriptor()?.let(::asHiveStorage)
    viewOriginalText = table.viewOriginalText()?.let { athenaViewSql(it, mapper) ?: it }
    viewExpandedText = table.viewExpandedText()
}

private fun asHiveStorage(storage: StorageDescriptor) = HiveStorage().apply {
    cols = storage.columns().map(::asHiveColumn)
    location = storage.location()
    inputFormat = storage.inputFormat()
    outputFormat = storage.outputFormat()
    serdeInfo = storage.serdeInfo()?.let { SerDeInfo(it.name(), it.serializationLibrary(), it.parameters()) }
    bucketCols = storage.bucketColumns()
    numBuckets = storage.numberOfBuckets() ?: 0
    sortCols = storage.sortColumns().map { Order(it.column(), it.sortOrder()) }
}

private fun asHiveColumn(column: Column) = FieldSchema(column.name(), column.type(), column.comment())

private val ATHENA_VIEW = Regex("""/\* Presto View: ([A-Za-z0-9+/=]+) \*/""")

// Athena stores a view as Base64 JSON in a comment.
private fun athenaViewSql(text: String, mapper: ObjectMapper): String? {
    val encoded = ATHENA_VIEW.matchEntire(text.trim())?.groupValues?.get(1) ?: return null
    return try {
        mapper.readTree(Base64.getDecoder().decode(encoded))?.path("originalSql")?.textValue()
    } catch (_: JsonProcessingException) {
        null
    } catch (_: IllegalArgumentException) {
        null
    }
}
