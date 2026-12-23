package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.node.ObjectNode
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.requireText
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URI
import java.net.URLEncoder
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.file.Files
import java.nio.file.Path

internal const val DIRECTORY = "DIRECTORY"

internal fun refuseRoot(path: String) {
    if (path.trimEnd('/').isEmpty()) throw InvalidParamsException("The root folder cannot be changed")
}

abstract class HdfsHandler(mapper: ObjectMapper) : HttpGetHandler(mapper) {
    protected fun fsPath(params: JsonNode): String =
        params.requireText("path").takeIf { it.startsWith("/") }
            ?: throw InvalidParamsException("path must start with /")

    protected fun opUrl(params: JsonNode, op: String, extra: String = "", path: String = fsPath(params)): String {
        val encodedPath = path.split("/").joinToString("/") { encode(it) }
        val user = params.get("hdfsUser")?.takeIf { it.isTextual }?.asText()?.takeIf { it.isNotEmpty() }
        val userParam = if (user == null) "" else "&user.name=${encode(user)}"
        return params.requireText("baseUrl").trimEnd('/') + "/webhdfs/v1" + encodedPath.trimEnd('/') +
            "?op=$op$extra$userParam"
    }

    protected fun getJson(params: JsonNode, op: String): JsonNode = json(params, opUrl(params, op))

    protected fun json(params: JsonNode, url: String, method: String = "GET"): JsonNode {
        val response = bytes(params, url, method)
        if (response.statusCode() !in 200..299) throw failure(response)
        return mapper.readTree(decodeBody(response.body(), response.headers()))
    }

    protected fun bytes(params: JsonNode, url: String, method: String = "GET", upload: HttpRequest.BodyPublisher? = null,
                        acceptGzip: Boolean = true): HttpResponse<ByteArray> =
        exchange(request(method, url, basicCredentials(params), null, params, upload, acceptGzip), params, null,
            HttpResponse.BodyHandlers.ofByteArray())

    protected fun failure(response: HttpResponse<ByteArray>): RuntimeException =
        failureReason(response)?.let { RuntimeException(it) }
            ?: HttpStatusException(response.statusCode(), response.uri().toString())

    // The NameNode does not serve file data. It gives the address of a DataNode.
    protected fun dataUrl(params: JsonNode, range: String = "", op: String = "OPEN", method: String = "GET"): String {
        val response = bytes(params, opUrl(params, op, "&noredirect=true$range"), method)
        val location = when (response.statusCode()) {
            in 200..299 -> mapper.readTree(decodeBody(response.body(), response.headers())).get("Location")?.asText()
            in REDIRECTS -> response.headers().firstValue("Location").orElse(null)
            else -> throw failure(response)
        } ?: throw RuntimeException("WebHDFS did not return a data location")
        val dataNode = params.get("dataNodeUrl")?.takeIf { it.isTextual }?.asText()?.takeIf { it.isNotEmpty() }
            ?: return location
        val uri = URI.create(location)
        return dataNode.trimEnd('/') + uri.rawPath + "?" + uri.rawQuery
    }

    protected fun readRange(params: JsonNode, offset: Long, length: Long): ByteArray {
        val response = bytes(params, dataUrl(params, "&offset=$offset&length=$length"), acceptGzip = false)
        if (response.statusCode() !in 200..299) throw failure(response)
        return response.body()
    }

    protected fun download(params: JsonNode, dest: Path, transfer: Transfer = Transfer()): Long {
        val request = request("GET", dataUrl(params), basicCredentials(params), null, params, acceptGzip = false)
        return replaceFile(dest) { temp ->
            // The client can write to a file for a short time after an interrupt, so this thread writes the file.
            val response = exchange(request, params, null, HttpResponse.BodyHandlers.ofInputStream())
            response.body().use { body -> save(response, transfer.counted(body), temp, transfer) }
            transfer.checkStop()
        }
    }

    private fun save(response: HttpResponse<*>, body: InputStream, temp: Path, transfer: Transfer) {
        if (response.statusCode() != HttpURLConnection.HTTP_OK) {
            throw HttpStatusException(response.statusCode(), response.request().uri().toString())
        }
        transfer.total = response.headers().firstValueAsLong("Content-Length").let { if (it.isPresent) it.asLong else null }
        Files.copy(body, temp)
    }

