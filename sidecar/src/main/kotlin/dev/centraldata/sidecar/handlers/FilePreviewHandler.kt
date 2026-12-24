package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.node.ArrayNode
import com.fasterxml.jackson.databind.node.ObjectNode
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.RpcHandler
import dev.centraldata.sidecar.requireText
import java.io.File
import java.util.concurrent.TimeUnit
import java.util.concurrent.locks.ReentrantLock

private val TEXT_FORMATS = mapOf(
    "csv" to CsvPreview,
    "tsv" to TsvPreview,
    "json" to JsonLinesPreview,
    "jsonl" to JsonLinesPreview,
    "ndjson" to JsonLinesPreview,
)

// The Rust shell stops a call at 120 seconds. The wait must end before that.
private const val PREVIEW_WAIT_SECONDS = 60L

private val previewLock = ReentrantLock(true)

/**
 * Decodes one local file at a time. One large block can use 1 GB or more, and two at the same time stop the process.
 * [previewRemote] does not take the lock. It reads through the network, and a slow server must not block other previews.
 */
private class QueuedPreview(private val format: PreviewFormat) : PreviewFormat by format {
    override fun preview(file: File, limit: Int, mapper: ObjectMapper, offset: Int): JsonNode {
        if (!previewLock.tryLock(PREVIEW_WAIT_SECONDS, TimeUnit.SECONDS)) {
            throw RuntimeException("Another preview is not complete. Try again when it is complete.")
        }
        try {
            return format.preview(file, limit, mapper, offset)
        } finally {
            previewLock.unlock()
        }
    }
}

internal fun previewFormat(name: String): PreviewFormat = QueuedPreview(decoderOf(name))

private fun decoderOf(name: String): PreviewFormat {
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
        // The rows can also stop before the limit. The note tells it. After a cut, no more rows can be read.
        val note = result["note"]?.asText()
        result.put("hasMore", rows.size() > limit || (note != null && note != CUT_FILE_NOTE))
        if (rows.size() > limit) rows.remove(limit)
        return result
    }

    companion object {
        const val DEFAULT_LIMIT = 100
    }
}
