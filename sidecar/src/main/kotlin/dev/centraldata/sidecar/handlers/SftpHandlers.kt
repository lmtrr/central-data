package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.hierynomus.sshj.sftp.RemoteResourceSelector
import dev.centraldata.sidecar.Dispatcher
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.RpcHandler
import dev.centraldata.sidecar.requireText
import net.schmizz.sshj.sftp.FileAttributes
import net.schmizz.sshj.sftp.FileMode
import net.schmizz.sshj.sftp.OpenMode
import net.schmizz.sshj.sftp.PacketType
import net.schmizz.sshj.sftp.RemoteResourceInfo
import net.schmizz.sshj.sftp.RenameFlags
import net.schmizz.sshj.sftp.Response.StatusCode
import net.schmizz.sshj.sftp.SFTPException
import java.io.ByteArrayOutputStream
import java.io.OutputStream
import java.nio.file.Files
import java.nio.file.Path
import java.time.Duration
import java.util.EnumSet
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import net.schmizz.sshj.sftp.RemoteFile as SftpFile

private const val MS_PER_SECOND = 1000L

// Each SFTP server must accept this size.
private const val PACKET_BYTES = 32 * 1024
// A folder transfer sends 4 files at the same time. On a slow connection, each answer must still arrive before the time limit.
private const val PARALLEL_PACKETS = 32

// A stop waits for the answers of one batch.
internal const val DELETE_BATCH_FILES = 256

// The user waits for the error in this time.
private val CLEANUP_TIME = Duration.ofSeconds(10)

private val SFTP_PERMISSION = Regex("[0-7]{3,4}")

internal fun registerSftp(dispatcher: Dispatcher, mapper: ObjectMapper, transfers: Transfers, pool: SftpPool = SftpPool(),
                          limits: PreviewLimits = PreviewLimits(), cleanupTime: Duration = CLEANUP_TIME) {
    fun <T> request(params: JsonNode, action: String, readOnly: Boolean, transfer: Transfer,
                    call: (SftpEngine, String) -> T): T {
        val path = absolutePath(params, "path")
        if (!readOnly) refuseRoot(path)
        return pool.use(params.requireText("sshHost"), repeat = readOnly, transfer::isStopped) { engine ->
            explain(action, path) { call(engine, path) }
        }
    }

    fun register(method: String, action: String, readOnly: Boolean, call: (SftpEngine, String, JsonNode) -> Any) =
        dispatcher.register(method, RpcHandler { params ->
            requireNotNull(params) { "params are required" }
            val result = request(params, action, readOnly, Transfer()) { engine, path -> call(engine, path, params) }
            if (result == Unit) mapper.createObjectNode() else mapper.valueToTree(result)
        })

    // An interrupt breaks the connection that all requests to the server share, so a stop of a transfer sets only a flag.
    fun <T> registerTransfer(method: String, localFile: (JsonNode) -> T, call: (JsonNode, T, Transfer) -> Long) =
        dispatcher.register(method, RpcHandler { params ->
            requireNotNull(params) { "params are required" }
            // A download can run again after a lost connection. It must not refuse the file that its first run saved.
            val file = localFile(params)
            val bytes = transfers.run(params) { transfer -> call(params, file, transfer) }
            mapper.createObjectNode().put("bytes", bytes)
        })

    // An interrupt could break the new connection for other requests, so nothing stops a removal that is too slow.
    fun isRemoved(sshHost: String, temp: String): Boolean = CompletableFuture
        .supplyAsync { runCatching { pool.use(sshHost, repeat = false) { isGone(it, temp) } }.getOrDefault(false) }
        .completeOnTimeout(false, cleanupTime.toMillis(), TimeUnit.MILLISECONDS).join()

    // Without this, an ssh process that waits for a server can continue for some time after the sidecar.
    Runtime.getRuntime().addShutdownHook(Thread { ProcessHandle.current().children().forEach { it.destroy() } })

    dispatcher.register("sftp.home", RpcHandler { params ->
        val home = pool.use(params.requireText("sshHost"), repeat = true) { engine ->
            explain("open", "the home folder") { engine.canonicalize(".") }
        }
        mapper.createObjectNode().put("path", home)
    })
    register("sftp.list", "list", readOnly = true) { engine, path, _ -> listFolder(engine, path) }
    register("sftp.read", "read", readOnly = true) { engine, path, params ->
        requireRegularFile(engine, path)
        engine.open(path).use { file -> readText(params) { offset, length -> readRange(file, offset, length) } }
    }
    register("sftp.preview", "read", readOnly = true) { engine, path, params -> preview(engine, path, params, mapper, limits) }
    registerTransfer("sftp.download", ::downloadDestination) { params, dest, transfer ->
        request(params, "download", readOnly = true, transfer) { engine, path -> download(engine, path, dest, transfer) }
    }
    registerTransfer("sftp.upload", ::uploadSource) { params, source, transfer ->
        val overwrite = params.get("overwrite")?.asBoolean() == true
        var leftover: String? = null
        try {
            request(params, "upload", readOnly = false, transfer) { engine, path ->
                upload(engine, path, source, overwrite, transfer) { leftover = it }
            }
        } catch (e: Exception) {
            // The pool replaces a lost connection only after the end of the request.
            val temp = leftover?.takeUnless { isRemoved(params.requireText("sshHost"), it) } ?: throw e
            throw withTemporaryFile(e, temp, transfer)
        }
    }
    register("sftp.mkdir", "create", readOnly = false) { engine, path, _ ->
        refuseExisting(engine, path)
        engine.makeDir(path)
    }
    register("sftp.rename", "rename", readOnly = false) { engine, path, params ->
        val destination = absolutePath(params, "destination")
        refuseExisting(engine, destination)
        engine.rename(path, destination, emptySet())
    }
    dispatcher.register("sftp.delete", RpcHandler { params ->
        requireNotNull(params) { "params are required" }
        val recursive = params.get("recursive")?.asBoolean() == true
        transfers.runDelete(params) { transfer ->
            request(params, "delete", readOnly = false, transfer) { engine, path -> SftpDelete(engine, transfer).delete(path, recursive) }
        }
        mapper.createObjectNode()
    })
    register("sftp.setPermission", "change the permission of", readOnly = false) { engine, path, params ->
        engine.setAttributes(path, permissionOnly(permission(params)))
    }
}

