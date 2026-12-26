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
import net.schmizz.sshj.sftp.PacketType
import net.schmizz.sshj.sftp.RemoteResourceInfo
import net.schmizz.sshj.sftp.Response.StatusCode
import net.schmizz.sshj.sftp.SFTPException
import java.time.Duration
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit

private const val MS_PER_SECOND = 1000L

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
            explainSftp(action, path) { call(engine, path) }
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
        .supplyAsync { runCatching { pool.use(sshHost, repeat = false) { removeSftpFile(it, temp) } }.getOrDefault(false) }
        .completeOnTimeout(false, cleanupTime.toMillis(), TimeUnit.MILLISECONDS).join()

    // Without this, an ssh process that waits for a server can continue for some time after the sidecar.
    Runtime.getRuntime().addShutdownHook(Thread { ProcessHandle.current().children().forEach { it.destroy() } })

    dispatcher.register("sftp.home", RpcHandler { params ->
        val home = pool.use(params.requireText("sshHost"), repeat = true) { engine ->
            explainSftp("open", "the home folder") { engine.canonicalize(".") }
        }
        mapper.createObjectNode().put("path", home)
    })
    register("sftp.list", "list", readOnly = true) { engine, path, _ -> listFolder(engine, path) }
    register("sftp.read", "read", readOnly = true) { engine, path, params ->
        requireRegularSftpFile(engine, path)
        engine.open(path).use { file -> readText(params) { offset, length -> readRange(file, offset, length) } }
    }
    register("sftp.preview", "read", readOnly = true) { engine, path, params -> previewSftpFile(engine, path, params, mapper, limits) }
    registerTransfer("sftp.download", ::downloadDestination) { params, dest, transfer ->
        request(params, "download", readOnly = true, transfer) { engine, path -> downloadSftpFile(engine, path, dest, transfer) }
    }
    registerTransfer("sftp.upload", ::uploadSource) { params, source, transfer ->
        val overwrite = params.get("overwrite")?.asBoolean() == true
        var leftover: String? = null
        try {
            request(params, "upload", readOnly = false, transfer) { engine, path ->
                uploadSftpFile(engine, path, source, overwrite, transfer) { leftover = it }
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

internal fun permissionOnly(permission: Int): FileAttributes = FileAttributes.Builder().withPermissions(permission).build()

internal fun <T> explainSftp(action: String, path: String, call: () -> T): T = try {
    call()
} catch (e: SFTPException) {
    if (e.isConnectionFailure) throw e
    throw RuntimeException("Could not $action $path: ${sftpReason(e)}.", e)
}

internal fun sftpReason(e: SFTPException): String? = when (e.statusCode) {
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
internal fun existingSftpFile(path: String, status: (String) -> FileAttributes): FileAttributes? = try {
    status(path)
} catch (e: SFTPException) {
    if (e.statusCode != StatusCode.NO_SUCH_FILE) throw e
    null
}

internal fun refuseExisting(engine: SftpEngine, path: String) {
    if (existingSftpFile(path, engine::lstat) != null) throw RuntimeException("$path already exists.")
}

internal fun requireRegularSftpFile(engine: SftpEngine, path: String): FileAttributes =
    engine.stat(path).also { checkRegularFile(path, sftpTypeName(it.type)) }

internal fun sftpChildren(engine: SftpEngine, folder: String): List<RemoteResourceInfo> =
    engine.openDir(folder).use { it.scan(RemoteResourceSelector.ALL) }

private fun listFolder(engine: SftpEngine, folder: String): List<FileEntry> {
    val items = sftpChildren(engine, folder)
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
        type = sftpTypeName(content.type),
        link = own.type == FileMode.Type.SYMLINK,
        length = content.size,
        owner = Integer.toUnsignedString(own.uid),
        group = Integer.toUnsignedString(own.gid),
        permission = permissionText(own.mode.permissionsMask),
        modificationTime = own.mtime * MS_PER_SECOND,
    )
}

internal fun sftpTypeName(type: FileMode.Type): String = when (type) {
    FileMode.Type.DIRECTORY -> DIRECTORY
    FileMode.Type.REGULAR -> FILE
    else -> OTHER
}
