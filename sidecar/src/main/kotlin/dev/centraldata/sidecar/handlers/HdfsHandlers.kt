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

    protected fun json(params: JsonNode, url: String, method: String = "GET"): JsonNode = content(bytes(params, url, method))

    protected fun content(response: HttpResponse<ByteArray>): JsonNode {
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
    protected fun dataUrl(params: JsonNode, range: String = "", op: String = "OPEN", method: String = "GET",
                          path: String = fsPath(params)): String {
        val response = bytes(params, opUrl(params, op, "&noredirect=true$range", path), method)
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

    protected fun download(params: JsonNode, dest: LocalDestination, transfer: Transfer = Transfer()): Long {
        val request = request("GET", dataUrl(params), basicCredentials(params), null, params, acceptGzip = false)
        return dest.save { temp ->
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

    /** Gives null when nothing exists at [path]. */
    protected fun status(params: JsonNode, path: String): JsonNode? {
        val response = bytes(params, opUrl(params, "GETFILESTATUS", path = path))
        if (response.statusCode() == HttpURLConnection.HTTP_NOT_FOUND) return null
        return content(response).get("FileStatus")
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

/** Writes to a temporary file in the folder of the target. Thus a stop or a failure does not change the target. */
class HdfsUploadHandler(mapper: ObjectMapper, private val transfers: Transfers = Transfers(mapper)) : HdfsHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val source = uploadSource(params)
        val path = fsPath(params).trimEnd('/')
        refuseRoot(path)
        val overwrite = params.get("overwrite")?.asBoolean() == true
        transfers.run(params) { transfer ->
            transfer.interruptible { replacesFile(params, path, overwrite) }
            upload(params, source, path, overwrite, transfer)
        }
        return mapper.createObjectNode().put("bytes", Files.size(source))
    }

    private fun upload(params: JsonNode, source: Path, path: String, overwrite: Boolean, transfer: Transfer) {
        val temp = tempSibling(path)
        try {
            transfer.interruptible { write(params, source, temp, transfer) }
            transfer.refuseStop()
            moveToTarget(params, temp, path, overwrite)
        } catch (e: Exception) {
            val error = if (transfer.isStopped) transferStopped() else e
            val attempts = if (transfer.isStopped) DELETE_ATTEMPTS_AFTER_STOP else 1
            if (removeTemporary(params, temp, attempts)) throw error
            val message = "${error.message}\nThe app could not remove the temporary file $temp."
            throw if (transfer.isStopped) transferStopped(message) else RuntimeException(message, e)
        }
    }

    private fun write(params: JsonNode, source: Path, temp: String, transfer: Transfer) {
        val target = dataUrl(params, "&overwrite=false", op = "CREATE", method = "PUT", path = temp)
        transfer.checkStop()
        val response = bytes(params, target, "PUT", body(source, transfer))
        if (response.statusCode() !in 200..299) throw failure(response)
    }

    private fun body(source: Path, transfer: Transfer): HttpRequest.BodyPublisher {
        val size = Files.size(source)
        transfer.total = size
        // fromPublisher does not accept the length 0.
        if (size == 0L) return HttpRequest.BodyPublishers.ofFile(source)
        val stream = HttpRequest.BodyPublishers.ofInputStream { transfer.counted(Files.newInputStream(source)) }
        return HttpRequest.BodyPublishers.fromPublisher(stream, size)
    }

    /** Gives false when nothing exists at [path]. */
    private fun replacesFile(params: JsonNode, path: String, overwrite: Boolean): Boolean {
        val old = status(params, path) ?: return false
        // A rename to a folder moves the file into this folder.
        if (old.path("type").asText() == DIRECTORY) throw RuntimeException("$path is a folder and not a file.")
        if (!overwrite) throw RuntimeException("$path already exists.")
        return true
    }

    private fun moveToTarget(params: JsonNode, temp: String, path: String, overwrite: Boolean) {
        if (replacesFile(params, path, overwrite)) {
            if (renameOver(params, temp, path)) return
            // The rename also fails when a different program replaced the file with a folder. This folder must stay.
            replacesFile(params, path, overwrite)
            replaceWithBackup(params, temp, path)
            return
        }
        if (rename(params, temp, path)) return
        // The rename also fails when a different program created the target after the check.
        replacesFile(params, path, overwrite = false)
        throw renameFailure(temp, path)
    }

    private fun renameUrl(params: JsonNode, from: String, to: String, options: String = ""): String =
        opUrl(params, "RENAME", "&destination=${encode(to)}$options", from)

    private fun rename(params: JsonNode, from: String, to: String): Boolean =
        sendRename(params, from, to) && staysAt(params, from, to)

    private fun staysAt(params: JsonNode, from: String, to: String): Boolean {
        if (status(params, to)?.path("type")?.asText() != DIRECTORY) return true
        // A different program created a folder at the target after the check, so HDFS moved the file into this folder.
        sendRename(params, "$to/${from.substringAfterLast('/')}", from)
        return false
    }

    private fun sendRename(params: JsonNode, from: String, to: String): Boolean =
        json(params, renameUrl(params, from, to), "PUT").path("boolean").asBoolean()

    private fun renameFailure(from: String, to: String) = RuntimeException("HDFS did not rename $from to $to.")

    /** Gives false when the server does not support this, for example HttpFS. */
    private fun renameOver(params: JsonNode, from: String, to: String): Boolean {
        val response = bytes(params, renameUrl(params, from, to, "&renameoptions=OVERWRITE"), "PUT")
        // The NameNode gives no body after a success.
        val isRenamed = response.statusCode() in 200..299 && content(response).path("boolean").asBoolean(true)
        return isRenamed && staysAt(params, from, to)
    }

    private fun replaceWithBackup(params: JsonNode, temp: String, path: String) {
        val backup = tempSibling(path)
        try {
            if (!rename(params, path, backup)) throw renameFailure(path, backup)
            if (!rename(params, temp, path)) throw renameFailure(temp, path)
        } catch (e: Exception) {
            if (restore(params, backup, path)) throw e
            throw RuntimeException(
                "Could not replace $path: ${e.message} If $path does not have its old content, look for it in $backup.", e)
        }
        // The new file is complete, so a backup that stays is not a failure of the upload.
        runCatching { delete(params, backup) }
    }

    /** Gives true also when the old file did not move to [backup]. */
    private fun restore(params: JsonNode, backup: String, path: String): Boolean =
        runCatching { status(params, backup) == null || rename(params, backup, path) }.getOrDefault(false)

    /** Gives false when nothing exists at [path]. */
    private fun delete(params: JsonNode, path: String): Boolean =
        json(params, opUrl(params, "DELETE", "&recursive=false", path), "DELETE").path("boolean").asBoolean()

    /** Gives false when the file stays. */
    private fun removeTemporary(params: JsonNode, temp: String, attempts: Int): Boolean {
        repeat(attempts) { attempt ->
            if (attempt > 0) Thread.sleep(DELETE_INTERVAL_MS)
            if (runCatching { delete(params, temp) }.getOrDefault(false)) return true
        }
        // Without write permission, HDFS refuses the delete also when the file does not exist.
        return runCatching { status(params, temp) == null }.getOrDefault(false)
    }

    private companion object {
        // A DataNode can create the file a short time after a stop ended the request.
        const val DELETE_ATTEMPTS_AFTER_STOP = 6
        const val DELETE_INTERVAL_MS = 200L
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
        val dest = downloadDestination(params)
        val bytes = transfers.run(params) { transfer -> transfer.interruptible { download(params, dest, transfer) } }
        return mapper.createObjectNode().put("bytes", bytes)
    }
}