private fun permission(params: JsonNode): Int {
    val permission = params.requireText("permission")
    if (!SFTP_PERMISSION.matches(permission)) throw InvalidParamsException("Invalid permission: $permission")
    return permission.toInt(OCTAL)
}

private fun permissionOnly(permission: Int): FileAttributes = FileAttributes.Builder().withPermissions(permission).build()

private fun <T> explain(action: String, path: String, call: () -> T): T = try {
    call()
} catch (e: SFTPException) {
    if (e.isConnectionFailure) throw e
    throw RuntimeException("Could not $action $path: ${reason(e)}.", e)
}

private fun reason(e: SFTPException): String? = when (e.statusCode) {
    StatusCode.NO_SUCH_FILE -> "no such file or folder"
    StatusCode.PERMISSION_DENIED -> "permission denied"
    StatusCode.OP_UNSUPPORTED -> "the server does not support this operation"
    StatusCode.FAILURE -> "the server refused it and gave no reason"
    else -> e.message
}

/** Gives null for a link without a target. */
private fun linkTargets(engine: SftpEngine, links: List<String>): List<FileAttributes?> =
    engine.requestAll(PacketType.STAT, links).map { promise ->
        val answer = engine.answer(promise)
        if (answer.type == PacketType.ATTRS) answer.readFileAttributes() else null
    }

/** Gives null when no file exists at [path]. */
private fun existing(path: String, status: (String) -> FileAttributes): FileAttributes? = try {
    status(path)
} catch (e: SFTPException) {
    if (e.statusCode != StatusCode.NO_SUCH_FILE) throw e
    null
}

private fun refuseExisting(engine: SftpEngine, path: String) {
    if (existing(path, engine::lstat) != null) throw RuntimeException("$path already exists.")
}

private fun requireRegularFile(engine: SftpEngine, path: String): FileAttributes =
    engine.stat(path).also { checkRegularFile(path, typeName(it.type)) }

private fun children(engine: SftpEngine, folder: String): List<RemoteResourceInfo> =
    engine.openDir(folder).use { it.scan(RemoteResourceSelector.ALL) }

private fun listFolder(engine: SftpEngine, folder: String): List<FileEntry> {
    val items = children(engine, folder)
    val links = items.filter { it.attributes.type == FileMode.Type.SYMLINK }.map { it.path }
    val targets = links.zip(linkTargets(engine, links)).toMap()
    return foldersFirst(items.map { entry(it, targets[it.path]) })
}

