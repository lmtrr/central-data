package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.Dispatcher
import dev.centraldata.sidecar.RpcHandler
import dev.centraldata.sidecar.requireText
import org.apache.hadoop.hive.metastore.api.FieldSchema
import org.apache.hadoop.hive.metastore.api.Order
import org.apache.hadoop.hive.metastore.api.SerDeInfo
import org.apache.hadoop.hive.metastore.api.SkewedInfo
import software.amazon.awssdk.services.glue.GlueClient
import software.amazon.awssdk.services.glue.model.Column
import software.amazon.awssdk.services.glue.model.StorageDescriptor
import software.amazon.awssdk.services.glue.model.Table
import java.time.Duration
import org.apache.hadoop.hive.metastore.api.StorageDescriptor as HiveStorage
import org.apache.hadoop.hive.metastore.api.Table as HiveTable

private const val PARTITION_PAGE = 1000
private val ALL_PARTITIONS_LIMIT = Duration.ofMinutes(2)
private const val ENCODED_CHARACTERS = "\"#%'*/:=?\\\u007F{[]^"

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
    register("glue.table") { glue, params -> describeTable(asHiveTable(table(glue, params)), mapper) }
    register("glue.partitions") { glue, params -> partitions(glue, params) }
}

private fun <T> withGlue(params: JsonNode, action: (GlueClient) -> T): T {
    val limit = Duration.ofSeconds(timeoutSec(params))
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
    val keys = table(glue, params).partitionKeys().map { it.name() }
    if (keys.isEmpty()) return HivePartitions(emptyList(), 0)
    val end = System.nanoTime() + ALL_PARTITIONS_LIMIT.toNanos()
    val pages = glue.getPartitionsPaginator {
        // For a link of Lake Formation, the table has the names of its target, which can be in the catalog of a different account.
        it.databaseName(params.requireText("database")).tableName(params.requireText("table"))
            .excludeColumnSchema(true).maxResults(PARTITION_PAGE)
    }
    val names = mutableListOf<String>()
    for (page in pages) {
        page.partitions().mapTo(names) { partitionName(keys, it.values()) }
        checkPartitionCount(names.size)
        // Glue gives no order, so a part of the partitions cannot show the newest ones.
        check(System.nanoTime() < end) {
            "Glue did not send all partitions in ${ALL_PARTITIONS_LIMIT.toMinutes()} minutes. It sent ${names.size} partitions."
        }
    }
    return newestPartitions(names, params)
}

private fun partitionName(keys: List<String>, values: List<String>): String =
    keys.zip(values).joinToString("/") { (key, value) -> "$key=${encodedLikeHive(value)}" }

/** The metastore of Hive encodes the values. Without this, a value with a slash looks like two values. */
private fun encodedLikeHive(value: String): String = value.map {
    if (it < ' ' || it in ENCODED_CHARACTERS) "%%%02X".format(it.code) else it.toString()
}.joinToString("")

private fun asHiveTable(table: Table) = HiveTable().apply {
    tableName = table.name()
    dbName = table.databaseName()
    tableType = table.tableType()
    owner = table.owner()
    createTime = table.createTime()?.epochSecond?.toInt() ?: 0
    parameters = table.parameters()
    partitionKeys = table.partitionKeys().map(::asHiveColumn)
    sd = table.storageDescriptor()?.let(::asHiveStorage)
    viewOriginalText = table.viewOriginalText()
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
    skewedInfo = SkewedInfo().apply { skewedColNames = storage.skewedInfo()?.skewedColumnNames().orEmpty() }
}

private fun asHiveColumn(column: Column) = FieldSchema(column.name(), column.type(), column.comment())