    // WebHDFS answers "false" with status 200 when the NameNode refuses a change.
    protected fun change(params: JsonNode, op: String, method: String, extra: String, refused: String): JsonNode {
        refuseRoot(fsPath(params))
        if (json(params, opUrl(params, op, extra), method).get("boolean")?.asBoolean() != true) throw RuntimeException(refused)
        return mapper.createObjectNode()
    }

    protected fun encode(value: String) = URLEncoder.encode(value, Charsets.UTF_8).replace("+", "%20")

    companion object {
        val REDIRECTS = 300..399
    }
}

class HdfsListHandler(mapper: ObjectMapper) : HdfsHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val parent = fsPath(params).trimEnd('/')
        val entries = getJson(params, "LISTSTATUS").get("FileStatuses")?.get("FileStatus")?.toList().orEmpty()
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
        return getJson(params, "GETFILESTATUS").get("FileStatus") ?: mapper.createObjectNode()
    }
}

class HdfsSummaryHandler(mapper: ObjectMapper) : HdfsHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        return getJson(params, "GETCONTENTSUMMARY").get("ContentSummary") ?: mapper.createObjectNode()
    }
}

data class HdfsChunk(val offset: Long, val bytes: Int, val binary: Boolean, val text: String)

private const val ZERO_BYTE: Byte = 0

/** Makes a chunk of text. When [cut] is true, a character at the end can be incomplete. */
internal fun textChunk(offset: Long, content: ByteArray, cut: Boolean): HdfsChunk {
    if (content.any { it == ZERO_BYTE }) return HdfsChunk(offset, content.size, true, "")
    val size = content.size - if (cut) incompleteUtf8Tail(content) else 0
    return HdfsChunk(offset, size, false, String(content, 0, size, Charsets.UTF_8))
}

private const val DEFAULT_READ_BYTES = 65536L
private const val MAX_READ_BYTES = 8L * HdfsPreviewHandler.BYTES_PER_MB