private fun entry(item: RemoteResourceInfo, target: FileAttributes?): FileEntry {
    val own = item.attributes
    val content = target ?: own
    return FileEntry(
        pathSuffix = item.name,
        path = item.path,
        type = typeName(content.type),
        link = own.type == FileMode.Type.SYMLINK,
        length = content.size,
        owner = Integer.toUnsignedString(own.uid),
        group = Integer.toUnsignedString(own.gid),
        permission = permissionText(own.mode.permissionsMask),
        modificationTime = own.mtime * MS_PER_SECOND,
    )
}

private fun typeName(type: FileMode.Type): String = when (type) {
    FileMode.Type.DIRECTORY -> DIRECTORY
    FileMode.Type.REGULAR -> FILE
    else -> OTHER
}

private fun readRange(file: SftpFile, offset: Long, length: Long): ByteArray =
    ByteArrayOutputStream().also { copyRange(file, it, offset, length) }.toByteArray()

/** Copies [length] bytes, or less when the file ends before that. */
private fun copyRange(file: SftpFile, target: OutputStream, offset: Long, length: Long) {
    val input = file.ReadAheadRemoteFileInputStream(PARALLEL_PACKETS, offset, length)
    val buffer = ByteArray(PACKET_BYTES)
    var left = length
    while (left > 0) {
        val count = input.read(buffer, 0, minOf(left, buffer.size.toLong()).toInt())
        if (count < 0) return
        target.write(buffer, 0, count)
        left -= count
    }
}

private fun preview(engine: SftpEngine, path: String, params: JsonNode, mapper: ObjectMapper, limits: PreviewLimits): JsonNode {
    val name = path.substringAfterLast('/')
    val format = previewFormat(name)
    val size = requireRegularFile(engine, path).size
    return engine.open(path).use { file ->
        val remote = RemoteFile(name, size, limits) { offset, length -> readRange(file, offset, length.toLong()) }
        previewStoredFile(format, remote, params, mapper) { save(file, size, it, Transfer()) }
    }
}

private fun download(engine: SftpEngine, path: String, dest: LocalDestination, transfer: Transfer): Long {
    transfer.checkStop()
    val size = requireRegularFile(engine, path).size
    return withFile(engine.open(path)) { file -> save(file, size, dest, transfer) }
}

private fun save(file: SftpFile, size: Long, dest: LocalDestination, transfer: Transfer): Long = dest.save { temp ->
    transfer.total = size
    val input = transfer.counted(file.ReadAheadRemoteFileInputStream(PARALLEL_PACKETS, 0, Long.MAX_VALUE))
    Files.newOutputStream(temp).use { input.copyTo(it, PACKET_BYTES) }
    val received = Files.size(temp)
    if (received < size) throw incompleteFile(received, size)
    transfer.checkStop()
}

/** Closes [file], but not after a connection failure. The close would then wait for one more timeout. */
private fun <T> withFile(file: SftpFile, action: (SftpFile) -> T): T {
    try {
        return action(file).also { file.close() }
    } catch (e: Throwable) {
        val isConnected = (e as? SFTPException)?.isConnectionFailure != true
        if (isConnected) runCatching { file.close() }
        throw e
    }
}

private fun withTemporaryFile(e: Exception, temp: String, transfer: Transfer): Exception {
    if (transfer.isStopped) return transferStopped("$TRANSFER_STOPPED_MESSAGE\n${temporaryFileStays(temp)}")
    return RuntimeException("${e.message}\n${temporaryFileStays(temp)}", e)
}

/** Removes the file, and gives false when it stays. */
private fun isGone(engine: SftpEngine, path: String): Boolean {
    try {
        engine.remove(path)
        return true
    } catch (e: SFTPException) {
        if (e.isConnectionFailure) throw e
        return existing(path, engine::lstat) == null
    }
}

private fun isConnectionFailure(e: Exception): Boolean =
    (e as? SFTPException ?: e.cause as? SFTPException)?.isConnectionFailure == true

