package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.RpcHandler
import dev.centraldata.sidecar.requireText
import java.io.File

internal fun previewFormat(extension: String): PreviewFormat = when (extension.lowercase()) {
    "parquet" -> ParquetPreview
    "avro" -> AvroPreview
    "orc" -> OrcPreview
    "csv" -> CsvPreview
    else -> throw InvalidParamsException("Unsupported file extension: $extension")
}

class FilePreviewHandler(private val mapper: ObjectMapper) : RpcHandler {
    override fun handle(params: JsonNode?): JsonNode {
        val path = params.requireText("path")
        val limit = params?.get("limit")?.takeIf { it.isInt }?.asInt() ?: DEFAULT_LIMIT
        val offset = params?.get("offset")?.asInt(-1) ?: 0
        if (offset < 0) throw InvalidParamsException("Invalid row offset")
        val file = File(path)
        if (!file.isFile) throw InvalidParamsException("File not found: $path")
        return previewFormat(file.extension).preview(file, limit, mapper, offset)
    }

    companion object {
        const val DEFAULT_LIMIT = 100
    }
}
