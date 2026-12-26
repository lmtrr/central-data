package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.Dispatcher
import dev.centraldata.sidecar.RpcHandler
import dev.centraldata.sidecar.optionalName
import dev.centraldata.sidecar.requireText
import java.util.Locale

private const val MAX_PARTITIONS = 10_000
// The names of more partitions can fill the memory, and that stops the sidecar.
private const val MAX_LISTED_PARTITIONS = 500_000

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
    val filter = params.optionalName("filter").orEmpty()
    val matches = names.filter { it.contains(filter, ignoreCase = true) }
    return HivePartitions(matches.sortedWith(PartitionNameOrder.reversed()).take(partitionLimit(params)), matches.size)
}
