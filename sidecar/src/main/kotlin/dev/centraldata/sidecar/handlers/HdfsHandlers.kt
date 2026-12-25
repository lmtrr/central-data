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

    protected fun json(params: JsonNode, url: String, method: String = "GET"): JsonNode =
        content(params, bytes(params, url, method))

    protected fun content(params: JsonNode, response: HttpResponse<ByteArray>): JsonNode {
        if (response.statusCode() !in 200..299) throw failure(params, response)
        return parseJson(decodeBody(response.body(), response.headers()), params, response.uri())
    }

    protected fun bytes(params: JsonNode, url: String, method: String = "GET", upload: HttpRequest.BodyPublisher? = null,
                        acceptGzip: Boolean = true): HttpResponse<ByteArray> =
        exchange(request(method, url, basicCredentials(params), null, params, upload, acceptGzip), params, null,
            HttpResponse.BodyHandlers.ofByteArray())

    protected fun failure(params: JsonNode, response: HttpResponse<ByteArray>): RuntimeException {
        if (isStandby(response)) return standbyServer(NAME_NODE, params)
        val error = failureReason(response)?.let { RuntimeException(it) }
            ?: HttpStatusException(response.statusCode(), realUrl(params, response.uri()))
        if (!isProxyFailure(response.statusCode(), response.request().method(), response.uri(), params)) return error
        return UnreachableServerException(response.uri(), error.message.orEmpty(), error)
    }

    private fun isStandby(response: HttpResponse<ByteArray>): Boolean {
        if (response.statusCode() != HttpURLConnection.HTTP_FORBIDDEN) return false
        val reply = runCatching { mapper.readTree(decodeBody(response.body(), response.headers())) }.getOrNull()
        return reply?.at("/RemoteException/exception")?.asText() == STANDBY_EXCEPTION
    }

    // The NameNode does not serve file data. It gives the address of a DataNode.
    protected fun dataUrl(params: JsonNode, range: String = "", op: String = "OPEN", method: String = "GET",
                          path: String = fsPath(params)): String {
        val response = bytes(params, opUrl(params, op, "&noredirect=true$range", path), method)
        val location = when (response.statusCode()) {
            in 200..299 -> content(params, response).get("Location")?.asText()
            in REDIRECTS -> response.headers().firstValue("Location").orElse(null)
            else -> throw failure(params, response)
        }?.replace(NOT_ASCII) { encode(it.value) } ?: throw RuntimeException("WebHDFS did not return a data location")
        val dataNode = params.get("dataNodeUrl")?.takeIf { it.isTextual }?.asText()?.takeIf { it.isNotEmpty() }
            ?: return location
        val uri = URI.create(location)
        return dataNode.trimEnd('/') + uri.rawPath + "?" + uri.rawQuery
    }

    protected fun readRange(params: JsonNode, offset: Long, length: Long): ByteArray {
        val response = bytes(params, dataUrl(params, "&offset=$offset&length=$length"), acceptGzip = false)
        if (response.statusCode() !in 200..299) throw failure(params, response)
        return response.body()
    }

    protected fun download(params: JsonNode, dest: LocalDestination, transfer: Transfer = Transfer()): Long {
        val request = request("GET", dataUrl(params), basicCredentials(params), null, params, acceptGzip = false)
        return dest.save { temp ->
            // The client can write to a file for a short time after an interrupt, so this thread writes the file.
            val response = exchange(request, params, null, HttpResponse.BodyHandlers.ofInputStream())
            response.body().use { body -> save(params, response, transfer.counted(body), temp, transfer) }
            transfer.checkStop()
        }
    }

    private fun save(params: JsonNode, response: HttpResponse<*>, body: InputStream, temp: Path, transfer: Transfer) {
        if (response.statusCode() != HttpURLConnection.HTTP_OK) {
            throw HttpStatusException(response.statusCode(), realUrl(params, response.request().uri()))
        }
        transfer.total = response.headers().firstValueAsLong("Content-Length").let { if (it.isPresent) it.asLong else null }
        Files.copy(body, temp)
    }

    /** Gives null when nothing exists at [path]. */
    protected fun status(params: JsonNode, path: String): JsonNode? {
        val response = bytes(params, opUrl(params, "GETFILESTATUS", path = path))
        if (response.statusCode() == HttpURLConnection.HTTP_NOT_FOUND) return null
        return content(params, response).get("FileStatus")
    }

    protected fun setPermission(params: JsonNode, path: String, permission: String) {
        // WebHDFS gives an answer without a body here.
        val response = bytes(params, opUrl(params, "SETPERMISSION", "&permission=$permission", path), "PUT")
        if (response.statusCode() !in 200..299) throw failure(params, response)
    }

    // WebHDFS answers "false" with status 200 when the NameNode refuses a change.
    protected fun change(params: JsonNode, op: String, method: String, extra: String, refused: String): JsonNode {
        refuseRoot(fsPath(params))
        if (json(params, opUrl(params, op, extra), method).get("boolean")?.asBoolean() != true) throw RuntimeException(refused)
        return mapper.createObjectNode()
    }

    protected fun encode(value: String) = URLEncoder.encode(value, Charsets.UTF_8).replace("+", "%20")

    private companion object {
        val REDIRECTS = 300..399
        // WebHDFS does not encode these letters in the address. The HTTP client would join a letter and its separate accent,
        // and this is the name of a different file.
        val NOT_ASCII = Regex("[^\\x00-\\x7F]+")
        const val STANDBY_EXCEPTION = "StandbyException"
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
        return getJson(params, "GETFILESTATUS").get("FileStatus") ?: throw UnreadableAnswerException()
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
class HdfsUploadHandler(
    mapper: ObjectMapper,
    private val transfers: Transfers = Transfers(mapper),
    private val failoverWait: FailoverWait = FailoverWait(),
) : HdfsHandler(mapper) {
    override fun handle(params: JsonNode?): JsonNode {
        requireNotNull(params) { "params are required" }
        val source = uploadSource(params)
        val path = fsPath(params).trimEnd('/')
        refuseRoot(path)
        val overwrite = params.get("overwrite")?.asBoolean() == true
        transfers.run(params) { transfer ->
            val old = transfer.interruptible { replacedFile(params, path, overwrite) }
            upload(params, source, path, overwrite, old, transfer)
        }
        return mapper.createObjectNode().put("bytes", Files.size(source))
    }

    private fun upload(params: JsonNode, source: Path, path: String, overwrite: Boolean, old: JsonNode?, transfer: Transfer) {
        val temp = tempSibling(path)
        // The new file must not be open to more users than the old file, also during the transfer.
        val permission = old?.let(::createPermission)?.let { "&permission=$it" }.orEmpty()
        val target = transfer.interruptible {
            dataUrl(params, "&overwrite=false$permission", op = "CREATE", method = "PUT", path = temp)
        }
        try {
            transfer.interruptible { write(params, source, target, transfer) }
            transfer.refuseStop()
            moveToTarget(params, temp, path, overwrite, transfer)
        } catch (e: UncheckedRenameException) {
            throw e
        } catch (e: Exception) {
            val isRemoved = removeTemporary(params, temp, transfer)
            val error = if (transfer.isStopped) transferStopped() else withoutRepeat(e)
            if (isRemoved) throw error
            val message = "${error.message}\n${temporaryFileStays(temp)}"
            throw if (transfer.isStopped) transferStopped(message) else RuntimeException(message, e)
        }
    }

    // The cluster can have the file now, so the upload must not start again on the second NameNode.
    private fun withoutRepeat(e: Exception): Exception =
        if (e is ServerUnavailableException) RuntimeException(e.message, e) else e

    private fun write(params: JsonNode, source: Path, target: String, transfer: Transfer) {
        val response = bytes(params, target, "PUT", body(source, transfer))
        if (response.statusCode() !in 200..299) throw failure(params, response)
    }

    private fun body(source: Path, transfer: Transfer): HttpRequest.BodyPublisher {
        val size = Files.size(source)
        transfer.total = size
        // fromPublisher does not accept the length 0.
        if (size == 0L) return HttpRequest.BodyPublishers.ofFile(source)
        val stream = HttpRequest.BodyPublishers.ofInputStream { transfer.counted(Files.newInputStream(source)) }
        return HttpRequest.BodyPublishers.fromPublisher(stream, size)
    }

    /** Gives the status of the old file, or null when nothing exists at [path]. */
    private fun replacedFile(params: JsonNode, path: String, overwrite: Boolean): JsonNode? {
        val old = status(params, path) ?: return null
        // A rename to a folder moves the file into this folder.
        if (old.path("type").asText() == DIRECTORY) throw RuntimeException("$path is a folder and not a file.")
        if (!overwrite) throw RuntimeException("$path already exists.")
        return old
    }

    /** The text of the server has no zeros at the start, and it can have more bits, for example for an ACL. */
    private fun permissionBits(status: JsonNode): Int? =
        status.path("permission").asText().toIntOrNull(OCTAL)?.let { it and PERMISSION_BITS }

    private fun octalPermission(status: JsonNode): String? = permissionBits(status)?.let(::permissionText)

    private fun hasAcl(status: JsonNode): Boolean = status.path("aclBit").asBoolean()

    /**
     * The group bits can be the mask of an ACL, also of the default ACL that the folder gives to the new file. An ACL can
     * refuse a user that the other bits permit. Thus only the owner can open the new file during the transfer.
     */
    private fun createPermission(old: JsonNode): String? =
        permissionBits(old)?.let { permissionText(it and GROUP_AND_OTHER_BITS.inv()) }

    private fun keepAccess(params: JsonNode, temp: String, path: String, old: JsonNode) {
        if (hasAcl(old)) return keepAcl(params, temp, path)
        keepPermission(params, temp, path, old)
    }

    private fun keepAcl(params: JsonNode, temp: String, path: String) {
        try {
            setAcl(params, temp, aclSpec(params, path))
        } catch (e: Exception) {
            throw RuntimeException(
                "The app could not give the new file the ACL of $path, so the old file stays. ${e.message}", e)
        }
    }

    /** The entries of the server do not include the owner, the mask, and the other users. SETACL needs all of them. */
    private fun aclSpec(params: JsonNode, path: String): String {
        val acl = json(params, opUrl(params, "GETACLSTATUS", path = path)).path("AclStatus")
        val permission = permissionBits(acl) ?: throw UnreadableAnswerException()
        val mask = "mask::${symbolic(permission shr GROUP_SHIFT)}"
        return aclSpec(permission, acl.path("entries").map { it.asText() } + mask)
    }

    private fun aclSpec(permission: Int, groupEntries: List<String>): String {
        val owner = "user::${symbolic(permission shr OWNER_SHIFT)}"
        val other = "other::${symbolic(permission)}"
        return (listOf(owner) + groupEntries + other).joinToString(",")
    }

    /**
     * An ACL with only the three basic entries is the same as no ACL. REMOVEACL is not safe here: it gives the group the
     * permission from the default ACL of the folder until the next request.
     */
    private fun removeInheritedAcl(params: JsonNode, temp: String, old: JsonNode) {
        val permission = permissionBits(old) ?: return
        // A server with ACLs off refuses SETACL.
        if (status(params, temp)?.let(::hasAcl) != true) return
        setAcl(params, temp, aclSpec(permission, listOf("group::${symbolic(permission shr GROUP_SHIFT)}")))
    }

    /** Gives the text of the last three bits, for example "rw-". */
    private fun symbolic(bits: Int): String =
        "rwx".mapIndexed { index, letter -> if (bits and (READ_BIT shr index) != 0) letter else '-' }.joinToString("")

    private fun setAcl(params: JsonNode, path: String, aclSpec: String) {
        // WebHDFS gives an answer without a body here.
        val response = bytes(params, opUrl(params, "SETACL", "&aclspec=${encode(aclSpec)}", path), "PUT")
        if (response.statusCode() !in 200..299) throw failure(params, response)
    }

    // The server can apply its umask to the permission of a new file.
    private fun keepPermission(params: JsonNode, temp: String, path: String, old: JsonNode) {
        val permission = octalPermission(old) ?: return
        try {
            removeInheritedAcl(params, temp, old)
            setPermission(params, temp, permission)
        } catch (e: Exception) {
            throw RuntimeException(
                "The app could not give the new file the permission $permission of $path, so the old file stays. ${e.message}", e)
        }
    }

    private fun moveToTarget(params: JsonNode, temp: String, path: String, overwrite: Boolean, transfer: Transfer) {
        val old = replacedFile(params, path, overwrite)
        if (old != null) {
            keepAccess(params, temp, path, old)
            if (renameOver(params, temp, path, transfer)) return
            // The rename also fails when a different program replaced the file with a folder. This folder must stay.
            replacedFile(params, path, overwrite)
            replaceWithBackup(params, temp, path, transfer)
            return
        }
        if (rename(params, temp, path, transfer)) return
        // The rename also fails when a different program created the target after the check.
        replacedFile(params, path, overwrite = false)
        throw renameFailure(temp, path)
    }

    private fun renameUrl(params: JsonNode, from: String, to: String, options: String = ""): String =
        opUrl(params, "RENAME", "&destination=${encode(to)}$options", from)

    private fun rename(params: JsonNode, from: String, to: String, transfer: Transfer): Boolean =
        sendRename(params, from, to) && staysAt(params, from, to, transfer)

    private fun staysAt(params: JsonNode, from: String, to: String, transfer: Transfer): Boolean {
        // The rename is complete, so a change of the NameNode after it is not a failure.
        val target = try {
            duringFailover(params, transfer) { onActiveServer(params) { status(it, to) } }
        } catch (e: Exception) {
            throw if (isUnanswered(e)) UncheckedRenameException(to, e) else e
        }
        if (target?.path("type")?.asText() != DIRECTORY) return true
        // A different program created a folder at the target after the check, so HDFS moved the file into this folder.
        onActiveServer(params) { sendRename(it, "$to/${from.substringAfterLast('/')}", from) }
        return false
    }

    private fun sendRename(params: JsonNode, from: String, to: String): Boolean =
        json(params, renameUrl(params, from, to), "PUT").path("boolean").asBoolean()

    private fun renameFailure(from: String, to: String) = RuntimeException("HDFS did not rename $from to $to.")

    /** Gives false when the server does not support this, for example HttpFS. */
    private fun renameOver(params: JsonNode, from: String, to: String, transfer: Transfer): Boolean {
        val response = bytes(params, renameUrl(params, from, to, "&renameoptions=OVERWRITE"), "PUT")
        // The NameNode gives no body after a success.
        val isRenamed = response.statusCode() in 200..299 && content(params, response).path("boolean").asBoolean(true)
        return isRenamed && staysAt(params, from, to, transfer)
    }

    private fun replaceWithBackup(params: JsonNode, temp: String, path: String, transfer: Transfer) {
        val backup = tempSibling(path)
        try {
            moveToBackup(params, path, backup, transfer)
            if (!rename(params, temp, path, transfer)) throw renameFailure(temp, path)
        } catch (e: UncheckedRenameException) {
            throw UncheckedRenameException(path, e.reason, " The old file is $backup.")
        } catch (e: Exception) {
            if (restore(params, backup, path, transfer)) throw e
            throw RuntimeException(
                "Could not replace $path: ${e.message} If $path does not have its old content, look for it in $backup.", e)
        }
        // The new file is complete, so a backup that stays is not a failure of the upload.
        runCatching { duringFailover(params, transfer) { deleteOnActiveServer(params, backup) } }
    }

    private fun moveToBackup(params: JsonNode, path: String, backup: String, transfer: Transfer) {
        val isMoved = try {
            rename(params, path, backup, transfer)
        } catch (e: UncheckedRenameException) {
            throw e.reason
        }
        if (!isMoved) throw renameFailure(path, backup)
    }

    /** Gives true also when the old file did not move to [backup]. */
    private fun restore(params: JsonNode, backup: String, path: String, transfer: Transfer): Boolean =
        runCatching {
            duringFailover(params, transfer) {
                onActiveServer(params) { status(it, backup) == null || rename(it, backup, path, transfer) }
            }
        }.getOrDefault(false)

    /** Repeats [step] until a server is active. A stop of the transfer ends the wait. */
    private fun <T> duringFailover(params: JsonNode, transfer: Transfer, step: () -> T): T {
        if (otherServer(params) == null) return step()
        val end = System.nanoTime() + failoverWait.limit.toNanos()
        while (true) {
            try {
                return step()
            } catch (e: Exception) {
                if (!isUnanswered(e) || System.nanoTime() + failoverWait.interval.toNanos() > end) throw e
            }
            transfer.interruptible { Thread.sleep(failoverWait.interval.toMillis()) }
        }
    }

    /** Gives false when nothing exists at [path]. */
    private fun delete(params: JsonNode, path: String): Boolean =
        json(params, opUrl(params, "DELETE", "&recursive=false", path), "DELETE").path("boolean").asBoolean()

    /** Gives false when nothing exists at [path]. That answer is final, so the second NameNode does not get the request. */
    private fun deleteOnActiveServer(params: JsonNode, path: String): Boolean =
        try {
            delete(params, path)
        } catch (e: Exception) {
            val other = otherServer(params) ?: throw e
            // Only this upload uses the name of the file, so it is safe to send the delete two times.
            runCatching { delete(other, path) }.getOrElse { throw if (isUnanswered(e)) it else e }
        }

    /** Gives false when the file stays. */
    private fun removeTemporary(params: JsonNode, temp: String, transfer: Transfer): Boolean {
        if (!transfer.isStopped) {
            val isRemoved = runCatching { duringFailover(params, transfer) { isGone(params, temp) } }.getOrDefault(false)
            if (isRemoved || !transfer.isStopped) return isRemoved
        }
        repeat(DELETE_ATTEMPTS_AFTER_STOP) { attempt ->
            if (attempt > 0) Thread.sleep(DELETE_INTERVAL_MS)
            if (runCatching { deleteOnActiveServer(params, temp) }.getOrDefault(false)) return true
        }
        return runCatching { isGone(params, temp) }.getOrDefault(false)
    }

    /** Deletes the file, and gives false when it stays. */
    private fun isGone(params: JsonNode, path: String): Boolean {
        val delete = runCatching { deleteOnActiveServer(params, path) }
        if (delete.getOrDefault(false)) return true
        // Without write permission, HDFS refuses the delete also when the file does not exist.
        if (onActiveServer(params) { status(it, path) } == null) return true
        delete.getOrThrow()
        return false
    }

    private class UncheckedRenameException(to: String, val reason: Exception, advice: String = "") : RuntimeException(
        "The app renamed the file to $to, but it could not check the result. ${reason.message}$advice", reason)

    private companion object {
        // A DataNode can create the file a short time after a stop ended the request.
        const val DELETE_ATTEMPTS_AFTER_STOP = 6
        // The nine permissions and the sticky bit. WebHDFS refuses a value with more bits.
        const val PERMISSION_BITS = 0b1_111_111_111
        const val GROUP_AND_OTHER_BITS = 0b111_111
        const val OWNER_SHIFT = 6
        const val GROUP_SHIFT = 3
        const val READ_BIT = 0b100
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
        val response = bytes(params, opUrl(params, "GETFILESTATUS", path = destination))
        if (response.statusCode() == HttpURLConnection.HTTP_OK) throw RuntimeException("$destination already exists.")
        // The server can become active before the rename, and then nothing checked the destination.
        failure(params, response).let { if (it is ServerUnavailableException) throw it }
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
