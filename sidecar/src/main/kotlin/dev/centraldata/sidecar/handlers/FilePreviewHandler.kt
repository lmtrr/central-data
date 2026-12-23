package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.node.ArrayNode
import com.fasterxml.jackson.databind.node.ObjectNode
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.RpcHandler
import dev.centraldata.sidecar.requireText
import java.io.File

private val TEXT_FORMATS = mapOf(
    "csv" to CsvPreview,
    "tsv" to TsvPreview,
    "json" to JsonLinesPreview,
    "jsonl" to JsonLinesPreview,
    "ndjson" to JsonLinesPreview,
)

internal fun previewFormat(name: String): PreviewFormat {
    val textExtension = name.lowercase().removeSuffix(GZIP_SUFFIX).substringAfterLast('.', "")
    TEXT_FORMATS[textExtension]?.let { return it }
    val extension = name.substringAfterLast('.', "")
    return when (extension.lowercase()) {
        "parquet" -> ParquetPreview
        "avro" -> AvroPreview
        "orc" -> OrcPreview
        else -> throw InvalidParamsException("Unsupported file extension: $extension")
    }
}

class FilePreviewHandler(private val mapper: ObjectMapper) : RpcHandler {
    override fun handle(params: JsonNode?): JsonNode {
        val path = params.requireText("path")
        val limit = params?.get("limit")?.takeIf { it.isInt }?.asInt() ?: DEFAULT_LIMIT
        val offset = params?.get("offset")?.asInt(-1) ?: 0
        if (offset < 0) throw InvalidParamsException("Invalid row offset")
        val file = File(path)
        if (!file.isFile) throw InvalidParamsException("File not found: $path")
        val format = previewFormat(file.name)
        if (params?.has("offset") != true) return format.preview(file, limit, mapper)
        if (limit < 1 || limit == Int.MAX_VALUE) throw InvalidParamsException("Invalid page size")
        val result = format.preview(file, limit + 1, mapper, offset) as ObjectNode
        val rows = result["rows"] as ArrayNode
        // The rows can also stop before the limit. The note tells it.
        result.put("hasMore", rows.size() > limit || result.has("note"))
        if (rows.size() > limit) rows.remove(limit)
        return result
    }

    companion object {
        const val DEFAULT_LIMIT = 100
    }
}