/** Reads the part of a file that [params] select. [readRange] gives less than the length only at the end of the file. */
internal fun readText(params: JsonNode, readRange: (offset: Long, length: Long) -> ByteArray): Any {
    val offset = params.get("offset")?.takeIf { it.isIntegralNumber }?.asLong() ?: 0L
    val length = params.get("length")?.takeIf { it.isIntegralNumber }?.asLong() ?: DEFAULT_READ_BYTES
    if (offset < 0) throw InvalidParamsException("offset must be 0 or more")
    if (length !in 1..MAX_READ_BYTES) throw InvalidParamsException("length must be from 1 to $MAX_READ_BYTES")
    val gzip = params.get("gzip")?.asBoolean() == true
    if (gzip && offset != 0L) throw InvalidParamsException("offset must be 0 for a gzip file")
    val content = readRange(offset, length)
    if (gzip) return gzipChunk(content, length)
    // A shorter answer ends at the end of the file, so the limit did not cut a character.
    return textChunk(offset, content, content.size >= length)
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

internal fun uploadSource(params: JsonNode): Path {
    val source = Path.of(params.requireText("source"))
    if (Files.isDirectory(source)) {
        throw RuntimeException("\"${source.fileName}\" is a folder. Only files can be uploaded.")
    }
    if (!Files.isRegularFile(source)) throw InvalidParamsException("File not found: $source")
    return source
}

class HdfsUploadHandler(mapper: ObjectMapper, private val transfers: Transfers = Transfers(mapper)) : HdfsHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val source = uploadSource(params)
        val overwrite = params.get("overwrite")?.asBoolean() == true
        transfers.run(params) { transfer ->
            if (transfer.canStop) uploadWithCleanup(params, source, overwrite, transfer)
            else upload(params, source, overwrite, transfer)
        }
        return mapper.createObjectNode().put("bytes", Files.size(source))
    }

    private fun upload(params: JsonNode, source: Path, overwrite: Boolean, transfer: Transfer) {
        val target = dataUrl(params, "&overwrite=$overwrite", op = "CREATE", method = "PUT")
        transfer.checkStop()
        val response = bytes(params, target, "PUT", content(source, transfer))
        if (response.statusCode() !in 200..299) throw failure(response)
    }

    private fun content(source: Path, transfer: Transfer): HttpRequest.BodyPublisher {
        val size = Files.size(source)
        transfer.total = size
        // fromPublisher does not accept the length 0.
        if (size == 0L) return HttpRequest.BodyPublishers.ofFile(source)
        val stream = HttpRequest.BodyPublishers.ofInputStream { transfer.counted(Files.newInputStream(source)) }
        return HttpRequest.BodyPublishers.fromPublisher(stream, size)
    }

    private fun uploadWithCleanup(params: JsonNode, source: Path, overwrite: Boolean, transfer: Transfer) {
        val old = transfer.interruptible { fileStatus(params) }
        try {
            transfer.interruptible { upload(params, source, overwrite, transfer) }
        } catch (e: Exception) {
            if (!transfer.isStopped) throw e
            throw transferStopped(removePartialFile(params, old, overwrite, transfer.done))
        }
    }

    /** Gives null when nothing exists at the path. */
    private fun fileStatus(params: JsonNode): JsonNode? {
        val response = bytes(params, opUrl(params, "GETFILESTATUS"))
        if (response.statusCode() == HttpURLConnection.HTTP_NOT_FOUND) return null
        if (response.statusCode() !in 200..299) throw failure(response)
        return mapper.readTree(decodeBody(response.body(), response.headers())).get("FileStatus")
    }

    /** WebHDFS writes to the final path, so a stopped upload leaves a part of the file there. Gives the message for the user. */
    private fun removePartialFile(params: JsonNode, old: JsonNode?, overwrite: Boolean, sent: Long): String {
        val path = fsPath(params)
        try {
            val current = fileStatus(params) ?: return TRANSFER_STOPPED_MESSAGE
            if (!isPartialFile(current, old, overwrite, sent)) return TRANSFER_STOPPED_MESSAGE
            change(params, "DELETE", "DELETE", "&recursive=false", "HDFS did not delete the item.")
        } catch (_: Exception) {
            return "$TRANSFER_STOPPED_MESSAGE The file $path can be incomplete, and the app could not remove it."
        }
        if (old == null) return TRANSFER_STOPPED_MESSAGE
        return "$TRANSFER_STOPPED_MESSAGE The upload had already replaced the old file. " +
            "The app removed the incomplete file $path."
    }

    /** Is false when the file can be the old file, or the file of a different program. */
    private fun isPartialFile(current: JsonNode, old: JsonNode?, overwrite: Boolean, sent: Long): Boolean {
        if (current.path("type").asText() == DIRECTORY || current.path("length").asLong() > sent) return false
        if (old == null) return true
        return overwrite && !isSameFile(current, old)
    }

    // HttpFS gives no file id.
    private fun isSameFile(first: JsonNode, second: JsonNode): Boolean {
        val key = if (first.has("fileId") && second.has("fileId")) "fileId" else "modificationTime"
        return first.path(key) == second.path(key)
    }
}

class HdfsMkdirHandler(mapper: ObjectMapper) : HdfsHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        return change(params, "MKDIRS", "PUT", "", "HDFS did not create the folder.")
    }
}

class HdfsRenameHandler(mapper: ObjectMapper) : HdfsHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val destination = params.requireText("destination")
        if (!destination.startsWith("/")) throw InvalidParamsException("destination must start with /")
        // A rename into an existing folder moves the item into that folder.
        val status = bytes(params, opUrl(params, "GETFILESTATUS", path = destination)).statusCode()
        if (status == java.net.HttpURLConnection.HTTP_OK) throw RuntimeException("$destination already exists.")
        return change(params, "RENAME", "PUT", "&destination=${encode(destination)}", "HDFS did not rename the item.")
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
        // WebHDFS gives an answer without a body here.
        val response = bytes(params, opUrl(params, "SETPERMISSION", "&permission=$permission"), "PUT")
        if (response.statusCode() !in 200..299) throw failure(response)
        return mapper.createObjectNode()
    }
}

class HdfsDownloadHandler(mapper: ObjectMapper, private val transfers: Transfers = Transfers(mapper)) : HdfsHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val dest = Path.of(params.requireText("dest"))
        val bytes = transfers.run(params) { transfer -> transfer.interruptible { download(params, dest, transfer) } }
        return mapper.createObjectNode().put("bytes", bytes)
    }
}
