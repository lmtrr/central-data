package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.core.JsonProcessingException
import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import org.apache.hadoop.hive.metastore.api.FieldSchema
import org.apache.hadoop.hive.metastore.api.Table

private const val ASCENDING = 1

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
    val skewedColumns: List<String>,
    val parameters: List<HiveParameter>,
    val viewText: String?
)

private const val SPARK_PROVIDER = "spark.sql.sources.provider"
private const val SPARK_PATH = "path"
private const val SPARK_SCHEMA = "spark.sql.sources.schema"
private const val HIVE_PROVIDER = "hive"
private const val QUOTE = '`'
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
        createdAt = table.createTime.takeIf { it > 0 }?.let { it * HIVE_MILLIS_PER_SECOND },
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
        skewedColumns = storage?.skewedInfo?.skewedColNames.orEmpty(),
        parameters = sortedParameters(parameters),
        viewText = view?.sql ?: viewSql(table)
    )
}

/** Hive removes the backquotes from the original text, and then a name such as `odd name` is not correct. */
private fun viewSql(table: Table): String? {
    val original = table.viewOriginalText?.ifBlank { null }
    val expanded = table.viewExpandedText?.ifBlank { null } ?: return original
    return if (original == null || (QUOTE in expanded && QUOTE !in original)) expanded else original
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
    val schema = sparkSchema(table.parameters.orEmpty(), mapper) ?: return stored
    val isCurrent = isPlaceholder(columns) || sparkProvider(table) != null || isSame(schema, stored)
    return if (isCurrent) sparkColumns(schema, stored, table.parameters) else stored
}

/** Hive can change a table after Spark wrote its schema. The metastore does not keep the letter case. */
private fun isSame(schema: List<HiveColumn>, stored: TableColumns): Boolean {
    fun definitions(columns: List<HiveColumn>) = columns.map { it.name.lowercase() to it.type?.lowercase() }
    return definitions(schema) == definitions(stored.columns + stored.partitionKeys)
}

private fun sparkColumns(schema: List<HiveColumn>, stored: TableColumns, parameters: Map<String, String>): TableColumns {
    val storedKeys = stored.partitionKeys.map { it.name.lowercase() }
    val keyNames = storedKeys + sparkPartitionColumns(parameters).map { it.lowercase() }
    val (keys, others) = schema.partition { it.name.lowercase() in keyNames }
    val keyByName = keys.associateBy { it.name.lowercase() }
    return TableColumns(others, stored.partitionKeys.map { keyByName[it.name.lowercase()] ?: it }.ifEmpty { keys })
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
