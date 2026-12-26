package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.node.ObjectNode
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.requireText
import java.net.HttpURLConnection

class HdfsListHandler(mapper: ObjectMapper) : HdfsHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val parent = fsPath(params).trimEnd('/')
        val statuses = getJson(params, "LISTSTATUS").get("FileStatuses") ?: throw UnreadableAnswerException()
        val entries = statuses.get("FileStatus")?.toList().orEmpty()
        val sorted = entries
            .onEach {
                // The path of a file gives the file itself, without a name.
                val path = "$parent/${it.get("pathSuffix").asText()}".trimEnd('/')
                (it as ObjectNode).put("path", path).put("pathSuffix", path.substringAfterLast('/'))
            }
            .sortedWith(compareBy({ it.get("type")?.asText() != DIRECTORY }, { it.get("pathSuffix").asText().lowercase() }))
        return mapper.createArrayNode().addAll(sorted)
    }
}

class HdfsStatusHandler(mapper: ObjectMapper) : HdfsHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        return getJson(params, "GETFILESTATUS").get("FileStatus") ?: throw UnreadableAnswerException()
    }
}

class HdfsSummaryHandler(mapper: ObjectMapper) : HdfsHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        return getJson(params, "GETCONTENTSUMMARY").get("ContentSummary") ?: mapper.createObjectNode()
    }
}

class HdfsReadHandler(mapper: ObjectMapper) : HdfsHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        return mapper.valueToTree(readText(params) { offset, length -> readRange(params, offset, length) })
    }
}

class HdfsPreviewHandler(mapper: ObjectMapper, private val limits: PreviewLimits = PreviewLimits()) : HdfsHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val name = fsPath(params).substringAfterLast('/')
        val format = previewFormat(name)
        val size = getJson(params, "GETFILESTATUS").get("FileStatus")?.get("length")?.asLong() ?: 0L
        val file = RemoteFile(name, size, limits) { offset, length -> readRange(params, offset, length.toLong()) }
        return previewStoredFile(format, file, params, mapper) { download(params, it) }
    }

    companion object {
        const val BYTES_PER_MB = 1024L * 1024L
        const val MAX_PREVIEW_BYTES = 64L * BYTES_PER_MB
    }
}

class HdfsMkdirHandler(mapper: ObjectMapper) : HdfsHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val path = fsPath(params)
        // MKDIRS also succeeds for a folder that exists.
        if (status(params, path) != null) throw RuntimeException("$path already exists.")
        return change(params, "MKDIRS", "PUT", "", "HDFS did not create the folder.")
    }
}

class HdfsRenameHandler(mapper: ObjectMapper) : HdfsHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val destination = params.requireText("destination")
        if (!destination.startsWith("/")) throw InvalidParamsException("destination must start with /")
        // A rename into an existing folder moves the item into that folder.
        val response = bytes(params, opUrl(params, "GETFILESTATUS", path = destination))
        if (response.statusCode() == HttpURLConnection.HTTP_OK) throw RuntimeException("$destination already exists.")
        // The server can become active before the rename, and then nothing checked the destination.
        failure(params, response).let { if (it is ServerUnavailableException) throw it }
        return change(params, "RENAME", "PUT", "&destination=${encodeUrlPart(destination)}", "HDFS did not rename the item.")
    }
}

class HdfsDeleteHandler(mapper: ObjectMapper) : HdfsHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val recursive = params.get("recursive")?.asBoolean() == true
        return change(params, "DELETE", "DELETE", "&recursive=$recursive", "HDFS did not delete the item.")
    }
}

private val OCTAL_PERMISSION = Regex("[01]?[0-7]{3}")

class HdfsSetPermissionHandler(mapper: ObjectMapper) : HdfsHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        refuseRoot(fsPath(params))
        val permission = params.requireText("permission")
        if (!OCTAL_PERMISSION.matches(permission)) throw InvalidParamsException("Invalid permission: $permission")
        setPermission(params, fsPath(params), permission)
        return mapper.createObjectNode()
    }
}

class HdfsDownloadHandler(mapper: ObjectMapper, private val transfers: Transfers = Transfers(mapper)) : HdfsHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val dest = downloadDestination(params)
        val bytes = transfers.run(params) { transfer -> transfer.interruptible { download(params, dest, transfer) } }
        return mapper.createObjectNode().put("bytes", bytes)
    }
}
