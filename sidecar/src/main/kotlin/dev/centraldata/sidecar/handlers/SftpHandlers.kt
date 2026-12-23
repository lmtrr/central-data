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
import java.util.EnumSet
import net.schmizz.sshj.sftp.RemoteFile as SftpFile

private const val FILE = "FILE"
private const val OTHER = "OTHER"
private const val OCTAL = 8
private const val MIN_PERMISSION_DIGITS = 3
private const val MS_PER_SECOND = 1000L

// Each SFTP server must accept this size.
private const val PACKET_BYTES = 32 * 1024
private const val PARALLEL_PACKETS = 64

private val SFTP_PERMISSION = Regex("[0-7]{3,4}")

internal fun registerSftp(dispatcher: Dispatcher, mapper: ObjectMapper, transfers: Transfers, pool: SftpPool = SftpPool(),
                          limits: PreviewLimits = PreviewLimits()) {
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
    fun registerTransfer(method: String, action: String, readOnly: Boolean,
                         call: (SftpEngine, String, JsonNode, Transfer) -> Long) =
        dispatcher.register(method, RpcHandler { params ->
            requireNotNull(params) { "params are required" }
            val bytes = transfers.run(params) { transfer ->
                request(params, action, readOnly, transfer) { engine, path -> call(engine, path, params, transfer) }
            }
            mapper.createObjectNode().put("bytes", bytes)
        })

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
    registerTransfer("sftp.download", "download", readOnly = true) { engine, path, params, transfer ->
        download(engine, path, downloadDestination(params), transfer)
    }
    registerTransfer("sftp.upload", "upload", readOnly = false) { engine, path, params, transfer ->
        val overwrite = params.get("overwrite")?.asBoolean() == true
        upload(engine, path, uploadSource(params), overwrite, transfer)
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
    register("sftp.delete", "delete", readOnly = false) { engine, path, params ->
        delete(engine, path, recursive = params.get("recursive")?.asBoolean() == true)
    }
    register("sftp.setPermission", "change the permission of", readOnly = false) { engine, path, params ->
        engine.setAttributes(path, permissionOnly(permission(params)))
    }
}

/** Gives a path without empty parts. A slash at the end makes the server follow a link, also for a delete. */
private fun absolutePath(params: JsonNode, name: String): String {
    val path = params.requireText(name)
    if (!path.startsWith("/")) throw InvalidParamsException("$name must start with /")
    val parts = path.split('/').filter { it.isNotEmpty() }
    if (parts.any { it == "." || it == ".." }) throw InvalidParamsException("$name must not contain the parts . or ..")
    return "/" + parts.joinToString("/")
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

private fun checkRegularFile(path: String, attributes: FileAttributes) {
    if (attributes.type == FileMode.Type.DIRECTORY) throw RuntimeException("$path is a folder and not a file.")
    // An open of a FIFO waits until a different program opens it, and that blocks all requests to the server.
    if (attributes.type != FileMode.Type.REGULAR) throw RuntimeException("$path is not a regular file.")
}

private fun requireRegularFile(engine: SftpEngine, path: String): FileAttributes =
    engine.stat(path).also { checkRegularFile(path, it) }

data class SftpEntry(
    val pathSuffix: String,
    val path: String,
    val type: String,
    val link: Boolean,
    val length: Long,
    val owner: String,
    val group: String,
    val permission: String,
    val modificationTime: Long,
)

private fun children(engine: SftpEngine, folder: String): List<RemoteResourceInfo> =
    engine.openDir(folder).use { it.scan(RemoteResourceSelector.ALL) }

private fun listFolder(engine: SftpEngine, folder: String): List<SftpEntry> {
    val items = children(engine, folder)
    val links = items.filter { it.attributes.type == FileMode.Type.SYMLINK }.map { it.path }
    val targets = links.zip(linkTargets(engine, links)).toMap()
    return items.map { entry(it, targets[it.path]) }
        .sortedWith(compareBy({ it.type != DIRECTORY }, { it.pathSuffix.lowercase() }))
}

private fun entry(item: RemoteResourceInfo, target: FileAttributes?): SftpEntry {
    val own = item.attributes
    val content = target ?: own
    return SftpEntry(
        pathSuffix = item.name,
        path = item.path,
        type = typeName(content.type),
        link = own.type == FileMode.Type.SYMLINK,
        length = content.size,
        owner = Integer.toUnsignedString(own.uid),
        group = Integer.toUnsignedString(own.gid),
        permission = own.mode.permissionsMask.toString(OCTAL).padStart(MIN_PERMISSION_DIGITS, '0'),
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

private fun download(engine: SftpEngine, path: String, dest: Path, transfer: Transfer): Long {
    transfer.checkStop()
    val size = requireRegularFile(engine, path).size
    return withFile(engine.open(path)) { file -> save(file, size, dest, transfer) }
}

private fun save(file: SftpFile, size: Long, dest: Path, transfer: Transfer): Long = replaceFile(dest) { temp ->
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

private fun upload(engine: SftpEngine, path: String, source: Path, overwrite: Boolean, transfer: Transfer): Long {
    transfer.checkStop()
    if (!overwrite) refuseExisting(engine, path)
    val isLink = existing(path, engine::lstat)?.type == FileMode.Type.SYMLINK
    val target = if (isLink) engine.canonicalize(path) else path
    val old = existing(target, engine::stat)?.also { checkRegularFile(path, it) }
    val temp = tempSibling(target)
    // The new file must not be open to more users than the old file, also during the transfer.
    val attributes = old?.let { permissionOnly(it.mode.permissionsMask) } ?: FileAttributes.EMPTY
    try {
        val bytes = write(engine, temp, attributes, source, transfer)
        transfer.checkStop()
        if (old == null) {
            engine.rename(temp, target, emptySet())
            return bytes
        }
        // The umask of the server can remove bits from a new file.
        engine.setAttributes(temp, attributes)
        replace(engine, temp, target)
        return bytes
    } catch (e: Exception) {
        // The first failure has the reason, so a failure of the cleanup is not important.
        runCatching { engine.remove(temp) }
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

private fun tempSibling(path: String): String = path.substringBeforeLast('/') + "/" + tempName()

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

/** Removes a link and not its target. A folder must be empty when [recursive] is false. */
private fun delete(engine: SftpEngine, path: String, recursive: Boolean) {
    if (engine.lstat(path).type != FileMode.Type.DIRECTORY) return engine.remove(path)
    if (recursive) deleteChildren(engine, path)
    explain("delete", path) { engine.removeDir(path) }
}

private fun deleteChildren(engine: SftpEngine, folder: String) {
    val (folders, files) = explain("list", folder) { children(engine, folder) }
        .partition { it.attributes.type == FileMode.Type.DIRECTORY }
    val paths = files.map { it.path }
    paths.zip(engine.requestAll(PacketType.REMOVE, paths)).forEach { (path, promise) ->
        explain("delete", path) { engine.answer(promise).ensureStatusPacketIsOK() }
    }
    folders.forEach { delete(engine, it.path, recursive = true) }
}