/** Gives the temporary file to [onLeftover] when it can still be on the server after a failure. */
private fun upload(engine: SftpEngine, path: String, source: Path, overwrite: Boolean, transfer: Transfer,
                   onLeftover: (String) -> Unit): Long {
    transfer.checkStop()
    if (!overwrite) refuseExisting(engine, path)
    val isLink = existing(path, engine::lstat)?.type == FileMode.Type.SYMLINK
    val target = if (isLink) engine.canonicalize(path) else path
    val old = existing(target, engine::stat)?.also { checkRegularFile(path, typeName(it.type)) }
    val temp = tempSibling(target)
    // The new file must not be open to more users than the old file, also during the transfer.
    val attributes = old?.let { permissionOnly(it.mode.permissionsMask) } ?: FileAttributes.EMPTY
    try {
        val bytes = write(engine, temp, attributes, source, transfer)
        transfer.refuseStop()
        if (old == null) {
            engine.rename(temp, target, emptySet())
            return bytes
        }
        // The umask of the server can remove bits from a new file.
        engine.setAttributes(temp, attributes)
        replace(engine, temp, target)
        return bytes
    } catch (e: Exception) {
        val isRemoved = !isConnectionFailure(e) && runCatching { isGone(engine, temp) }.getOrDefault(false)
        if (!isRemoved) onLeftover(temp)
        throw e
    }
}

private fun write(engine: SftpEngine, path: String, attributes: FileAttributes, source: Path,
                  transfer: Transfer): Long {
    transfer.total = Files.size(source)
    return withFile(engine.open(path, EnumSet.of(OpenMode.WRITE, OpenMode.CREAT, OpenMode.EXCL), attributes)) { file ->
        val output = file.RemoteFileOutputStream(0, PARALLEL_PACKETS)
        val bytes = Files.newInputStream(source).use { transfer.counted(it).copyTo(output, PACKET_BYTES) }
        output.flush()
        bytes
    }
}

private fun replace(engine: SftpEngine, source: String, target: String) {
    if (engine.supportsServerExtension("posix-rename", "openssh.com")) {
        return engine.rename(source, target, EnumSet.of(RenameFlags.OVERWRITE))
    }
    replaceWithBackup(engine, source, target)
}

private fun replaceWithBackup(engine: SftpEngine, source: String, target: String) {
    val backup = tempSibling(target)
    try {
        engine.rename(target, backup, emptySet())
    } catch (e: SFTPException) {
        // The server can do the rename and lose the connection before its answer arrives.
        throw if (e.isConnectionFailure) unrestored(target, backup, e, e) else e
    }
    try {
        engine.rename(source, target, emptySet())
    } catch (e: SFTPException) {
        restore(engine, backup, target, e)
        throw e
    }
    // The new file is complete, so a backup that stays is not a failure of the upload.
    runCatching { engine.remove(backup) }
}

private fun restore(engine: SftpEngine, backup: String, target: String, reason: SFTPException) = try {
    engine.rename(backup, target, emptySet())
} catch (e: SFTPException) {
    throw unrestored(target, backup, reason, e)
}

/** This is not an SFTPException, because the message for a lost connection does not have the path of the backup. */
private fun unrestored(target: String, backup: String, reason: SFTPException, cause: SFTPException) = RuntimeException(
    "Could not replace $target: ${reason(reason)}. If $target does not have its old content, look for it in $backup.", cause)

/** Removes a link and not its target. Something remains at each check of the stop, so a complete delete never fails. */
private class SftpDelete(private val engine: SftpEngine, private val transfer: Transfer) {
    private var deleted = 0L

    /** A folder must be empty when [recursive] is false. */
    fun delete(path: String, recursive: Boolean) {
        checkStop()
        if (engine.lstat(path).type != FileMode.Type.DIRECTORY) {
            engine.remove(path)
            return count()
        }
        if (recursive) deleteChildren(path)
        checkStop()
        explain("delete", path) { engine.removeDir(path) }
        count()
    }

    private fun deleteChildren(folder: String) {
        val (folders, files) = explain("list", folder) { children(engine, folder) }
            .partition { it.attributes.type == FileMode.Type.DIRECTORY }
        files.map { it.path }.chunked(DELETE_BATCH_FILES).forEach(::deleteFiles)
        folders.forEach { delete(it.path, recursive = true) }
    }

    private fun deleteFiles(paths: List<String>) {
        checkStop()
        paths.zip(engine.requestAll(PacketType.REMOVE, paths)).forEach { (path, promise) ->
            explain("delete", path) { engine.answer(promise).ensureStatusPacketIsOK() }
            count()
        }
    }

    private fun count() = transfer.progress(++deleted)

    private fun checkStop() {
        if (transfer.isStopped) throw deleteStopped(deleted, "item")
    }
}
