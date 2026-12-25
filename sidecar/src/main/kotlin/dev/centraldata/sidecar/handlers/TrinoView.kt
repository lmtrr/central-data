package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.core.JsonProcessingException
import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import org.apache.hadoop.hive.metastore.api.Table
import java.util.Base64

private val ENCODED_VIEW = Regex("""/\* Presto (?:Materialized )?View: ([A-Za-z0-9+/=]+) \*/""")

/** A view of Trino, Presto or Athena. The catalog keeps it as Base64 JSON in a comment. */
internal class TrinoView(val sql: String, val columns: List<HiveColumn>)

/** Returns null for a view of a different engine and for a text that the app cannot decode. */
internal fun trinoView(table: Table, mapper: ObjectMapper): TrinoView? {
    val encoded = table.viewOriginalText?.trim()?.let(ENCODED_VIEW::matchEntire)?.groupValues?.get(1) ?: return null
    val view = try {
        mapper.readTree(Base64.getDecoder().decode(encoded))
    } catch (_: JsonProcessingException) {
        null
    } catch (_: IllegalArgumentException) {
        null
    }
    val sql = view?.path("originalSql")?.textValue() ?: return null
    return TrinoView(sql, view.path("columns").mapNotNull(::viewColumn))
}

private fun viewColumn(column: JsonNode): HiveColumn? {
    val name = column.path("name").textValue() ?: return null
    return HiveColumn(name, column.path("type").textValue(), column.path("comment").textValue()?.ifBlank { null })
}
